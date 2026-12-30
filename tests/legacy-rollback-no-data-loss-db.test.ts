import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readAfterOpenFacts } from "../src/modules/legacy-import/rollback-fact-sources.js";
import { planAfterOpenCapture } from "../src/modules/legacy-import/rollback.service.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const T0 = "2027-01-01T00:00:00.000Z";
const PRE_T0 = "2026-12-31T23:59:59.999Z";

/** Cria a cadeia mínima (pátio → processo → custódia/pagamento/fiscal/outbox) e
 * devolve a contagem de fatos na borda >= T0, para conferência de isolamento. */
async function seedTenantFacts(db: PrismaClient, tenantId: string, tag: string, createdAt: "t0" | "pre"): Promise<string[]> {
  const userId = randomUUID();
  const tenant = { tenant_id: tenantId };
  await db.user.create({ data: { id: userId, tenant_id: tenantId, name: `Pessoa ${tag}`, email: `${tag}-${userId}@example.invalid` } });
  const at = createdAt === "t0" ? new Date(T0) : new Date(PRE_T0);
  const refs: string[] = [];
  await withTenantRls(db, tenantId, async (tx) => {
    const branchId = await insertFilialSql(tx, tenantId);
    const yard = await tx.yard.create({ data: { ...tenant, branch_id: branchId, name: `Pátio ${tag}`, address: "Rua sintética" } });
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
    const custody = await tx.custodyEvent.create({ data: {
      ...tenant, process_id: process.id, seq: 1, type: "LEGACY_ENTRY", payload: { tag }, occurred_at: at,
      prev_hash: "b".repeat(64), hash: "a".repeat(64),
    } });
    if (createdAt === "t0") refs.push(custody.id);
    const connection = await tx.providerConnection.create({ data: {
      tenant_id: tenantId, provider: "stripe", kind: "payment", environment: "sandbox", label: `Conexão ${tag}`,
      status: "active", created_by: userId,
    } });
    const intent = await tx.impoundPaymentIntent.create({ data: {
      ...tenant, process_id: process.id, provider: "stripe", payment_connection_id: connection.id,
      amount: 100, methods: ["pix"], payer_name: "Pagador sintético", payer_document: "00000000000",
      expires_at: new Date(Date.now() + 3_600_000), settled_charge_ids: [],
    } });
    const receipt = await tx.impoundPaymentReceipt.create({ data: {
      tenant_id: tenantId, intent_id: intent.id, provider: "stripe", external_charge_id: `ch_${tag}`,
      provider_payment_intent_id: `pi_${tag}`, gross_cents: 10_000n, service_cents: 0n, provider_paid_at: at,
    } });
    if (createdAt === "t0") refs.push(receipt.id);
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
    const fiscal = await tx.fiscalDocument.create({ data: {
      ...tenant, process_id: process.id, yard_id: yard.id, charge_id: charge.id, status: "CONFIRMED",
      confirmed_at: at, total_amount: 200, recipient_role: "OWNER", recipient_snapshot: {},
      service_snapshot: {}, classification_id: classification.id, tax_rule_id: taxRule.id, issuer_setting_id: issuer.id,
      actor_id: userId, client_action_id: randomUUID(), payload_digest: "synthetic", dispatch_state: "DONE",
      created_by: userId, updated_by: userId,
    } });
    if (createdAt === "t0") refs.push(fiscal.id);
  });
  return refs;
}

/** T-21/T-22/T-23 · o drill pós-abertura preserva todos os fatos, a reativação
 * reproduz hashes/contagens/chaves idênticas e outra organização nunca muda. */
test("T-21/T-22/T-23 · drill preserva fatos, reativa com hashes idênticos e isola organizações", { timeout: 900_000 }, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(async () => { await db.$disconnect(); });
  const orgA = randomUUID();
  const orgB = randomUUID();
  await db.tenant.createMany({ data: [
    { id: orgA, name: "Organização A sintética", slug: orgA },
    { id: orgB, name: "Organização B sintética", slug: orgB },
  ] });

  const factsA = await seedTenantFacts(db, orgA, "A", "t0");
  const factsB = await seedTenantFacts(db, orgB, "B", "t0");

  const snapshotB = () => withTenantRls(db, orgB, async (tx) => ({
    custody: await tx.custodyEvent.count({ where: { tenant_id: orgB } }),
    payments: await tx.impoundPaymentReceipt.count({ where: { tenant_id: orgB } }),
    fiscal: await tx.fiscalDocument.count({ where: { tenant_id: orgB } }),
    facts: await readAfterOpenFacts(tx, orgB, T0),
  }));

  const beforeB = await snapshotB();
  assert.equal(beforeB.facts.length, 3, "organização B semeada com três fatos pós-T0");

  // Primeira passada (captura) e reativação (releitura) da organização A.
  const scopeA = { tenantId: orgA, importBatchId: randomUUID(), rollbackId: randomUUID() };
  const drill = () => withTenantRls(db, orgA, async (tx) => planAfterOpenCapture(scopeA, T0, await readAfterOpenFacts(tx, orgA, T0)));
  const first = await drill();
  const reactivated = await drill();

  // T-21: todo fato semeado (custódia, pagamento, fiscal) está coberto e preservado.
  assert.equal(first.factRefs.length, 3);
  // T-22: reativação reproduz contagens, chaves e o mesmo digest (hashes idênticos).
  assert.equal(reactivated.factRefs.length, first.factRefs.length);
  assert.deepEqual(reactivated.factRefs, first.factRefs, "mesmas chaves, mesma ordem");
  assert.equal(reactivated.captureDigest, first.captureDigest, "mesmo hash após a reativação");

  // T-23: a organização B permanece byte a byte igual após o drill da A.
  const afterB = await snapshotB();
  assert.deepEqual(afterB, beforeB, "nenhum fato da organização B mudou");
  const sourceRefsB = new Set(beforeB.facts.map(({ sourceRef }) => sourceRef));
  for (const factRef of first.factRefs) assert.ok(!sourceRefsB.has(factRef), "chave da A não colide com a B");
  assert.ok(factsA.length === 3 && factsB.length === 3, "as duas organizações possuem a própria cadeia");
});