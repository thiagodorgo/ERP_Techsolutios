// B-LEG-M07-04 · A13/T-15 — arquivo legado e documento manual: 404/422 nomeado, NENHUMA escrita,
// nenhuma reemissão. Prova -db pela ROTA real (servidor de pé, JWT real, papel de aplicação
// NOSUPERUSER NOBYPASSRLS do arnês de sessão):
//   - id de registro do arquivo legado (M07-08, historical_records), id desconhecido, nota de
//     outra organização e nota de pátio fora do escopo recebem o MESMO 404 uniforme em
//     refresh/cancel/archive — nunca um 403 que revele existência;
//   - estado inválido recebe 422 nomeado (cancel sem despacho externo, archive fora de REJECTED,
//     refresh em CANCELLED, motivo vazio no cancel);
//   - documento manual: void/arquivos com id alheio ou legado → 404, sem tocar no arquivo;
//   - em TODOS os casos: linha da nota byte a byte igual, zero linhas novas em
//     fiscal_document_actions/fiscal_document_events/fiscal_manual_documents, histórico legado
//     intacto e nenhuma nota nova (nenhuma reemissão).
//
// VERMELHO-CONTROLE (qual regra, removida, derruba este teste):
// - RC1: remover `assertDocumentActionScope` de loadDocumentInScope/cancel
//   (fiscal-document.service.ts) — a nota do pátio alheio deixa de dar 404 uniforme (cai no
//   estado/ação) e a bateria de 404 fica vermelha.
// - RC2: remover as guardas de estado (hasExternalDispatch em cancel/refresh;
//   `cancel_invalid_state`/`archive_invalid_state`/`refresh_invalid_state`) — os 422 nomeados
//   viram 200/202/503 com escrita (intent/lease) e as asserções de estado + zero-escrita ficam
//   vermelhas.
// - RC3: resolver indevidamente o id do arquivo legado (qualquer fallback que encontre a linha
//   de historical_records) — o 404 uniforme do legado fica vermelho.
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, portador } from "./helpers/users-seg-desativado-sessao.js";

test("T-15 DB: arquivo legado e fora do escopo recebem 404 uniforme, estado invalido recebe 422 nomeado — tudo sem escrita nem reemissao", async (t) => {
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "DATABASE_URL é obrigatória no backend-postgres");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const h = await montarSessaoReal(connection);
  t.after(() => desmontarSessaoReal(h));
  const db = h.admin;

  const org = await novaOrganizacao(h, "t15-fiscal", { roleKey: "manager" });
  const { tenantId, userId, roleId, email, password } = org;
  await db.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
  for (const key of [
    "fiscal_documents:read", "fiscal_documents:refresh", "fiscal_documents:cancel",
    "fiscal_documents:archive_rejected", "fiscal_documents:issue", "screen:patios:processo:nfse",
  ]) {
    const permission = await ensurePermission(db, key);
    await db.rolePermission.create({ data: { role_id: roleId, permission_id: permission.id } });
  }
  const yardA = await db.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(db, tenantId), name: "Pátio A", address: "Rua A", city_ibge_code: "3550308" } });
  const yardB = await db.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(db, tenantId), name: "Pátio B", address: "Rua B", city_ibge_code: "3304557" } });
  // Escopo pessoal do ator: SÓ o pátio A — o pátio B é "fora do escopo" dentro da própria organização.
  await db.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yardA.id, created_by: userId, updated_by: userId } });
  const headers = portador((await entrar(h, { tenantId, email, password })).accessToken);

  async function makeProcess(yard: string, tenant = tenantId) {
    const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant, name: `Perfil ${yard} ${randomUUID()}`, scope: "PUBLIC_AGREEMENT" } });
    const process = await db.impoundProcess.create({ data: {
      tenant_id: tenant, profile_id: profile.id, yard_id: yard, origin_authority: "Autoridade",
      vehicle_unidentified: true, unidentified_reason: "Não identificada", status: "ACTIVE_CUSTODY", entered_at: new Date(),
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const charge = await db.processCharge.create({ data: { tenant_id: tenant, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: 10, total_amount: 10, currency: "BRL" } });
    return { process, charge, profile };
  }

  // O banco aceita um código de serviço vigente por organização e um ISS vigente por pátio: as notas repartem os dois.
  const classifications = new Map<string, { id: string }>();
  const taxRules = new Map<string, { id: string }>();

  async function makeDocument(yard: string, status: string, extra: Record<string, unknown> = {}, tenant = tenantId, user = userId) {
    const { process, charge } = await makeProcess(yard, tenant);
    const classification = classifications.get(tenant) ?? await db.fiscalServiceClassification.create({ data: { tenant_id: tenant, service_code: "06.04", description: "Serviço", created_by: user, updated_by: user } });
    classifications.set(tenant, classification);
    const rule = taxRules.get(yard) ?? await db.fiscalTaxRule.create({ data: { tenant_id: tenant, yard_id: yard, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS", rate_percent: 5, regime: "1", created_by: user } });
    taxRules.set(yard, rule);
    const issuer = await db.tenantFiscalSetting.create({ data: { tenant_id: tenant, scope_type: "TENANT", issuer_document: "12345678000190", issuer_municipality_code: "3550308", credential_secret_ref: "secret://fixture", created_by: user } });
    return db.fiscalDocument.create({ data: {
      tenant_id: tenant, process_id: process.id, yard_id: yard, charge_id: charge.id, status, total_amount: 10,
      recipient_role: "OWNER", recipient_snapshot: { displayName: "Tomador Exemplo" }, service_snapshot: { description: "Guarda e remoção" },
      classification_id: classification.id, tax_rule_id: rule.id, issuer_setting_id: issuer.id,
      actor_id: user, client_action_id: randomUUID(), payload_digest: "synthetic",
      created_by: user, updated_by: user, ...extra,
    } });
  }

  // Mundo da prova: nota DRAFT sem despacho, CONFIRMED com despacho externo, CANCELLED, nota do
  // pátio B (fora do escopo), nota de outra organização e o registro do arquivo legado (M07-08).
  const draft = await makeDocument(yardA.id, "DRAFT");
  const confirmed = await makeDocument(yardA.id, "CONFIRMED", { external_id: "EXT-T15-1", dispatch_state: "DONE", issued_at: new Date(), confirmed_at: new Date() });
  const cancelled = await makeDocument(yardA.id, "CANCELLED", { external_id: "EXT-T15-2", dispatch_state: "DONE", cancelled_at: new Date() });
  const yardBNote = await makeDocument(yardB.id, "CONFIRMED", { external_id: "EXT-T15-3", dispatch_state: "DONE" });
  const foreign = await novaOrganizacao(h, "t15-outra", { roleKey: "manager" });
  const foreignNote = await makeDocument(
    await db.yard.create({ data: { tenant_id: foreign.tenantId, branch_id: await insertFilialSql(db, foreign.tenantId), name: "Pátio externo", address: "Rua C" } }).then((yard) => yard.id),
    "CONFIRMED", { external_id: "EXT-T15-4", dispatch_state: "DONE" }, foreign.tenantId, foreign.userId,
  );
  const legacy = await db.historicalRecord.create({ data: {
    tenant_id: tenantId, source_system: "sistema_antigo", source_table: "documentos_fiscais",
    source_key: `df-${randomUUID()}`, record_class: "historical", period_state: "closed",
    payload: { df_numero: "31618", df_placa: "AAA0000", df_status: "confirmada" },
    payload_schema_version: "documentos_fiscais@1",
  } });

  const writeTotals = async () => ({
    actions: await db.fiscalDocumentAction.count({ where: { tenant_id: tenantId } }),
    events: await db.fiscalDocumentEvent.count({ where: { tenant_id: tenantId } }),
    documents: await db.fiscalDocument.count({ where: { tenant_id: tenantId } }),
    manual: await db.fiscalManualDocument.count({ where: { tenant_id: tenantId } }),
    foreignDocuments: await db.fiscalDocument.count({ where: { tenant_id: foreign.tenantId } }),
  });
  const before = {
    totals: await writeTotals(),
    draft: await db.fiscalDocument.findUnique({ where: { id: draft.id } }),
    confirmed: await db.fiscalDocument.findUnique({ where: { id: confirmed.id } }),
    cancelled: await db.fiscalDocument.findUnique({ where: { id: cancelled.id } }),
    yardBNote: await db.fiscalDocument.findUnique({ where: { id: yardBNote.id } }),
    foreignNote: await db.fiscalDocument.findUnique({ where: { id: foreignNote.id } }),
    legacy: await db.historicalRecord.findUnique({ where: { id: legacy.id } }),
  };

  // 1) 404 UNIFORME: arquivo legado, id inexistente, pátio fora do escopo e outra organização —
  //    o mesmo corpo nas três rotas de ação (nunca 403/409 que revele existência).
  const unknownId = randomUUID();
  const bodies: unknown[] = [];
  for (const id of [legacy.id, unknownId, yardBNote.id, foreignNote.id]) {
    for (const action of ["refresh", "cancel", "archive"]) {
      const response = await requestJson(h.baseUrl, `/api/v1/fiscal/documents/${id}/${action}`, {
        method: "POST", headers, body: { client_action_id: `t15-${randomUUID()}`, reason: "Sonda T-15 do arquivo legado" },
      });
      assert.equal(response.status, 404, `${action} em ${id === legacy.id ? "registro legado" : id} responde 404`);
      bodies.push(response.body);
    }
  }
  for (const body of bodies) {
    assert.deepEqual(body, bodies[0], "o 404 do legado é indistinguível do inexistente/alheio");
  }
  assert.equal((bodies[0] as { error: { code: string; reason: string } }).error.code, "NOT_FOUND");

  // 2) Documento manual: id legado/desconhecido recebe 404 sem criar nada.
  for (const id of [legacy.id, unknownId]) {
    const voided = await requestJson(h.baseUrl, `/api/v1/impound-processes/${draft.process_id}/manual-fiscal-documents/${id}/void`, {
      method: "POST", headers, body: { client_action_id: `t15-${randomUUID()}`, reason: "Sonda manual T-15" },
    });
    assert.equal(voided.status, 404, `void manual em ${id} responde 404`);
    const files = await requestJson(h.baseUrl, `/api/v1/impound-processes/${draft.process_id}/manual-fiscal-documents/${id}/files`, { headers });
    assert.equal(files.status, 404, `arquivos manuais em ${id} responde 404`);
  }

  // 3) 422 NOMEADO no estado inválido — cada recusa antes de qualquer escrita.
  const invalidState = [
    { path: `/api/v1/fiscal/documents/${draft.id}/cancel`, body: { client_action_id: `t15-${randomUUID()}`, reason: "Sonda de estado" }, reason: "fiscal_document_not_external" },
    { path: `/api/v1/fiscal/documents/${draft.id}/refresh`, body: undefined, reason: "fiscal_document_not_external" },
    { path: `/api/v1/fiscal/documents/${cancelled.id}/refresh`, body: undefined, reason: "refresh_invalid_state" },
    { path: `/api/v1/fiscal/documents/${confirmed.id}/archive`, body: { client_action_id: `t15-${randomUUID()}` }, reason: "archive_invalid_state" },
    { path: `/api/v1/fiscal/documents/${confirmed.id}/cancel`, body: { client_action_id: `t15-${randomUUID()}`, reason: "  " }, reason: "cancel_reason_required" },
  ] as const;
  for (const probe of invalidState) {
    const response = await requestJson(h.baseUrl, probe.path, {
      method: "POST", headers, ...(probe.body ? { body: probe.body } : {}),
    });
    assert.equal(response.status, 422, `${probe.path} responde 422 (veio ${response.status}: ${JSON.stringify(response.body)})`);
    assert.equal((response.body as { error: { reason: string } }).error.reason, probe.reason, probe.path);
  }

  // 4) ZERO ESCRITA: nada mudou, nada novo, nenhuma reemissão — do lado de cá e do lado alheio.
  const after = {
    totals: await writeTotals(),
    draft: await db.fiscalDocument.findUnique({ where: { id: draft.id } }),
    confirmed: await db.fiscalDocument.findUnique({ where: { id: confirmed.id } }),
    cancelled: await db.fiscalDocument.findUnique({ where: { id: cancelled.id } }),
    yardBNote: await db.fiscalDocument.findUnique({ where: { id: yardBNote.id } }),
    foreignNote: await db.fiscalDocument.findUnique({ where: { id: foreignNote.id } }),
    legacy: await db.historicalRecord.findUnique({ where: { id: legacy.id } }),
  };
  assert.deepEqual(after.totals, before.totals, "nenhuma linha nova em ações/eventos/notas/manuais");
  assert.deepEqual(after.draft, before.draft, "a nota DRAFT não foi tocada");
  assert.deepEqual(after.confirmed, before.confirmed, "a nota CONFIRMED não foi tocada");
  assert.deepEqual(after.cancelled, before.cancelled, "a nota CANCELLED não foi tocada");
  assert.deepEqual(after.yardBNote, before.yardBNote, "a nota do pátio alheio não foi tocada");
  assert.deepEqual(after.foreignNote, before.foreignNote, "a nota da outra organização não foi tocada");
  assert.deepEqual(after.legacy, before.legacy, "o registro do arquivo legado está intacto");
});
