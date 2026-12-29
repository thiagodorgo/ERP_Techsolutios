import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } from "./helpers/users-seg-desativado-sessao.js";

test("T-USR-40a–e alcance real na liquidação e reconciliação", async t => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const h = await montarSessaoReal(process.env.DATABASE_URL!);
  t.after(() => desmontarSessaoReal(h));
  const { admin } = h;
  const { tenantId: tenant_id } = await novaOrganizacao(h, "alvob5");
  await admin.tenant.update({
    where: { id: tenant_id },
    data: { modules: ["dashboard", "commissions", "finance"] },
  });
  const role = await admin.role.create({ data: { tenant_id, key: "finance", name: "Financeiro", scope: "tenant" } });
  for (const key of ["commissions:calculate", "commissions:settle"]) {
    const permission = await ensurePermission(admin, key);
    await admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
  }
  const url = h.baseUrl + "/api/v1/commissions/";
  const yard = async () => (await admin.yard.create({ data: { tenant_id, branch_id: await insertFilialSql(admin, tenant_id), name: randomUUID(), address: "Rua" } })).id;
  const a = await yard();
  const b = await yard();
  async function person(...yards: string[]) {
    const { id } = await admin.user.create({ data: {
      tenant_id, name: "Teste", email: randomUUID() + "@example.com", status: "active",
    } });
    for (const yard_id of yards) {
      await admin.userAccessScope.create({ data: {
        tenant_id, user_id: id, scope_type: "YARD", yard_id, created_by: id, updated_by: id,
      } });
    }
    return id;
  }
  const user = await novoUsuario(h, tenant_id, "financeiro", "finance");
  const actor = user.userId;
  await admin.userAccessScope.create({ data: {
    tenant_id, user_id: actor, scope_type: "YARD", yard_id: a, created_by: actor, updated_by: actor,
  } });
  const session = await entrar(h, { tenantId: tenant_id, email: user.email, password: user.password });
  const policy = await admin.commissionPolicy.create({ data: {
    tenant_id, name: "Teste", scope: "tenant", vertical: "field_services", effective_from: new Date(),
  } });
  async function calculation(...yards: string[]) {
    const payee_id = await person(...yards);
    await admin.operatorProfile.create({ data: { tenant_id, user_id: payee_id, full_name: "Teste", is_active: true } });
    const basis = await admin.commissionBasisEvent.create({ data: {
      tenant_id, source_type: "manual", source_id: randomUUID(), source_event_name: "manual",
      idempotency_key: randomUUID(), occurred_at: new Date(), payload: {},
    } });
    return (await admin.commissionCalculation.create({ data: {
      tenant_id, basis_event_id: basis.id, policy_id: policy.id, payee_id, amount: 10,
      status: "approved", calculation_snapshot: {}, idempotency_key: randomUUID(),
    } })).id;
  }
  const local = await calculation(a);
  const outside = await calculation(b);
  const both = await calculation(a,b);
  async function post(calculationIds?: string[]) {
    const response = await fetch(url + (calculationIds ? "settlements" : "reconcile"), {
      method: "POST",
      headers: { "content-type": "application/json", ...portador(session.accessToken) },
      body: JSON.stringify({ calculationIds }),
    });
    return { status: response.status, body: await response.json() };
  }
  const snapshot = () => admin.$queryRaw<Array<{ credits: number; paid: number; audits: number }>>`
    SELECT (SELECT count(*)::int FROM professional_statement_entries WHERE tenant_id = ${tenant_id}::uuid) AS credits,
           (SELECT count(*)::int FROM commission_calculations WHERE tenant_id = ${tenant_id}::uuid
             AND (settled_at IS NOT NULL OR settlement_ref IS NOT NULL)) AS paid,
           (SELECT count(*)::int FROM audit_logs WHERE tenant_id = ${tenant_id}::uuid) AS audits`;
  const before = await snapshot();
  const absent = await post([randomUUID()]);
  assert.equal(absent.status, 404);
  for (const ids of [[outside], [local, outside], [both, outside], [local, both], undefined]) {
    const result = await post(ids);
    assert.deepEqual(await snapshot(), before);
    if (ids?.includes(outside)) {
      assert.deepEqual(result, absent);
    } else {
      assert.equal(result.status, 403);
      if (ids) assert.match(JSON.stringify(result.body), /target_not_manageable/);
    }
  }
  await admin.userAccessScope.deleteMany({ where: { tenant_id, user_id: actor } });
  await admin.userAccessScope.create({ data: {
    tenant_id, user_id: actor, scope_type: "ORGANIZATION", created_by: actor, updated_by: actor,
  } });
  assert.equal((await post()).status, 200);
  for (const settledCount of [2, 0]) {
    const result = await post([local, outside]);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.settledCount, settledCount);
    const [state] = await snapshot();
    assert.equal(state!.credits, 2);
    assert.equal(state!.paid, 2);
  }
  await admin.userAccessScope.deleteMany({ where: { tenant_id, user_id: actor, scope_type: "ORGANIZATION" } });
  await admin.userAccessScope.create({ data: {
    tenant_id, user_id: actor, scope_type: "YARD", yard_id: a, created_by: actor, updated_by: actor,
  } });
  const paid = await snapshot();
  assert.deepEqual(await post([outside]), absent);
  assert.deepEqual(await snapshot(), paid);

  const localUnpaid = await calculation(a);
  const localResult = await post([localUnpaid]);
  assert.equal(localResult.status, 200, JSON.stringify(localResult.body));
  assert.equal(localResult.body.data.settledCount, 1);
  const [state] = await snapshot();
  assert.equal(state!.credits, 3);
  assert.equal(state!.paid, 3);
});
