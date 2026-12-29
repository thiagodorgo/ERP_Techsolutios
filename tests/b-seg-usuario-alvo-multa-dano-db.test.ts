import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import {
  desmontarSessaoReal, montarSessaoReal, novaOrganizacao, novoUsuario, portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";

const permissions = [
  "fines:create", "fines:update", "fines:read", "screen:fleet.fines",
  "damages:create", "damages:update", "damages:read", "damages:approve_discount", "screen:fleet.damages",
];
type Profile = { id: string; user_id: string };
let h: SessaoRealHarness;
let vehicleId: string;
let workOrderId: string;
let tenantId: string;
let a: Profile;
let b: Profile;
let ab: Profile;
let foreign: Profile;
let rf: string;
let restrictedUserId: string;
let wide: string;
let organizationApprover: string;

async function account(tenant: string, role: string, yards: string[]) {
  const user = await novoUsuario(h, tenant, randomUUID(), role);
  const user_id = user.userId;
  for (const yard_id of yards) {
    await h.admin.userAccessScope.create({
      data: { tenant_id: tenant, user_id, scope_type: "YARD", yard_id, created_by: user_id, updated_by: user_id },
    });
  }
  return user;
}

async function profile(tenant: string, yards: string[]): Promise<Profile> {
  const user = await account(tenant, "operator", yards);
  return h.admin.operatorProfile.create({
    data: { tenant_id: tenant, user_id: user.userId, full_name: "Profissional" },
    select: { id: true, user_id: true },
  });
}

async function actor(role: string, yards: string[]) {
  const user = await account(tenantId, role, yards);
  const user_id = user.userId;
  if (!yards.length) {
    await h.admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id, scope_type: "ORGANIZATION", created_by: user_id, updated_by: user_id },
    });
  }
  for (const key of permissions) {
    const permission = await ensurePermission(h.admin, key);
    await h.admin.userPermissionGrant.create({
      data: {
        tenant_id: tenantId, user_id, permission_id: permission.id, effect: "allow",
        expires_at: new Date(Date.now() + 86400000), reason: "Teste de responsável",
        created_by: user_id, updated_by: user_id,
      },
    });
  }
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  return { userId: user_id, token: await signAccessToken({ user_id, tenant_id: tenantId, email: user.email, roles: [role] }) };
}

before(async () => {
  assert.ok(process.env.DATABASE_URL);
  h = await montarSessaoReal(process.env.DATABASE_URL);
  const [posture] = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  tenantId = (await novaOrganizacao(h, "responsavel", { roleKey: "viewer" })).tenantId;
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["vehicles", "patios", "finance"] } });
  const other = await novaOrganizacao(h, "responsavel-externo", { roleKey: "viewer" });
  foreign = await profile(other.tenantId, []);
  const yardA = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "A", address: "Rua A" } });
  const yardB = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "B", address: "Rua B" } });
  a = await profile(tenantId, [yardA.id]);
  b = await profile(tenantId, [yardB.id]);
  ab = await profile(tenantId, [yardA.id, yardB.id]);
  ({ token: rf, userId: restrictedUserId } = await actor("manager", [yardA.id]));
  wide = (await actor("manager", [yardA.id, yardB.id])).token;
  organizationApprover = (await actor("manager", [])).token;
  vehicleId = (await h.admin.vehicle.create({
    data: { tenant_id: tenantId, plate: "TST" + randomUUID().slice(0, 4).toUpperCase(), model: "Guincho", base_yard_id: yardA.id },
  })).id;
  workOrderId = (await h.admin.workOrder.create({
    data: { tenant_id: tenantId, code: randomUUID(), title: "OS do dano", yard_id: yardA.id, vehicle_id: vehicleId },
  })).id;
});

after(async () => {
  if (h) await desmontarSessaoReal(h);
});

async function call(token: string, method: string, path: string, body?: unknown) {
  const result = await fetch(h.baseUrl + "/api/v1/" + path, {
    method,
    headers: { ...portador(token), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: result.status, body: await result.json() };
}

test("T-N9-db decisão por alcance do responsável persiste um único débito", async () => {
  const create = async (responsible: Profile) => {
    const result = await call(wide, "POST", "damages", {
      vehicle_id: vehicleId, responsible_operator_profile_id: responsible.id, work_order_id: workOrderId,
      data: "2026-06-01T10:00:00.000Z", gravidade: "moderada", descricao: "Dano lateral",
      custo_real: 300, responsible_amount: 120, responsible_installment_total: 1,
      responsible_first_due_date: "2027-06-01",
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.data.id as string;
  };
  const charge = { client_action_id: randomUUID(), decision: "charge", amount: 120, installment_total: 1, first_due_date: "2027-06-01" };
  const waive = { client_action_id: randomUUID(), decision: "waive", reason: "Motivo registrado" };
  const decide = (token: string, id: string, action: typeof charge | typeof waive) =>
    call(token, "POST", `damages/${id}/discount-decision`, action);
  const missing = await decide(rf, randomUUID(), charge);
  assert.equal(missing.status, 404);
  const entries = async (id: string) => (await ledger()).filter(row => row.source_id === id);

  for (const [target, status, reason] of [[b, 404, "not_found"], [ab, 403, "target_not_manageable"]] as const) {
    const id = await create(target);
    for (const action of [charge, waive]) {
      const denied = await decide(rf, id, action);
      assert.equal(denied.status, status, JSON.stringify(denied.body));
      assert.equal(denied.body.error.reason, reason);
      if (status === 404) assert.deepEqual(denied.body.error, missing.body.error);
      const stored = await h.admin.damage.findFirstOrThrow({
        where: { tenant_id: tenantId, id },
        select: { discount_status: true, discount_decided_by: true, discount_decision_action_id: true },
      });
      assert.deepEqual(stored, { discount_status: "pending", discount_decided_by: null, discount_decision_action_id: null });
      assert.deepEqual(await entries(id), []);
    }
  }

  // Confere a revalidação no repositório, mesmo que a checagem anterior tenha aprovado.
  const { RlsPrismaDamageRepository } = await import("../src/modules/damages/damage-prisma.repository.js");
  const repository = new RlsPrismaDamageRepository(h.client);
  const unmanageable = await create(ab);
  await assert.rejects(repository.decideDiscount({
    tenantId, userId: restrictedUserId, damageId: unmanageable, operatorProfileId: ab.id,
    actionId: randomUUID(), decision: "charge", amount: 120, installmentTotal: 1, firstDueDate: new Date("2027-06-01"),
  }), { statusCode: 403, reason: "target_not_manageable" });
  assert.deepEqual(await entries(unmanageable), []);
  assert.equal((await h.admin.damage.findFirstOrThrow({
    where: { tenant_id: tenantId, id: unmanageable },
  })).discount_status, "pending");

  for (const [token, target] of [[rf, a], [organizationApprover, ab]] as const) {
    const id = await create(target);
    const reply = await decide(token, id, charge);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const saved = await entries(id);
    assert.deepEqual(saved.map(row => [row.operator_profile_id, row.direction, Number(row.amount)]), [[target.id, "debit", 120]]);
    const replay = await decide(token, id, charge);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.deepEqual(await entries(id), saved);
  }
  const waived = await create(a);
  const reply = await decide(rf, waived, waive);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const stored = await h.admin.damage.findFirstOrThrow({ where: { tenant_id: tenantId, id: waived } });
  assert.equal(stored.discount_status, "rejected");
  assert.deepEqual(await entries(waived), []);
});

async function ledger() {
  return h.admin.professionalStatementEntry.findMany({
    where: { tenant_id: tenantId },
    select: { id: true, operator_profile_id: true, source_id: true, status: true, amount: true, direction: true },
    orderBy: { id: "asc" },
  });
}

for (const route of ["fines", "damages"]) {
  test(route === "fines" ? "T-USR-63 multa por pátio" : "T-USR-64 dano por pátio", async () => {
    const create = (id: string, token = rf) => call(token, "POST", route, {
      vehicle_id: vehicleId, responsible_operator_profile_id: id,
      ...(route === "fines" ? {
        numero_auto: randomUUID().slice(0, 8), valor: 150, orgao: "DETRAN",
        data_infracao: "2026-06-01T10:00:00.000Z",
      } : {
        work_order_id: workOrderId,
        data: "2026-06-01T10:00:00.000Z", gravidade: "moderada", descricao: "Dano lateral",
        custo_real: 300, responsible_amount: 120, responsible_installment_total: 1,
        responsible_first_due_date: "2027-06-01",
      }),
    });
    const before = await ledger();
    const unknown = await create(randomUUID());
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error.reason, "invalid_operator_profile_reference");
    for (const id of [b.id, foreign.id]) {
      const hidden = await create(id);
      assert.equal(hidden.status, unknown.status);
      assert.deepEqual(hidden.body.error, unknown.body.error);
    }
    const visible = await create(ab.id);
    assert.equal(visible.status, 403);
    assert.equal(visible.body.error.reason, "target_not_manageable");
    assert.deepEqual(await ledger(), before);

    const local = await create(a.id);
    assert.equal(local.status, 201, JSON.stringify(local.body));
    assert.equal(local.body.data.responsibleOperatorProfileId, a.id);
    const entries = (await ledger()).filter(row => row.source_id === local.body.data.id);
    // O dano aguarda aprovação, apenas a multa gera débito imediato.
    assert.deepEqual(entries.map(row => [row.operator_profile_id, row.direction, Number(row.amount)]),
      route === "fines" ? [[a.id, "debit", 150]] : []);
    const shared = await create(ab.id, wide);
    assert.equal(shared.status, 201, JSON.stringify(shared.body));
    const saved = await ledger();
    for (const [record, target, status] of [
      [local, b.id, 400], [shared, a.id, 403], [shared, null, 403],
    ] as const) {
      const path = route + "/" + record.body.data.id;
      const reply = await call(rf, "PATCH", path, { responsible_operator_profile_id: target });
      assert.equal(reply.status, status, JSON.stringify(reply.body));
      assert.equal(reply.body.error.reason, status === 400 ? "invalid_operator_profile_reference" : "target_not_manageable");
      assert.deepEqual(await ledger(), saved);
      const stored = await call(wide, "GET", path);
      assert.equal(stored.status, 200);
      assert.equal(stored.body.data.responsibleOperatorProfileId, record.body.data.responsibleOperatorProfileId);
    }
  });
}
