import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, portador } from "./helpers/users-seg-desativado-sessao.js";

test("T-07 DB: sessão real respeita negação da tela e exige exportação no relatório", async (t) => {
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "DATABASE_URL é obrigatória no backend-postgres");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const h = await montarSessaoReal(connection);
  t.after(() => desmontarSessaoReal(h));
  const db = h.admin;
  const org = await novaOrganizacao(h, "fiscal-relatorio", { roleKey: "manager" });
  const { tenantId, userId, roleId, email, password } = org;
  await db.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
  for (const key of ["fiscal_documents:read", "reports:read", "reports:money:read"]) {
    const permission = await ensurePermission(db, key);
    await db.rolePermission.create({ data: { role_id: roleId, permission_id: permission.id } });
  }
  const yardA = await db.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(db, tenantId), name: "Pátio A", address: "Rua A" } });
  const yardB = await db.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(db, tenantId), name: "Pátio B", address: "Rua B" } });
  await db.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yardA.id, created_by: userId, updated_by: userId } });
  const screen = await ensurePermission(db, "screen:finance.fiscalDocuments");
  const deniedScreen = await db.userPermissionGrant.create({ data: { tenant_id: tenantId, user_id: userId, permission_id: screen.id, effect: "deny", reason: "teste", created_by: userId, updated_by: userId } });
  const headers = portador((await entrar(h, { tenantId, email, password })).accessToken);
  const list = "/api/v1/fiscal/documents";
  for (const path of [list, `${list}/report`, `${list}/${randomUUID()}/print`]) {
    assert.equal((await requestJson(h.baseUrl, path, { headers })).status, 403, path);
  }
  await db.userPermissionGrant.update({ where: { id: deniedScreen.id }, data: { effect: "allow" } });
  assert.equal((await requestJson(h.baseUrl, `${list}/report`, { headers })).status, 403, "sem reports:export");
  const exportPermission = await ensurePermission(db, "reports:export");
  await db.rolePermission.create({ data: { role_id: roleId, permission_id: exportPermission.id } });
  const report = await requestJson(h.baseUrl, `${list}/report`, { headers });
  assert.equal(report.status, 200, JSON.stringify(report.body));
  assert.equal((report.body.data as { total_amount_cents: number }).total_amount_cents, 0);
  const foreign = await novaOrganizacao(h, "fiscal-relatorio-outra", { roleKey: "manager" });
  const foreignYard = await db.yard.create({ data: { tenant_id: foreign.tenantId, branch_id: await insertFilialSql(db, foreign.tenantId), name: "Outro pátio", address: "Rua C" } });
  async function makeDocument(tenant: string, user: string, yard: string) {
    const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const process = await db.impoundProcess.create({ data: {
      tenant_id: tenant, profile_id: profile.id, yard_id: yard, origin_authority: "Autoridade",
      vehicle_unidentified: true, unidentified_reason: "Não identificada", status: "ACTIVE_CUSTODY", entered_at: new Date(),
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const charge = await db.processCharge.create({ data: { tenant_id: tenant, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: 10, total_amount: 10, currency: "BRL" } });
    const classification = await db.fiscalServiceClassification.create({ data: { tenant_id: tenant, service_code: "06.04", description: "Serviço", created_by: user, updated_by: user } });
    const rule = await db.fiscalTaxRule.create({ data: { tenant_id: tenant, yard_id: yard, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS", rate_percent: 5, regime: "1", created_by: user } });
    const issuer = await db.tenantFiscalSetting.create({ data: { tenant_id: tenant, scope_type: "TENANT", issuer_document: "12345678000190", issuer_municipality_code: "3550308", credential_secret_ref: "secret://fixture", created_by: user } });
    return db.fiscalDocument.create({ data: {
      tenant_id: tenant, process_id: process.id, yard_id: yard, charge_id: charge.id, status: "CONFIRMED", total_amount: 10,
      recipient_role: "OWNER", recipient_snapshot: {}, service_snapshot: {}, classification_id: classification.id,
      tax_rule_id: rule.id, issuer_setting_id: issuer.id, actor_id: user, client_action_id: randomUUID(),
      payload_digest: "synthetic", dispatch_state: "DONE", created_by: user, updated_by: user,
    } });
  }
  const otherYardNote = await makeDocument(tenantId, userId, yardB.id);
  const otherOrgNote = await makeDocument(foreign.tenantId, foreign.userId, foreignYard.id);
  const scopedReport = await requestJson(h.baseUrl, `${list}/report`, { headers });
  assert.equal(scopedReport.status, 200, JSON.stringify(scopedReport.body));
  assert.equal((scopedReport.body.data as { total_items: number }).total_items, 0);
  assert.equal((scopedReport.body.data as { total_amount_cents: number }).total_amount_cents, 0);
  const missing = await requestJson(h.baseUrl, `${list}/${randomUUID()}/print`, { headers });
  assert.equal(missing.status, 404);
  assert.deepEqual(await requestJson(h.baseUrl, `${list}/${otherYardNote.id}/print`, { headers }), missing);
  assert.deepEqual(await requestJson(h.baseUrl, `${list}/${otherOrgNote.id}/print`, { headers }), missing);
});
