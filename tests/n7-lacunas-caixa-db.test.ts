import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, portador } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("histórico de pátio fora do alcance responde 404 sem revelar sessão", { timeout: 120_000 }, async () => {
  assert.ok(connectionString, "DATABASE_URL é necessário");
  const h = await montarSessaoReal(connectionString);
  try {
    const org = await novaOrganizacao(h, "n7-caixa", { roleKey: "legacy_release_operator" });
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["patios"] } });
    for (const key of ["charging:settle", "screen:impound_settlement", "screen:patios.cash", "screen:patios.releases"]) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id: org.roleId, permission_id: permission.id } }, update: {}, create: { role_id: org.roleId, permission_id: permission.id } });
    }
    const account = await h.admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa", is_active: true } });
    const a = await h.admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(h.admin, org.tenantId), name: "A", address: "A", financial_account_id: account.id } });
    const b = await h.admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(h.admin, org.tenantId), name: "B", address: "B", financial_account_id: account.id } });
    await h.admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: a.id, created_by: org.userId, updated_by: org.userId } });
    const hidden = await h.admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: b.id, account_id: account.id, status: "closed", opening_amount: 100, expected_amount: 100, counted_amount: 155, difference_amount: 55, difference_justification: "Conferência", opened_by: org.userId, closed_by: org.userId, opened_at: new Date(Date.now() - 3600000), closed_at: new Date() } });
    const visible = await h.admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: a.id, account_id: account.id, status: "closed", opening_amount: 100, expected_amount: 100, counted_amount: 100, difference_amount: 0, opened_by: org.userId, closed_by: org.userId, opened_at: new Date(Date.now() - 3600000), closed_at: new Date() } });
    const session = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    const response = await fetch(`${h.baseUrl}/api/v1/yard-cash-sessions/history?yard_id=${b.id}`, { headers: portador(session.accessToken) });
    const body = await response.text();
    const ownResponse = await fetch(`${h.baseUrl}/api/v1/yard-cash-sessions/history?yard_id=${a.id}`, { headers: portador(session.accessToken) });
    const ownBody = await ownResponse.text();
    assert.equal(ownResponse.status, 200, ownBody);
    assert.ok(ownBody.includes(visible.id));
    const missingResponse = await fetch(`${h.baseUrl}/api/v1/yard-cash-sessions/history?yard_id=${randomUUID()}`, { headers: portador(session.accessToken) });
    const missingBody = await missingResponse.text();
    assert.equal(missingResponse.status, 404, missingBody);
    assert.equal(body, missingBody);
    assert.equal(response.status, 404, body);
    assert.equal(JSON.parse(body).error.reason, "cash_session_not_found");
    assert.equal(body.includes(hidden.id), false);
    assert.equal(body.includes("155.00"), false);
  } finally {
    await desmontarSessaoReal(h);
  }
});
