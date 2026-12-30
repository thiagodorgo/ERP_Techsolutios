import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, portador } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;

test("T-11 DB: projeção, prévia e quitação aplicam 48 h inclusive no pátio e preservam o financeiro no 422", {
  skip: !connectionString && "backend-postgres fornece banco migrado",
}, async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";

  const h = await montarSessaoReal(connectionString!);
  t.after(() => desmontarSessaoReal(h));
  const db = h.admin;
  const { tenantId, userId, roleId, email, password } = await novaOrganizacao(h, "fiscal-019", { roleKey: "manager" });
  const tenant = { tenant_id: tenantId };
  await db.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
  for (const key of ["charging:settle", "screen:impound_settlement", "charging:read", "charging:project", "screen:impound_charges"]) {
    const permission = await ensurePermission(db, key);
    await db.rolePermission.create({ data: { role_id: roleId, permission_id: permission.id } });
  }

  const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
  const branchId = await insertFilialSql(db, tenantId, { name: "Filial" });
  const account = await db.financialAccount.create({ data: {
    ...tenant, name: "Conta do pátio", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true,
  } });
  const makeYard = (name: string) => db.yard.create({ data: {
    ...tenant, branch_id: branchId, name, address: "Rua 1", financial_account_id: account.id,
  } });
  const yard = await makeYard("Pátio do balcão");
  const otherYard = await makeYard("Outro pátio");
  for (const allowedYard of [yard, otherYard]) {
    await db.userAccessScope.create({ data: {
      ...tenant, user_id: userId, scope_type: "YARD", yard_id: allowedYard.id, created_by: userId, updated_by: userId,
    } });
  }
  const headers = portador((await entrar(h, { tenantId, email, password })).accessToken);
  const now = new Date();
  // A projeção em dois dias deve manter a fração de segundo da entrada.
  now.setUTCMilliseconds(437);
  t.mock.timers.enable({ apis: ["Date"], now });

  const catalog = await db.serviceCatalog.create({ data: { ...tenant, name: "Diária" } });
  const table = await db.priceTable.create({ data: {
    ...tenant, name: "Tabela de diárias", currency: "BRL", status: "published", is_active: true,
  } });
  await db.tariff.create({ data: {
    ...tenant, price_table_id: table.id, service_catalog_id: catalog.id, name: "Diária",
    unit_price: "30.00", currency: "BRL", origin: "test", billing_mode: "DAILY", status: "active", is_active: true,
  } });
  const profile = await db.jurisdictionProfile.create({ data: {
    ...tenant, name: "Perfil", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60,
    auction_edict_business_days: 15, daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
    daily_service_catalog_id: catalog.id,
  } });
  const makeProcess = async (yardId: string, status: "RELEASE_IN_PROGRESS" | "RELEASED" | "ACTIVE_CUSTODY") => {
    const released = status === "RELEASED";
    const enteredAt = released ? new Date(now.getTime() - 72 * 60 * 60_000) : now;
    const process = await db.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_model: "Modelo sintético",
      vehicle_color: "Prata",
      ...tenant, profile_id: profile.id, yard_id: yardId, origin_authority: "Autoridade sintética",
      vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
      status, entered_at: enteredAt, frozen_at: status === "ACTIVE_CUSTODY" ? null : enteredAt,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      custody_seq_head: 1, custody_hash_head: "a".repeat(64),
    } });
    await db.custodyEvent.create({ data: {
      ...tenant, process_id: process.id, seq: 1, type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL" },
      occurred_at: enteredAt, prev_hash: "b".repeat(64), hash: "a".repeat(64),
    } });
    const charge = await db.processCharge.create({ data: {
      ...tenant, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: 200, total_amount: 200, currency: "BRL",
      ...(released ? { settled_at: enteredAt } : {}),
    } });
    return { id: process.id, chargeId: charge.id, yardId };
  };

  const vehicle = await makeProcess(yard.id, "RELEASE_IN_PROGRESS");
  const affected = await makeProcess(yard.id, "RELEASED");
  const elsewhere = await makeProcess(otherYard.id, "RELEASED");
  const primaryProjection = await makeProcess(yard.id, "ACTIVE_CUSTODY");
  const alternateProjection = await makeProcess(otherYard.id, "ACTIVE_CUSTODY");
  const classification = await db.fiscalServiceClassification.create({ data: {
    ...tenant, service_code: "06.04", description: "Estadia e remoção", created_by: userId, updated_by: userId,
  } });
  const taxRule = await db.fiscalTaxRule.create({ data: {
    ...tenant, yard_id: yard.id, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS",
    rate_percent: 5, regime: "1", created_by: userId,
  } });
  const issuer = await db.tenantFiscalSetting.create({ data: {
    ...tenant, scope_type: "TENANT", issuer_document: "12345678000190", issuer_municipality_code: "3550308",
    dps_series: "00001", credential_secret_ref: "secret://fiscal/sintetico", created_by: userId,
  } });
  const at48h = new Date(now.getTime() - 48 * 60 * 60_000);
  const at47h59 = new Date(at48h.getTime() + 60_000);
  const makeNote = (process: typeof vehicle, issuedAt: Date) => db.fiscalDocument.create({ data: {
    ...tenant, process_id: process.id, yard_id: process.yardId, charge_id: process.chargeId,
    status: "PROCESSING", issued_at: issuedAt, total_amount: 200, recipient_role: "OWNER",
    recipient_snapshot: { displayName: "Pessoa sintética" }, service_snapshot: {},
    classification_id: classification.id, tax_rule_id: taxRule.id, issuer_setting_id: issuer.id,
    actor_id: userId, client_action_id: randomUUID(), payload_digest: "synthetic",
    dispatch_state: "DONE", created_by: userId, updated_by: userId,
  } });
  const note = await makeNote(affected, at48h);
  const alternateNote = await makeNote(elsewhere, at48h);

  const route = `/api/v1/impound-processes/${vehicle.id}/charges`;
  const { deriveBusinessDate } = await import("../src/config/business-time.js");
  const future = deriveBusinessDate(new Date(now.getTime() + 2 * 24 * 60 * 60_000));
  const body = { client_action_id: randomUUID(), amount: "200.00", account_id: account.id, payment_method: "pix", occurred_at: deriveBusinessDate(now) };
  const preview = () => requestJson(h.baseUrl, `${route}/settlement-preview`, { method: "GET", headers });
  const settle = () => requestJson(h.baseUrl, `${route}/settle`, { method: "POST", headers, body });
  const statement = (processId: string, asOf?: string) => requestJson(
    h.baseUrl, `/api/v1/impound-processes/${processId}/charges/statement${asOf ? `?asOf=${asOf}` : ""}`,
    { method: "GET", headers },
  );
  const projectionAudits = () => db.auditLog.findMany({
    where: { ...tenant, action: "charging.statement.projected" }, orderBy: { id: "asc" },
  });
  const picture = () => Promise.all([
    db.processCharge.findMany({ where: tenant, orderBy: { id: "asc" } }),
    db.financialTitle.findMany({ where: tenant, orderBy: { id: "asc" } }),
    db.financialEntry.findMany({ where: tenant, orderBy: { id: "asc" } }),
    db.impoundManualSettlement.findMany({ where: tenant, orderBy: { id: "asc" } }),
    db.custodyEvent.findMany({ where: tenant, orderBy: { id: "asc" } }),
    db.impoundProcess.findMany({ where: tenant, orderBy: { id: "asc" } }),
  ]);
  const before = await picture();
  const auditsBefore = await projectionAudits();
  const current = await statement(primaryProjection.id);
  assert.equal(current.status, 200, JSON.stringify(current.body));
  assert.equal((current.body as { projectedLines: unknown }).projectedLines, null);
  for (const call of [preview, settle, () => statement(primaryProjection.id, future)]) {
    const blocked = await call();
    assert.equal(blocked.status, 422, JSON.stringify(blocked.body));
    assert.deepEqual(blocked.body, { error: {
      code: "CHARGE_FISCAL_NFSE_STUCK", reason: "fiscal_nfse_stuck",
      message: "Há NFS-e em processamento há pelo menos dois dias neste pátio.", count: 1,
    } });
    assert.deepEqual(await picture(), before);
  }
  assert.deepEqual(await projectionAudits(), auditsBefore);

  await db.fiscalDocument.update({ where: { id: alternateNote.id }, data: { issued_at: at47h59 } });
  const alternate = await statement(alternateProjection.id, future);
  assert.equal(alternate.status, 200, JSON.stringify(alternate.body));
  assert.equal((alternate.body as { projectedBalance: string }).projectedBalance, "260.00");
  const auditsAfterAlternate = await projectionAudits();
  assert.equal(auditsAfterAlternate.length, auditsBefore.length + 1);
  assert.ok(auditsAfterAlternate.some((audit) => audit.entity_id === alternateProjection.id));
  assert.deepEqual(await picture(), before);
  await db.fiscalDocument.update({ where: { id: alternateNote.id }, data: { issued_at: at48h } });

  for (const update of [
    { issued_at: at47h59 },
    { issued_at: at48h, status: "REJECTED", archived_at: now },
    { archived_at: null, status: "CONFIRMED", confirmed_at: now },
  ]) {
    await db.fiscalDocument.update({ where: { id: note.id }, data: update });
    const allowed = await preview();
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    const projected = await statement(primaryProjection.id, future);
    assert.equal(projected.status, 200, JSON.stringify(projected.body));
    assert.equal((projected.body as { projectedBalance: string }).projectedBalance, "260.00");
  }
  assert.deepEqual(await picture(), before);
  const paid = await settle();
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const paidRows = await picture();
  assert.equal(paidRows[1].length, 1);
  assert.equal(paidRows[2].length, 1);
  assert.equal(paidRows[3].length, 1);

  await db.fiscalDocument.update({ where: { id: note.id }, data: { status: "PROCESSING", confirmed_at: null } });
  assert.equal((await preview()).status, 422);
  const replay = await settle();
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { data: { ...(paid.body as { data: object }).data, replayed: true } });
  assert.deepEqual(await picture(), paidRows);
});
