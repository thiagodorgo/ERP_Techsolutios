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
  for (const path of [list, `${list}/report`, `${list}/daily-summary`, `${list}/${randomUUID()}/print`]) {
    assert.equal((await requestJson(h.baseUrl, path, { headers })).status, 403, path);
  }
  const panel = await requestJson(h.baseUrl, `${list}?processId=${randomUUID()}`, { headers });
  assert.equal(panel.status, 200, "o painel do processo não é da tela desligada");
  // Sem negação nem concessão de tela: o papel que lê as notas abre a tela, como no menu.
  await db.userPermissionGrant.delete({ where: { id: deniedScreen.id } });
  assert.equal((await requestJson(h.baseUrl, list, { headers })).status, 200, "gestor abre a lista");
  assert.equal((await requestJson(h.baseUrl, `${list}/report`, { headers })).status, 403, "sem reports:export");
  const exportPermission = await ensurePermission(db, "reports:export");
  await db.rolePermission.create({ data: { role_id: roleId, permission_id: exportPermission.id } });
  const report = await requestJson(h.baseUrl, `${list}/report`, { headers });
  assert.equal(report.status, 200, JSON.stringify(report.body));
  assert.equal((report.body.data as { total_amount_cents: number }).total_amount_cents, 0);
  const foreign = await novaOrganizacao(h, "fiscal-relatorio-outra", { roleKey: "manager" });
  const foreignYard = await db.yard.create({ data: { tenant_id: foreign.tenantId, branch_id: await insertFilialSql(db, foreign.tenantId), name: "Outro pátio", address: "Rua C" } });
  async function makeDocument(tenant: string, user: string, yard: string, plate?: string) {
    const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant, name: `Perfil ${yard}`, scope: "PUBLIC_AGREEMENT" } });
    const process = await db.impoundProcess.create({ data: {
      tenant_id: tenant, profile_id: profile.id, yard_id: yard, origin_authority: "Autoridade",
      ...(plate ? { vehicle_plate: plate } : { vehicle_unidentified: true, unidentified_reason: "Não identificada" }), status: "ACTIVE_CUSTODY", entered_at: new Date(),
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const charge = await db.processCharge.create({ data: { tenant_id: tenant, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: 10, total_amount: 10, currency: "BRL" } });
    const classification = await db.fiscalServiceClassification.findFirst({ where: { tenant_id: tenant, service_code: "06.04" } }) ?? await db.fiscalServiceClassification.create({ data: { tenant_id: tenant, service_code: "06.04", description: "Serviço", created_by: user, updated_by: user } });
    const rule = await db.fiscalTaxRule.create({ data: { tenant_id: tenant, yard_id: yard, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS", rate_percent: 5, regime: "1", created_by: user } });
    const issuer = await db.tenantFiscalSetting.create({ data: { tenant_id: tenant, scope_type: "TENANT", issuer_document: "12345678000190", issuer_municipality_code: "3550308", credential_secret_ref: "secret://fixture", created_by: user } });
    return db.fiscalDocument.create({ data: {
      tenant_id: tenant, process_id: process.id, yard_id: yard, charge_id: charge.id, status: "CONFIRMED", total_amount: 10,
      recipient_role: "OWNER", recipient_snapshot: { displayName: "Tomador Exemplo" }, service_snapshot: { description: "Guarda e remoção" }, classification_id: classification.id,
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
  const ownNote = await makeDocument(tenantId, userId, yardA.id, "ABC1D23");
  for (const path of [list, `${list}/report`]) {
    const own = await requestJson(h.baseUrl, path, { headers });
    const items = (own.body.data as { items: { id: string; plate: string; partyName: string }[] }).items;
    assert.deepEqual(items.map(({ id, plate, partyName }) => ({ id, plate, partyName })), [{ id: ownNote.id, plate: "ABC1D23", partyName: "T. E." }], path);
    assert.equal((own.body.data as { total_amount_cents: number }).total_amount_cents, 1000, path);
  }
  await db.rolePermission.create({ data: { role_id: roleId, permission_id: screen.id } });
  const detail = await requestJson(h.baseUrl, `${list}/${ownNote.id}`, { headers });
  assert.equal(detail.status, 200);
  const { origin, ...detailWithoutOrigin } = detail.body.data as Record<string, unknown>;
  assert.deepEqual(origin, {
    yardId: yardA.id, processId: ownNote.process_id, serviceDescription: "Guarda e remoção",
  });
  // T-07c-ORIGEM-PERMISSAO: a negação da chave de tela preserva o detalhe sem Origem.
  const deniedOriginScreen = await db.userPermissionGrant.create({
    data: { tenant_id: tenantId, user_id: userId, permission_id: screen.id, effect: "deny", reason: "teste", created_by: userId, updated_by: userId },
  });
  const deniedDetail = await requestJson(h.baseUrl, `${list}/${ownNote.id}`, { headers });
  assert.equal(deniedDetail.status, 200);
  assert.deepEqual(deniedDetail.body.data, detailWithoutOrigin);
  await db.userPermissionGrant.delete({ where: { id: deniedOriginScreen.id } });
  // Emissões por dia: 23:30 de 01/12 em São Paulo já é 02/12 em UTC, e a nota do outro pátio e da outra organização não somam.
  const issued = new Date("2026-12-02T02:30:00.000Z");
  for (const note of [ownNote, otherYardNote, otherOrgNote]) await db.fiscalDocument.update({ where: { id: note.id }, data: { issued_at: issued } });
  const period = "issued_from=2026-12-01T03:00:00.000Z&issued_to=2026-12-03T02:59:59.999Z";
  const daily = await requestJson(h.baseUrl, `${list}/daily-summary?${period}`, { headers });
  assert.equal(daily.status, 200, JSON.stringify(daily.body));
  assert.deepEqual(daily.body.data, {
    from: "2026-12-01", to: "2026-12-02", total_items: 1, total_amount_cents: 1000,
    days: [{ date: "2026-12-01", total_items: 1, total_amount_cents: 1000 }, { date: "2026-12-02", total_items: 0, total_amount_cents: 0 }],
    previous: { from: "2026-11-29", to: "2026-11-30", total_items: 0, total_amount_cents: 0 },
  });
  const samePeriod = await requestJson(h.baseUrl, `${list}?${period}`, { headers });
  assert.equal((samePeriod.body.data as { total_amount_cents: number }).total_amount_cents, 1000, "o mesmo recorte da lista");
  const missing = await requestJson(h.baseUrl, `${list}/${randomUUID()}/print`, { headers });
  assert.equal(missing.status, 404);
  assert.deepEqual(await requestJson(h.baseUrl, `${list}/${otherYardNote.id}/print`, { headers }), missing);
  assert.deepEqual(await requestJson(h.baseUrl, `${list}/${otherOrgNote.id}/print`, { headers }), missing);
});
