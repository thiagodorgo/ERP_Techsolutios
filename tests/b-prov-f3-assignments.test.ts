import assert from "node:assert/strict";
import { once } from "node:events";
import { mock, test, type TestContext } from "node:test";
import express from "express";
import { env } from "../src/config/env.js";
import { resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { createProviderRouter } from "../src/modules/provider-connections/provider.routes.js";
import type { ProviderAssignmentContext } from "../src/modules/provider-connections/provider-assignments.repository.js";

const uuid = (n: number) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const tenantId = uuid(1);
const userId = uuid(2);
const firstYard = uuid(10);
const secondYard = uuid(11);
const inactiveYard = uuid(12);
const yardGroup = uuid(13);
const firstConnection = uuid(20);
const secondConnection = uuid(21);
const draft = uuid(22);
const invoice = uuid(23);
const production = uuid(24);
const unknown = uuid(99);
const reason = "Troca de conta";
const sandbox = { kind: "payment", environment: "sandbox" } as const;
const liveQuery = "?kind=payment&environment=sandbox";
const batch = (yardIds = [firstYard], connectionId = firstConnection) => ({ kind: "payment", yardIds, connectionId, reason });
const end = (yardIds = [firstYard]) => ({ ...sandbox, yardIds, reason });
type Live = {
  id: string; tenant_id: string; yard_id: string; kind: string; environment: string;
  connection_id: string; assigned_at: Date; ended_at: Date | null;
};
type Filter = Partial<Omit<Live, "yard_id">> & { yard_id?: string | { in: string[] } };
let activeClient: { $transaction(work: (tx: unknown) => Promise<unknown>): Promise<unknown> };

async function fixture(t: TestContext) {
  const principal = {
    roles: ["tenant_admin"] as Role[], grant: false, yardIds: [] as string[], yardGroupId: undefined as string | undefined,
  };
  const yardGroups = [
    { id: firstYard, tenant_id: tenantId, yard_group_id: yardGroup, branch_id: null },
    { id: secondYard, tenant_id: tenantId, yard_group_id: uuid(14), branch_id: null },
  ];
  const connections = [
    { ...sandbox, id: firstConnection, status: "active" },
    { ...sandbox, id: secondConnection, status: "active" },
    { ...sandbox, id: draft, status: "draft" },
    { ...sandbox, id: invoice, kind: "invoice", status: "active" },
    { ...sandbox, id: production, environment: "production", status: "active" },
  ];
  const yards = [firstYard, secondYard, inactiveYard];
  const state = { rows: [] as Live[], audits: [] as Record<string, unknown>[] };
  function matches(row: Live, where: Filter) {
    return Object.entries(where).every(([key, value]) =>
      key === "yard_id" && typeof value === "object" && value !== null && "in" in value
        ? (value.in as string[]).includes(row.yard_id)
        : row[key as keyof Live] === value);
  }
  const client = {
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      const working = structuredClone(state);
      const result = await work({
        user: { findFirst: async () => ({ id: userId, branch_id: null }) },
        userAccessScope: { findMany: async () => [
          ...principal.yardIds.map(yard_id => ({ scope_type: "YARD", yard_id })),
          ...(principal.yardGroupId ? [{ scope_type: "YARD_GROUP", yard_group_id: principal.yardGroupId }] : []),
        ] },
        yard: {
          findMany: async ({ where }: { where: {
            tenant_id: string; OR: { yard_group_id?: { in: string[] } }[];
          } }) => yardGroups.filter(yard =>
            yard.tenant_id === where.tenant_id &&
            where.OR.some(filter => filter.yard_group_id?.in.includes(yard.yard_group_id))),
        },
        economicGroupMember: { findMany: async () => [] },
        userPermissionGrant: { findFirst: async () => principal.grant ? { id: "grant" } : null },
        $executeRaw: async () => 0,
        $queryRaw: async (parts: TemplateStringsArray, ...args: unknown[]) => {
          assert.equal(args[0], tenantId);
          const sql = parts.join("?");
          if (sql.includes("FROM user_access_scopes")) {
            return principal.yardIds.map(yard_id => ({ scope_type: "YARD", yard_id }));
          }
          if (sql.includes("FROM yards")) {
            const list = args[1] as { values: string[] };
            return yards.filter(id => list.values.includes(id)).map(id => ({ id, active: id !== inactiveYard }));
          }
          if (sql.includes("FROM provider_connections")) return connections.filter(row => row.id === args[1]);
          assert.match(sql, /INSERT INTO yard_provider_assignments/);
          const [, yard_id, kind, environment, connection_id, , assigned_at] =
            args as [string, string, string, string, string, string, Date];
          const slot = { tenant_id: tenantId, yard_id, kind, environment, ended_at: null };
          if (working.rows.some(row => matches(row, slot))) return [];
          const id = uuid(100 + working.rows.length);
          working.rows.push({ ...slot, id, connection_id, assigned_at });
          return [{ id }];
        },
        yardProviderAssignment: {
          findMany: async ({ where }: { where: Filter }) =>
            working.rows.filter(row => matches(row, where)).map(row => ({ ...row, yard: { name: "Pátio " + row.yard_id } })),
          updateMany: async ({ where, data }: { where: Filter; data: { ended_at: Date } }) => {
            const rows = working.rows.filter(row => matches(row, where));
            for (const row of rows) row.ended_at = data.ended_at;
            return { count: rows.length };
          },
        },
        auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => working.audits.push(data) },
      });
      Object.assign(state, working);
      return result;
    },
  };
  const previousUrl = process.env.DATABASE_URL;
  const previousMode = env.CORE_SAAS_PERSISTENCE;
  const singleton = globalThis as { prisma?: unknown };
  const previousClient = singleton.prisma;
  process.env.DATABASE_URL = "postgresql://unused:unused@127.0.0.1:1/unused";
  env.CORE_SAAS_PERSISTENCE = "prisma";
  activeClient = client;
  singleton.prisma = { $transaction: (work: (tx: unknown) => Promise<unknown>) => activeClient.$transaction(work) };
  const authorization = mock.method(PersistentAuthorizationService.prototype, "resolveForActor", async () => ({
    source: "persistent_rbac" as const,
    roles: principal.roles,
    permissions: [...resolvePermissionsForRoles(principal.roles), ...(principal.grant ? ["provider_connections:manage"] as const : [])],
  }));
  const app = express().use(express.json()).use((req, _res, next) => {
    req.actor = { tenantId, userId, roles: principal.roles, authType: "jwt", email: "provider@example.invalid" };
    next();
  }).use("/api/v1", createProviderRouter());
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    authorization.mock.restore();
    singleton.prisma = previousClient;
    env.CORE_SAAS_PERSISTENCE = previousMode;
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port + "/api/v1/provider-assignments";
  const request = async (suffix: string, body?: unknown) => {
    const response = await fetch(base + suffix, body === undefined ? undefined : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const raw = await response.text();
    return { status: response.status, body: response.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : raw };
  };
  return { state, principal, list: (query = liveQuery) => request(query),
    assign: (input: unknown = batch()) => request("", input),
    finish: (input: unknown = end()) => request("/end", input) };
}

const error = (status: number, code: string) => ({ status, body: { error: code } });
const changed = (count: number) => ({ status: 200, body: { changed: count } });

test("T-F3-02: atribui vários pátios e lista somente a atribuição do tipo e ambiente", async t => {
  const f = await fixture(t);
  const result = await f.assign(batch([firstYard, secondYard]));
  assert.equal(result.status, 200);
  assert.deepEqual(result, changed(2));
  assert.deepEqual(await f.list(), {
    status: 200, body: f.state.rows.map(row => ({
      yardId: row.yard_id, yardName: "Pátio " + row.yard_id, kind: "payment",
      connectionId: firstConnection, assignedAt: row.assigned_at.toISOString(), source: "yard",
    })),
  });
  assert.deepEqual(await f.list("?kind=payment&environment=production"), { status: 200, body: [] });
  assert.deepEqual(await f.list("?kind=invoice&environment=sandbox"), { status: 200, body: [] });
  assert.deepEqual(await f.list("?kind=payment"), error(422, "invalid_environment"));
});

test("T-F3-03/09: troca encerra a viva e registra de/para; encerramento devolve o pátio ao padrão", async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.assign(), changed(1));
  assert.deepEqual(await f.assign(batch([firstYard], secondConnection)), changed(1));
  assert.deepEqual(await f.finish(), changed(1));
  assert.deepEqual(await f.finish(), changed(0));
  assert.deepEqual(await f.list(), { status: 200, body: [] });
  assert.deepEqual(f.state.rows.map(row => [row.connection_id, !!row.ended_at]), [[firstConnection, true], [secondConnection, true]]);
  assert.deepEqual(f.state.audits.map(row => {
    const metadata = row.metadata as Record<string, unknown>;
    return [row.action, metadata.yardId, metadata.fromConnectionId, metadata.toConnectionId, metadata.reason];
  }), [
    ["provider_assignment.changed", firstYard, null, firstConnection, reason],
    ["provider_assignment.changed", firstYard, firstConnection, secondConnection, reason],
    ["provider_assignment.ended", firstYard, secondConnection, null, reason],
  ]);
});

test("T-F3-07/08/13: valida lote, estado, tipo, pátios e códigos uniformes", async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.assign(batch([])), error(422, "empty_yards"));
  assert.deepEqual(await f.finish(end([])), error(422, "empty_yards"));
  const oversized = Array.from({ length: 201 }, (_, index) => uuid(10 + index));
  assert.deepEqual(await f.assign(batch(oversized)), error(422, "too_many_yards"));
  assert.deepEqual(await f.finish(end(oversized)), error(422, "too_many_yards"));
  assert.deepEqual(await f.assign(batch([firstYard], draft)), error(422, "connection_not_active"));
  assert.deepEqual(await f.assign(batch([firstYard], invoice)), error(422, "kind_mismatch"));
  assert.deepEqual(await f.assign(batch([firstYard], unknown)), error(404, "connection_not_found"));
  assert.deepEqual(await f.assign(batch([firstYard, inactiveYard])), error(422, "yard_inactive"));
  assert.deepEqual(await f.assign(batch([firstYard, unknown])), error(404, "yard_not_found"));
  assert.deepEqual(structuredClone(f.state), { rows: [], audits: [] });
  assert.deepEqual(await f.assign({ ...batch([firstYard, firstYard.toUpperCase()]), reason: "  " + reason + "  " }), changed(1));
  assert.deepEqual(await f.assign(), changed(0));
  assert.equal(f.state.rows.length, 1);
  assert.equal(f.state.audits.length, 1);
  assert.equal((f.state.audits[0].metadata as Record<string, unknown>).reason, reason);
});

test("T-F3-12/15/16: leitura, gestão, recorte delegado e proveniência da autoridade", async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.assign(batch([firstYard, secondYard])), changed(2));
  const initial = structuredClone(f.state);
  f.principal.roles = ["auditor"];
  const list = await f.list();
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 2);
  assert.deepEqual(await f.assign(), error(403, "forbidden"));
  assert.deepEqual(await f.finish(), error(403, "forbidden"));
  for (const roles of [["manager"], ["finance"], ["platform_admin", "operator"]] satisfies Role[][]) {
    f.principal.roles = roles;
    assert.deepEqual(await f.list(), error(403, "forbidden"));
    assert.deepEqual(await f.assign(), error(403, "forbidden"));
    assert.deepEqual(await f.finish(), error(403, "forbidden"));
  }
  assert.deepEqual(f.state, initial);
  f.principal.roles = ["operator"];
  f.principal.grant = true;
  assert.deepEqual(await f.list(), { status: 200, body: [] });
  f.principal.yardIds = [firstYard];
  const scoped = await f.list();
  assert.equal(scoped.status, 200);
  assert.deepEqual(scoped.body.map((row: { yardId: string }) => row.yardId), [firstYard]);
  for (const unavailable of [secondYard, unknown]) {
    const yardIds = [firstYard, unavailable];
    assert.deepEqual(await f.assign(batch(yardIds, secondConnection)), error(404, "yard_not_found"));
    assert.deepEqual(await f.finish(end(yardIds)), error(404, "yard_not_found"));
  }
  assert.deepEqual(f.state, initial);
  assert.deepEqual(await f.assign(batch([firstYard], secondConnection)), changed(1));
  assert.deepEqual(await f.finish(), changed(1));
});

test("P-GRUPO-DOIS-LEITORES: delegado lê as atribuições dos pátios de seu grupo", async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.assign(batch([firstYard, secondYard])), changed(2));

  f.principal.roles = ["operator"];
  f.principal.grant = true;
  f.principal.yardGroupId = yardGroup;
  const result = await f.list();

  assert.equal(result.status, 200);
  assert.deepEqual(result.body.map((row: { yardId: string }) => row.yardId), [firstYard]);
});

test("T-F3-14 prévia: a rota direta recusa mudança de pagamento em produção e aceita lote sem mudança", async t => {
  const f = await fixture(t);
  const context = { ...sandbox, environment: "production" } satisfies ProviderAssignmentContext;
  assert.deepEqual(await f.assign(batch([firstYard], production)), error(422, "second_confirmation_required"));
  assert.deepEqual(await f.finish({ ...end(), ...context }), changed(0));
  f.state.rows.push({
    ...context, id: uuid(98), tenant_id: tenantId, yard_id: firstYard, connection_id: production,
    assigned_at: new Date(), ended_at: null,
  });
  const initial = structuredClone(f.state);
  assert.deepEqual(await f.assign(batch([firstYard], production)), changed(0));
  assert.deepEqual(await f.finish({ ...end(), ...context }), error(422, "second_confirmation_required"));
  assert.deepEqual(f.state, initial);
});
