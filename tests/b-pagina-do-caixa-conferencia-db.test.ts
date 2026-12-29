import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Client } from "pg";

import { TENANT_ASSIGNABLE_ROLES, resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { waitForRoleSessionBlockedBy } from "./helpers/pg-barrier.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";
const url = process.env.DATABASE_URL;
const root = "/api/v1/yard-cash-sessions";
const action = "financial_cash_session.difference_reviewed";
const gates = ["charging:settle", "screen:impound_settlement", "screen:patios.cash", "charging:reverse_settlement"] as const;
const supervisors = ["tenant_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager"];
let h: SessaoRealHarness;

before(async () => {
  assert.ok(url, "DATABASE_URL é necessário");
  h = await montarSessaoReal(url);
  const { prisma: runtime } = await import("../src/database/prisma.js");
  const [role] = await runtime.$queryRaw<Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolname::text AS rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(role, { rolname: h.role.roleName, rolsuper: false, rolbypassrls: false });
});
after(async () => { if (h) await desmontarSessaoReal(h); }, { timeout: 240_000 });

async function fixture() {
  const org = await novaOrganizacao(h, "conferencia", { roleKey: "tenant_admin" });
  const tenant = org.tenantId;
  await h.admin.tenant.update({ where: { id: tenant }, data: { modules: ["patios"] } });
  const account = await h.admin.financialAccount.create({ data: { tenant_id: tenant, name: "Caixa" } });
  async function yard(name: string) {
    return h.admin.yard.create({
      data: { tenant_id: tenant, branch_id: await insertFilialSql(h.admin, tenant), name, address: name, financial_account_id: account.id },
    });
  }
  const a = await yard("A");
  const b = await yard("B");

  async function person(key: Role): Promise<Actor> {
    const user = await novoUsuario(h, tenant, key, key);
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenant, key } });
    const permissions = resolvePermissionsForRoles([key]);
    for (const gate of gates) {
      if (!permissions.includes(gate)) continue;
      const permission = await ensurePermission(h.admin, gate);
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        create: { role_id: role.id, permission_id: permission.id },
        update: {},
      });
    }
    await h.admin.userAccessScope.create({ data: {
      tenant_id: tenant, user_id: user.userId, scope_type: "YARD", yard_id: a.id,
      created_by: org.userId, updated_by: org.userId,
    } });
    await h.religarServidor();
    const login = await entrar(h, { tenantId: tenant, email: user.email, password: user.password });
    const headers = portador(login.accessToken);
    const { name } = await h.admin.user.findUniqueOrThrow({ where: { id: user.userId }, select: { name: true } });
    return { id: user.userId, name, headers };
  }

  async function session(difference: number | null, yardId = a.id, closer = org.userId) {
    const now = new Date();
    return h.admin.financialCashSession.create({ data: {
      tenant_id: tenant, account_id: account.id, yard_id: yardId, opened_by: closer,
      opened_at: new Date(now.getTime() - 3600000), opening_amount: 100,
      ...(difference === null ? {} : {
        status: "closed", closed_at: now, closed_by: closer, expected_amount: 120,
        counted_amount: 120 + difference, difference_amount: difference,
        difference_justification: difference ? "Apuração do fechamento" : null,
      }),
    } });
  }
  return { tenant, account, a, b, person, session };
}

type Actor = { id: string; name: string; headers: Record<string, string> };
function review(actor: Actor, id: string, body: Record<string, unknown> = { note: "Conferência" }) {
  return requestJson(h.baseUrl, `${root}/${id}/review`, { method: "POST", headers: actor.headers, body });
}

function refused(reply: Awaited<ReturnType<typeof review>>, status: number, reason: string) {
  assert.deepEqual([reply.status, reply.body.error?.reason], [status, reason]);
}

async function history(actor: Actor, query = "") {
  const reply = await requestJson(h.baseUrl, `${root}/history${query}`, { headers: actor.headers });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body.data as {
    total: number;
    toReview: { count: number; short: string; over: string };
    items: Array<{ id: string; review: unknown }>;
  };
}

async function snapshot(tenant: string) {
  const sessions = await h.admin.financialCashSession.findMany({
    where: { tenant_id: tenant }, orderBy: { id: "asc" },
    select: {
      id: true, yard_id: true, account_id: true, opening_amount: true, expected_amount: true,
      counted_amount: true, difference_amount: true, difference_justification: true,
      status: true, opened_at: true, opened_by: true, closed_at: true, closed_by: true,
    },
  });
  const entries = await h.admin.financialEntry.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } });
  return { sessions, entries };
}

test("T-10: conferir a diferenca nao mexe em dinheiro", { timeout: 180_000 }, async () => {
  const f = await fixture();
  const manager = await f.person("manager");
  const supervisor = await f.person("legacy_yard_supervisor");
  const cashier = await f.person("legacy_release_operator");
  const open = await f.session(null);
  const balanced = await f.session(0);
  const closed = await f.session(-10);
  const pending = await f.session(5);
  await h.admin.financialEntry.create({ data: {
    tenant_id: f.tenant, account_id: f.account.id, yard_id: f.a.id, cash_session_id: closed.id,
    direction: "in", amount: 20, payment_method: "cash", currency: "BRL",
    occurred_at: closed.opened_at, competencia: closed.opened_at.toISOString().slice(0, 7), created_by: closed.opened_by,
  } });
  const before = await snapshot(f.tenant);
  assert.equal(before.entries.length, 1);
  const initial = await history(cashier, "?only=to_review");
  assert.equal(initial.total, 2);
  assert.deepEqual(initial.toReview, { count: 2, short: "10.00", over: "5.00" });
  assert.ok(initial.items.every((item) => item.review === null));
  refused(await review(manager, closed.id, { note: "  " }), 422, "cash_session_review_note_invalid");
  refused(await review(manager, closed.id, { note: "abc", amount: 10 }), 400, "invalid_body_field");
  refused(await review(manager, open.id), 409, "cash_session_open");
  refused(await review(manager, balanced.id), 409, "cash_session_without_difference");
  assert.deepEqual(await snapshot(f.tenant), before);

  const actors = [manager, supervisor];
  const notes = ["Queda de troco", "Recibo verificado"];
  const replies = await Promise.all(actors.map((actor, index) => review(actor, closed.id, { note: ` ${notes[index]} ` })));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  const winner = replies.findIndex((reply) => reply.status === 200);
  refused(replies[1 - winner]!, 409, "cash_session_already_reviewed");
  refused(await review(manager, closed.id), 409, "cash_session_already_reviewed");

  // M-13: exercita o predicado da escrita isoladamente, mesmo com a recusa anterior do serviço.
  const { PrismaFinancialCashSessionUow } = await import("../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js");
  const uow = new PrismaFinancialCashSessionUow(h.client);
  const second = await uow.run(f.tenant, (ctx) => ctx.saveReview(f.tenant, closed.id, f.a.id, manager.id, "Outra nota"));
  assert.equal(second, undefined);
  const stored = await h.admin.financialCashSession.findUniqueOrThrow({ where: { id: closed.id } });
  assert.equal(stored.difference_reviewed_by, actors[winner]!.id);
  assert.equal(stored.difference_review_note, notes[winner]);
  assert.ok(stored.difference_reviewed_at);
  const expected = { label: "Conferida", by: actors[winner]!.name, at: stored.difference_reviewed_at.toISOString(), note: notes[winner] };
  assert.deepEqual(replies[winner]!.body.data, expected);
  const reread = await history(cashier);
  assert.deepEqual(reread.items.find((item) => item.id === closed.id)?.review, expected);
  const remaining = await history(cashier, "?only=to_review");
  assert.equal(remaining.total, 1);
  assert.deepEqual(remaining.items.map((item) => item.id), [pending.id]);
  assert.deepEqual(remaining.toReview, { count: 1, short: "0.00", over: "5.00" });
  assert.deepEqual(await snapshot(f.tenant), before);
  const audits = await h.admin.auditLog.findMany({
    where: { tenant_id: f.tenant, action },
    select: { actor_user_id: true, entity: true, entity_id: true, metadata: true },
  });
  assert.deepEqual(audits, [{
    actor_user_id: actors[winner]!.id, entity: "financial_cash_session", entity_id: closed.id, metadata: { yard_id: f.a.id },
  }]);
});

test("T-11: so quem chefia confere, e nunca o proprio fechamento", { timeout: 300_000 }, async () => {
  const allowed = TENANT_ASSIGNABLE_ROLES.filter((role) => {
    const keys = resolvePermissionsForRoles([role]);
    return gates.every((key) => keys.includes(key));
  });
  assert.deepEqual(allowed.sort(), [...supervisors].sort());

  const f = await fixture();
  const manager = await f.person("manager");
  const own = await f.session(8, f.a.id, manager.id);
  const neighbor = await f.session(8, f.b.id);
  const other = await fixture();
  const foreign = await other.session(8);
  const before = await snapshot(f.tenant);
  refused(await review(manager, own.id), 403, "cash_session_review_own_close");
  for (const id of [neighbor.id, foreign.id, randomUUID()]) {
    refused(await review(manager, id), 404, "cash_session_not_found");
  }
  assert.deepEqual((await history(manager)).items.map((item) => item.id), [own.id]);
  assert.equal((await requestJson(h.baseUrl, `${root}/history?yard_id=${f.b.id}`, { headers: manager.headers })).status, 404);
  assert.deepEqual(await snapshot(f.tenant), before);
  assert.equal(await h.admin.auditLog.count({ where: { tenant_id: f.tenant, action } }), 0);

  for (const key of ["legacy_release_operator", "legacy_yard_operator", "legacy_unit_authority_manager",
    "operator", "technician", "finance", "legacy_finance"] as const) {
    const actor = await f.person(key);
    const reply = await review(actor, own.id);
    assert.equal(reply.status, 403, key);
    assert.notEqual(reply.body.error?.reason, "cash_session_review_own_close", key);
  }
  for (const key of allowed) {
    const actor = key === "manager" ? manager : await f.person(key);
    const closed = await f.session(2);
    const reply = await review(actor, closed.id);
    assert.equal(reply.status, 200, `${key} ${JSON.stringify(reply.body)}`);
  }
  const permission = await ensurePermission(h.admin, "screen:patios.cash");
  await h.admin.userPermissionGrant.create({ data: {
    tenant_id: f.tenant, user_id: manager.id, permission_id: permission.id, effect: "deny",
    reason: "Tela Caixa desligada", created_by: manager.id, updated_by: manager.id,
  } });
  assert.equal((await review(manager, own.id)).status, 403);
  assert.equal((await requestJson(h.baseUrl, `${root}/history`, { headers: manager.headers })).status, 403);
  assert.equal(await h.admin.auditLog.count({ where: { tenant_id: f.tenant, action } }), allowed.length);
  assert.equal(await h.admin.financialCashSession.count({
    where: { id: { in: [own.id, neighbor.id, foreign.id] }, difference_reviewed_at: { not: null } },
  }), 0);
});

test("T-11: a conferência relê o alcance e a permissão depois da trava", { timeout: 120_000 }, async () => {
  const f = await fixture();
  const session = await f.session(-4);
  const manager = await f.person("manager");
  const supervisor = await f.person("legacy_yard_supervisor");
  const before = await snapshot(f.tenant);

  async function revokeWhileWaiting(actor: Actor, revoke: () => Promise<unknown>) {
    const holder = new Client({ connectionString: url });
    await holder.connect();
    let request: ReturnType<typeof review>;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM financial_cash_sessions WHERE tenant_id = $1 AND id = $2 FOR UPDATE", [f.tenant, session.id]);
      request = review(actor, session.id);
      const { rows: [holderSession] } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const waiting = await waitForRoleSessionBlockedBy(h.admin, {
        roleName: h.role.roleName, blockedByPid: holderSession.pid,
        locktypes: ["transactionid", "tuple"], label: "conferência", timeoutMs: 10000,
      });
      assert.match(waiting.query, /FROM financial_cash_sessions/);
      await revoke();
    } finally {
      await holder.end();
    }
    return request;
  }

  const noYard = await revokeWhileWaiting(manager, () => h.admin.userAccessScope.deleteMany({
    where: { tenant_id: f.tenant, user_id: manager.id, yard_id: f.a.id },
  }));
  refused(noYard, 404, "cash_session_not_found");
  const reverse = await ensurePermission(h.admin, "charging:reverse_settlement");
  const denied = await revokeWhileWaiting(supervisor, () => h.admin.userPermissionGrant.create({ data: {
    tenant_id: f.tenant, user_id: supervisor.id, permission_id: reverse.id, effect: "deny",
    reason: "Retirada de permissão", created_by: manager.id, updated_by: manager.id,
  } }));
  refused(denied, 403, "permission_required");
  assert.deepEqual(await snapshot(f.tenant), before);
  assert.equal(await h.admin.auditLog.count({ where: { tenant_id: f.tenant, action } }), 0);
  assert.equal(await h.admin.financialCashSession.count({
    where: { id: session.id, difference_reviewed_at: null, difference_reviewed_by: null, difference_review_note: null },
  }), 1);
});
