import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readAfterOpenFacts } from "../src/modules/legacy-import/rollback-fact-sources.js";
import { planAfterOpenCapture } from "../src/modules/legacy-import/rollback.service.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const T0 = "2027-01-01T00:00:00.000Z";
const PRE_T0 = "2026-12-31T23:59:59.999Z";

/**
 * T-15/T-16/T-17 · o coletor lê inclusivamente `occurred_at >= T0`, cobre
 * custódia/entrada, pagamento, fiscal e outbox confirmada, classifica efeito
 * confirmado como no-replay e não duplica a captura. Roda no job `backend-postgres`.
 */
test("T-15/T-16/T-17 · coletor captura inclusivamente em T0, classifica efeito confirmado sem replay e deduplica", { timeout: 900_000 }, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(async () => { await db.$disconnect(); });
  const tenantId = randomUUID();
  const userId = randomUUID();
  await db.tenant.create({ data: { id: tenantId, name: "Coletor de eventos", slug: tenantId } });
  const tenant = { tenant_id: tenantId };

  await db.user.create({ data: { id: userId, tenant_id: tenantId, name: "Pessoa sintética", email: `coletor-${userId}@example.invalid` } });
  await withTenantRls(db, tenantId, async (tx) => {
    const branchId = await insertFilialSql(tx, tenantId);
    const yard = await tx.yard.create({ data: { ...tenant, branch_id: branchId, name: "Pátio sintético", address: "Rua sintética" } });
    const catalog = await tx.serviceCatalog.create({ data: { ...tenant, name: "Diária sintética" } });
    const profile = await tx.jurisdictionProfile.create({ data: {
      ...tenant, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10,
      auction_eligible_day: 60, auction_edict_business_days: 15, daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS",
      release_requirements: [], daily_service_catalog_id: catalog.id,
    } });
    const process = await tx.impoundProcess.create({ data: {
      ...tenant, profile_id: profile.id, yard_id: yard.id, origin_authority: "Autoridade sintética",
      vehicle_unidentified: true, unidentified_reason: "Em identificação", status: "ACTIVE_CUSTODY",
      entered_at: new Date(T0), regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
      regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });

    // Custódia/entrada: uma NA borda T0 (inclusiva) e uma ANTES de T0 (fora da captura).
    await tx.custodyEvent.createMany({ data: [
      { ...tenant, process_id: process.id, seq: 1, type: "LEGACY_ENTRY", payload: { episode: "post-t0" }, occurred_at: new Date(T0), prev_hash: "b".repeat(64), hash: "a".repeat(64) },
      { ...tenant, process_id: process.id, seq: 2, type: "LEGACY_ENTRY", payload: { episode: "pre-t0" }, occurred_at: new Date(PRE_T0), prev_hash: "d".repeat(64), hash: "c".repeat(64) },
    ] });

    // Pagamento confirmado (gross 10000 centavos) na borda T0.
    const connection = await tx.providerConnection.create({ data: {
      tenant_id: tenantId, provider: "stripe", kind: "payment", environment: "sandbox", label: "Conexão sintética",
      status: "active", created_by: userId,
    } });
    const intent = await tx.impoundPaymentIntent.create({ data: {
      ...tenant, process_id: process.id, provider: "stripe", payment_connection_id: connection.id,
      amount: 100, methods: ["pix"], payer_name: "Pagador sintético", payer_document: "00000000000",
      expires_at: new Date(Date.now() + 3_600_000), settled_charge_ids: [],
    } });
    await tx.impoundPaymentReceipt.create({ data: {
      tenant_id: tenantId, intent_id: intent.id, provider: "stripe", external_charge_id: "ch_synthetic",
      provider_payment_intent_id: "pi_synthetic", gross_cents: 10_000n,
      service_cents: 10_000n, applied_service_cents: 10_000n, provider_paid_at: new Date(T0),
    } });

    // Fiscal confirmado (total 200.00 → 20000 centavos) na borda T0.
    const classification = await tx.fiscalServiceClassification.create({ data: {
      ...tenant, service_code: "06.04", description: "Remoção sintética", created_by: userId, updated_by: userId,
    } });
    const taxRule = await tx.fiscalTaxRule.create({ data: {
      ...tenant, yard_id: yard.id, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS",
      rate_percent: 5, regime: "1", created_by: userId,
    } });
    const issuer = await tx.tenantFiscalSetting.create({ data: {
      ...tenant, scope_type: "TENANT", issuer_document: "12345678000190", issuer_municipality_code: "3550308",
      dps_series: "00001", credential_secret_ref: "secret://fiscal/sintetico", created_by: userId,
    } });
    const charge = await tx.processCharge.create({ data: {
      ...tenant, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: 200, total_amount: 200, currency: "BRL",
    } });
    await tx.fiscalDocument.create({ data: {
      ...tenant, process_id: process.id, yard_id: yard.id, charge_id: charge.id, status: "CONFIRMED",
      confirmed_at: new Date(T0), total_amount: 200, recipient_role: "OWNER", recipient_snapshot: {},
      service_snapshot: {}, classification_id: classification.id, tax_rule_id: taxRule.id, issuer_setting_id: issuer.id,
      actor_id: userId, client_action_id: randomUUID(), payload_digest: "synthetic", dispatch_state: "DONE",
      created_by: userId, updated_by: userId,
    } });

    // Outbox confirmada (dispatch) na borda T0.
    await tx.impoundOutboxEvent.create({ data: {
      ...tenant, process_id: process.id, event_type: "SIVEC_ENTRY", payload: {}, status: "SENT",
      confirmed_at: new Date(T0), occurred_at: new Date(T0),
    } });
  });

  // T-15: captura inclusiva em T0 e cobertura das quatro fontes.
  const facts = await withTenantRls(db, tenantId, (tx) => readAfterOpenFacts(tx, tenantId, T0));
  const kinds = new Set(facts.map(({ kind }) => kind));
  assert.deepEqual(kinds, new Set(["custody", "payment", "fiscal", "dispatch"]), "as quatro fontes são cobertas");
  assert.equal(facts.filter(({ kind }) => kind === "custody").length, 1, "o evento de custódia anterior a T0 fica fora");
  for (const fact of facts) {
    if (fact.kind === "custody") {
      assert.equal(fact.confirmed, false);
      assert.equal(fact.decision, "REENTER_OLD");
    } else {
      assert.equal(fact.confirmed, true, `fonte ${fact.kind} é efeito confirmado`);
      assert.equal(fact.decision, "KEEP_ERP_CONFIRMED", `fonte ${fact.kind} não pode ser reemitida`);
    }
  }

  // T-16/T-17: o classificador sela o efeito confirmado e a deduplicação é idempotente.
  const scope = { tenantId, importBatchId: randomUUID(), rollbackId: randomUUID() };
  const capture = planAfterOpenCapture(scope, T0, facts);
  assert.equal(capture.factRefs.length, 4);
  assert.equal(capture.totalCents, 30_000, "10000 (pagamento) + 20000 (fiscal)");
  assert.equal(capture.financeRequired, true);
  assert.throws(
    () => planAfterOpenCapture(scope, T0, [{ kind: "payment", sourceRef: "confirmed_x", occurredAt: T0, cents: 1, confirmed: true, decision: "REENTER_OLD" }]),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "legacy_rollback_confirmed_effect_replay",
    "efeito confirmado reclassificado como replay é recusado",
  );
  const repeated = planAfterOpenCapture(scope, T0, [...facts, ...facts]);
  assert.equal(repeated.captureDigest, capture.captureDigest, "releitura não duplica a captura");
  assert.deepEqual(repeated.factRefs, capture.factRefs);
  assert.throws(
    () => planAfterOpenCapture(scope, T0, [
      ...facts,
      { kind: "payment", sourceRef: facts.find(({ kind }) => kind === "payment")!.sourceRef, occurredAt: T0, cents: 9_999, confirmed: true, decision: "KEEP_ERP_CONFIRMED" },
    ]),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "legacy_rollback_capture_invalid",
    "mesma referência com valor divergente é recusada",
  );
});