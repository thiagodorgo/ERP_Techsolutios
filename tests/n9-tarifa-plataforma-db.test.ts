import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { once } from "node:events";
import express from "express";
import { env } from "../src/config/env.js";
import { createProviderReconciliationPlatformRouter } from "../src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.js";
import { prisma as db } from "../src/database/prisma.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { readStripe05bObligation } from "../src/modules/impound-payments/impound-payment-payout-basis.js";
import { projectConfirmedStripe05bFee, ProviderReconciliationService } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { PrismaProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.prisma.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import type { OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";
import { composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { PrismaPayoutObligationRepository } from "../src/modules/payouts/payout-obligation-prisma.repository.js";
import { persistPayoutObligationReceipt } from "../src/modules/payouts/payout-settlement.service.js";
import type { LegacyObligationConfirmationPort } from "../src/modules/payouts/payout-legacy-confirmation.port.js";
import type { PayoutObligationPaymentConfirmation } from "../src/modules/payouts/payout-obligation.types.js";
const paidAt = new Date("2027-02-13T15:00:00Z");
const receivedAt = new Date("2027-03-14T15:00:00Z");
const registeredAt = new Date("2027-04-15T15:00:00Z");
test.after(() => db.$disconnect());

async function fixture(captureAt = paidAt) {
  const mark = randomUUID();
  const [tenant] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${mark}, ${mark}) RETURNING id`;
  const tenantId = tenant.id;
  const fixtures = await withTenantRls(db, tenantId, async tx => {
    const [actor] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status) VALUES (${tenantId}::uuid, 'Operador', ${mark + "@example.invalid"}, 'active') RETURNING id
    `;
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenantId}::uuid, 'Pátio') RETURNING id
    `;
    const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenantId}::uuid, 'Filial', 'F1') RETURNING id
    `;
    const fixtureBranchId = await insertFilialSql(tx, tenantId);
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, name, address, financial_account_id, branch_id)
      VALUES (${tenantId}::uuid, 'Pátio', 'Rua', ${account.id}::uuid, ${fixtureBranchId}::uuid) RETURNING id
    `;
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
    `;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
    `;
    const [connection] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection.id}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
    `;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 103.50, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${registeredAt}, ARRAY[]::uuid[], ${actor.id}::uuid) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id)
      VALUES (${intent.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection.id}::uuid)
    `;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'ADDITIONAL', 1, 100, 100, 'BRL')
    `;
    await tx.$executeRaw`
      INSERT INTO billing_provider_configs (provider, kind) VALUES ('stripe', 'payment')
      ON CONFLICT (provider) DO NOTHING
    `;
    const [tariff] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count,
        fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', clock_timestamp()) RETURNING id
    `;
    const ledgerReference = "pcl_" + mark;
    await tx.$executeRaw`
      INSERT INTO impound_payment_ledgers (tenant_id, yard_id, intent_id, operation, provider, external_reference,
        service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
        tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at,
        request_fingerprint, created_by)
      VALUES (${tenantId}::uuid, ${yard.id}::uuid, ${intent.id}::uuid, 'charge:pix', 'stripe', ${ledgerReference},
        10000, 25000, 250, 100, 10350, ${tariff.id}::uuid, ${captureAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${captureAt}, repeat('a', 64), ${actor.id}::uuid)
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_ledger_parts (tenant_id, ledger_id, kind, amount_cents, recipient_ref)
      SELECT l.tenant_id, l.id, p.kind, p.amount, p.recipient
      FROM impound_payment_ledgers l
      CROSS JOIN (VALUES ('YARD',8000,'yard'), ('MANAGER',2000,'manager'), ('PLATFORM_MARGIN',250,'platform'))
        AS p(kind, amount, recipient)
      WHERE l.tenant_id = ${tenantId}::uuid AND l.intent_id = ${intent.id}::uuid
    `;
    return { account, process, connection, intent, ledgerReference, yard };
  });
  const { account, process, connection, intent, ledgerReference } = fixtures;
  const runner = new PrismaSettlementUnitRunner(db);
  const chargeId = "ch_" + mark;
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: "pi_" + mark, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 10350, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 10350, occurredAt: captureAt }],
  };
  const rows = () => withTenantRls(db, tenantId, async tx => ({
    entries: await tx.financialEntry.findMany({ where: { tenant_id: tenantId }, orderBy: { competencia: "asc" } }),
    titles: await tx.financialTitle.findMany({ where: { tenant_id: tenantId } }),
    acts: await tx.impoundManualSettlement.findMany({ where: { tenant_id: tenantId, process_id: process.id } }),
    receipts: await tx.impoundPaymentReceipt.findMany({ where: { tenant_id: tenantId, intent_id: intent.id } }),
    intent: await tx.impoundPaymentIntent.findFirst({ where: { tenant_id: tenantId, id: intent.id } }),
    ref: await tx.impoundPaymentRef.findFirst({ where: { tenant_id: tenantId, intent_id: intent.id } }),
    trails: await tx.auditLog.findMany({ where: { tenant_id: tenantId, entity_id: intent.id }, orderBy: { id: "asc" } }),
  }));
  return { tenantId, account, runner, input, rows, yard: fixtures.yard };
}

async function scenario(runnerOverride?: (runner: PrismaSettlementUnitRunner) => Pick<PrismaSettlementUnitRunner, "run">) {
  const w = await fixture();
  const repo = new RlsPrismaImpoundPaymentRepository(db);
  const service = new ProviderReconciliationService(new PrismaProviderReconciliationRepository(db));
  const port = composePatioSettlement({
    runner: runnerOverride?.(w.runner) ?? w.runner, persistStripeFee: true, payoutAllocation: "outside_provider", now: () => registeredAt,
    resolveReference: repo.resolveImpoundPaymentReference.bind(repo), findIntent: repo.findById.bind(repo),
  });
  const notice = (paidCents: number, fee?: number, previous?: number, chargeId = w.input.chargeId): TrustedImpoundPayment => ({
    tenantId: w.tenantId, intentId: w.input.intentId, provider: "stripe", receivedAt,
    externalEventId: "evt_" + randomUUID(), externalResourceId: w.input.providerIntentId,
    paidCents, providerPaidAt: previous ? receivedAt : paidAt, providerFeeCents: fee,
    stripeCharge: {
      intentId: w.input.providerIntentId, chargeId, method: "pix", ledgerReference: w.input.ledgerReference,
      adjustmentPending: false, previousCapturedCents: previous, feeMovementId: previous ? "txn_next" : "txn_first",
    },
  });
  const report = () => db.billingProviderReconciliation.findMany({
    where: { tenant_id: w.tenantId, intent_id: w.input.intentId },
  });
  const offer = (id: string, yardIds?: string[]) =>
    w.runner.run(w.tenantId, unit => readStripe05bObligation({ tenantId: w.tenantId, unit, yardIds }, id));
  return { ...w, port, service, notice, report, offer };
}

for (const fee of [undefined, 130, 70, 100, 0]) {
  test(`T-1/T-2 db · ato, recorte e tarifa ${fee ?? "ausente"}`, async () => {
    const w = await scenario();
    const notice = w.notice(10350, fee);
    assert.equal(await w.port.reconcileTrustedImpoundPayment(notice), "applied");
    const [act] = (await w.rows()).acts;
    const offer = await w.offer(act.id, [w.yard.id]);
    assert.ok(offer);
    assert.equal(offer.parts.filter(p => p.kind !== "PLATFORM_MARGIN").reduce((sum, p) => sum + p.amountCents, 0), 10000);
    assert.equal(offer.obligationKey, `stripe05b:v1:${w.tenantId}:${offer.ledgerId}:${act.id}`);
    assert.equal(await w.offer(act.id, [randomUUID()]), undefined);
    const other = await fixture();
    assert.equal(await other.runner.run(other.tenantId, unit => readStripe05bObligation({ unit, tenantId: other.tenantId }, act.id)), undefined);
    const [line] = await w.report();
    assert.equal(line.ledger_id, offer.ledgerId);
    assert.equal(line.yard_id, w.yard.id);
    assert.equal(line.actual_provider_fee_cents, fee ?? null);
    assert.equal(line.difference_cents, fee === undefined ? null : fee - 100);
    assert.equal((await w.service.get(line.id)).platformAdjustmentCents, fee === undefined ? null : 100 - fee);
    assert.equal((await w.service.get(line.id)).platformPositionCents, fee === undefined ? null : 350 - fee);
    await w.port.reprojectTrustedImpoundPayment!(notice);
    assert.deepEqual(await w.report(), [line]);
    assert.deepEqual(await w.offer(act.id), offer);
  });
}

for (const legacyFirst of [false, true]) {
  const firstChannel = legacyFirst ? "LEGACY" : "NEW";
  test(`A-10-db · baixa Stripe real e recibo M05, primeiro no M05: ${firstChannel}`, async () => {
    const w = await scenario();
    const notice = w.notice(10_350, 100);
    assert.equal(await w.port.reconcileTrustedImpoundPayment(notice), "applied");
    const [act] = (await w.rows()).acts;
    assert.ok(act);
    const offer = await w.offer(act.id, [w.yard.id]);
    assert.ok(offer);

    // O mapa do título e o extrato chegam pela fronteira do M03-11. A chave do ato Stripe
    // deve ser recusada pelo M05 mesmo quando a baixa que a originou é válida.
    const obligationKey = `${w.tenantId}:acervo-fixture:titulo-1`;
    const scope = { tenantId: offer.tenantId, yardId: offer.yardId, obligationKey };
    const expectedCents = offer.parts.filter(part => part.kind !== "PLATFORM_MARGIN")
      .reduce((sum, part) => sum + part.amountCents, 0);
    assert.equal(expectedCents, 10_000);
    const legacy = { ...scope, channel: "LEGACY", paymentRef: "old-fixture", expectedCents } as const;
    const modern = {
      ...scope, channel: "NEW", paymentRef: offer.providerChargeId, expectedCents,
      state: "PAID", currency: offer.currency, accumulatedCents: notice.paidCents!,
      confirmedAt: notice.providerPaidAt!.toISOString(), evidenceRef: offer.settlementId, recipientCredits: [],
    } as const;
    const legacyConfirmation: LegacyObligationConfirmationPort = {
      async findBySource(source) {
        assert.deepEqual(source, { ...scope, paymentRef: legacy.paymentRef });
        return { ...source, state: "PAID", currency: "BRL", accumulatedCents: expectedCents,
          confirmedAt: receivedAt.toISOString(), evidenceRef: "extrato-fixture", recipientCredits: [] };
      },
    };
    const confirm = (payment: PayoutObligationPaymentConfirmation) =>
      withTenantRls(db, w.tenantId, tx => persistPayoutObligationReceipt({ payment }, {
        receipts: new PrismaPayoutObligationRepository(tx, act.process_id), legacyConfirmation,
      }));
    const receipts = () => withTenantRls(db, w.tenantId, tx => tx.payoutObligationReceipt.findMany({
      where: { tenant_id: w.tenantId, process_id: act.process_id }, include: { refund_case: true }, orderBy: { kind: "asc" },
    }));

    assert.deepEqual(await confirm({ ...modern, obligationKey: offer.obligationKey }), {
      status: "REVIEW", reason: "INVALID_OBLIGATION_KEY",
    });
    assert.deepEqual(await receipts(), []);

    const [first, second] = legacyFirst ? [legacy, modern] : [modern, legacy];
    const primary = await confirm(first);
    const duplicate = await confirm(second);
    assert.equal(primary.status, "NEW_RECEIPT");
    assert.equal(duplicate.status, "NEW_RECEIPT");
    assert.equal(primary.receipt.kind, "PRIMARY");
    assert.equal(primary.payout, legacyFirst ? "LEGACY_RECONCILIATION" : "HELD");
    assert.equal(duplicate.receipt.kind, "DUPLICATE_HELD");
    assert.equal(duplicate.payout, "NO_NEW_PAYOUT");

    const rows = await receipts();
    assert.deepEqual(rows.map(row => [row.channel, row.payment_ref, row.kind, row.payout, row.obligation_key, row.refund_case?.status]), [
      [second.channel, second.paymentRef, "DUPLICATE_HELD", "NO_NEW_PAYOUT", obligationKey, "OPEN"],
      [first.channel, first.paymentRef, "PRIMARY", primary.payout, obligationKey, undefined],
    ]);
    assert.equal(await w.port.reconcileTrustedImpoundPayment(notice), "applied");
    assert.deepEqual((await w.rows()).acts.map(row => row.id), [act.id]);
    assert.deepEqual(await confirm(first), { status: "REPLAY", receipt: primary.receipt });
    assert.deepEqual(await confirm(second), { status: "REPLAY", receipt: duplicate.receipt });
    assert.deepEqual(await receipts(), rows);
  });
}

test("T-3 db · retenção com tarifa, capturas, excesso, duplicado, replay e CLOSED", async () => {
  const w = await scenario();
  const first = w.notice(5500, 30);
  assert.equal(await w.port.reconcileTrustedImpoundPayment(first), "pending_reconciliation");
  assert.deepEqual(await w.report(), []);
  assert.equal((await w.rows()).acts.length, 0);
  const second = w.notice(10400, 70, 5500);
  assert.equal(await w.port.reconcileTrustedImpoundPayment(second), "applied");
  const [act] = (await w.rows()).acts;
  const offer = await w.offer(act.id);
  assert.ok(offer);
  assert.equal(offer.allocatedFactKeys.length, 2);
  const [line] = await w.report();
  assert.equal(line.actual_provider_fee_cents, null);
  assert.equal((await w.service.get(line.id)).feeBasis?.facts[1].fee?.cents, 70);
  const closed = await w.service.decide(line.id, randomUUID(), "Conferido no extrato");
  await w.port.reprojectTrustedImpoundPayment!(first);
  await w.port.reprojectTrustedImpoundPayment!(second);
  const matched = await w.service.get(line.id);
  assert.equal(matched.actualProviderFeeCents, 100);
  assert.equal(matched.reason, "provider_fee_matched");
  assert.equal(matched.differenceCents, 0);
  assert.equal(matched.status, "CLOSED");
  assert.equal(matched.decisionNote, closed.decisionNote);
  assert.deepEqual(matched.closedAt, closed.closedAt);
  assert.equal(await w.port.reconcileTrustedImpoundPayment(w.notice(10350, 130, undefined, "ch_" + randomUUID())), "applied");
  assert.equal((await w.rows()).receipts.filter(r => r.is_duplicate).length, 1);
  assert.deepEqual(await w.offer(act.id), offer);
  await w.port.reprojectTrustedImpoundPayment!({ ...first, providerFeeCents: 40 });
  const conflict = await w.service.get(line.id);
  assert.equal(conflict.actualProviderFeeCents, 100);
  assert.equal(conflict.feeBasis?.conflicts.length, 1);
  assert.equal((await w.report()).length, 1);
});

test("T-3 db · falha após commit, reconsulta e reparação sem nova baixa", async () => {
  let fail = true;
  const w = await scenario(runner => ({
    run: (tenant, work) => runner.run(tenant, unit => work({
      ...unit, onlinePayments: new Proxy(unit.onlinePayments, {
        get(target, key, receiver) {
          if (key === "projectStripeFee" && fail) return async () => { throw new Error("projeção indisponível"); };
          return Reflect.get(target, key, receiver);
        },
      }),
    })),
  }));
  const notice = w.notice(10350, 0);
  await assert.rejects(w.port.reconcileTrustedImpoundPayment(notice), /projeção indisponível/);
  const before = await w.rows();
  assert.equal(before.acts.length, 1);
  assert.deepEqual(await w.report(), []);
  const offer = await w.offer(before.acts[0].id);
  assert.ok(offer);
  fail = false;
  await w.port.reprojectTrustedImpoundPayment!(notice);
  await w.runner.run(w.tenantId, unit => projectConfirmedStripe05bFee({ tenantId: w.tenantId, unit, notice }, offer.settlementId));
  assert.deepEqual(await w.offer(offer.settlementId), offer);
  assert.deepEqual(await w.rows(), before);
  const [line] = await w.report();
  assert.equal(line.actual_provider_fee_cents, 0);
  assert.equal((await w.report()).length, 1);
});

test("T-1/T-3 db · desconstituição, reparação histórica e novo ato pelo mesmo principal", async () => {
  const w = await scenario();
  const notice = w.notice(10350, 130);
  assert.equal(await w.port.reconcileTrustedImpoundPayment(notice), "applied");
  const [act] = (await w.rows()).acts;
  const old = await w.offer(act.id);
  assert.ok(old);
  const dispute = "dp_" + randomUUID();
  const nextId = randomUUID();
  // A fixture representa o vínculo já gravado pelo produtor do estorno.
  await withTenantRls(db, w.tenantId, async tx => {
    await tx.impoundPaymentReceipt.update({
      where: { tenant_id_id: { tenant_id: w.tenantId, id: act.receipt_id! } }, data: { dispute_id: dispute, disputed_at: receivedAt, dispute_result: "won" },
    });
    await tx.impoundOnlineSettlementUnlink.create({ data: {
      tenant_id: w.tenantId, settlement_id: act.id, receipt_id: act.receipt_id!, dispute_id: dispute,
      occurred_at: receivedAt, posting_date: receivedAt, reason: "dispute",
    } });
  });
  assert.equal(await w.offer(act.id), undefined);
  await w.runner.run(w.tenantId, unit => projectConfirmedStripe05bFee({ tenantId: w.tenantId, unit, notice }, act.id));
  assert.equal((await w.report())[0].actual_provider_fee_cents, 130);
  await w.runner.run(w.tenantId, async unit => {
    const stored = await unit.settlements.findById(w.tenantId, act.id);
    assert.ok(stored?.paymentIntentId && stored.receiptId && stored.postingDate);
    assert.equal(stored.onlineUnlinked, true);
    await unit.settlements.insert({
      ...stored, origin: "online", id: nextId, actNumber: 2, paymentIntentId: stored.paymentIntentId,
      receiptId: stored.receiptId, postingDate: stored.postingDate,
      createdBy: stored.actorUserId, clientActionId: `online:${stored.receiptId}:2`,
      receipt: { ...stored.receipt, settlementId: nextId },
    });
    await unit.onlinePayments.incrementAct(stored.receiptId, 2);
  });
  const next = await w.offer(nextId);
  assert.ok(next);
  assert.notEqual(next.obligationKey, old.obligationKey);
  assert.deepEqual(next.parts, old.parts);
  assert.equal(await w.offer(act.id), undefined);
  await w.runner.run(w.tenantId, unit => projectConfirmedStripe05bFee({ tenantId: w.tenantId, unit, notice }, nextId));
  const rows = await w.report();
  assert.equal(rows.length, 1);
  assert.equal((await w.service.get(rows[0].id)).feeBasis?.settlementId, act.id);
  assert.equal(rows[0].actual_provider_fee_cents, 130);
});

test("T-2 db · porta global lê o recorte persistido e exige a chave da decisão", async t => {
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  t.after(() => { env.CORE_SAAS_PERSISTENCE = previousPersistence; });
  const w = await scenario();
  await w.port.reconcileTrustedImpoundPayment(w.notice(10350, 70));
  const [row] = await w.report();
  const app = express();
  app.use(express.json());
  app.use("/api/v1/platform/billing", createProviderReconciliationPlatformRouter());
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const root = `http://127.0.0.1:${address.port}/api/v1/platform/billing/reconciliations`;
  const call = async (path: string, permission: string, status: number, method = "GET") => {
    const response = await fetch(root + path, {
      method, headers: { "x-role": "platform_admin", "x-permissions": permission, "x-user-id": randomUUID(),
        "x-tenant-id": randomUUID(), "content-type": "application/json" },
      body: method === "POST" ? JSON.stringify({ note: "Extrato conferido" }) : undefined,
    });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body.data;
  };
  const read = "platform:billing:read";
  const settle = "platform:billing:settle";
  for (const path of ["", "/" + row.id]) {
    await call(path, settle, 403);
    const data = await call(path, read, 200);
    const line = Array.isArray(data) ? data.find(item => item.id === row.id) : data;
    assert.ok(line, "a porta da plataforma encontra a conciliação gravada no Postgres");
    assert.equal(line.tenantId, w.tenantId);
    assert.equal(line.yardId, w.yard.id);
    assert.equal(line.intentId, w.input.intentId);
    assert.equal(line.differenceCents, -30);
    assert.equal(line.platformAdjustmentCents, 30);
  }
  await call("/" + row.id + "/decision", read, 403, "POST");
  const decision = await call("/" + row.id + "/decision", settle, 200, "POST");
  assert.equal(decision.status, "CLOSED");
});

test("T-2 db · papel da aplicação lê o livro e suas parcelas no contexto da baixa", async () => {
  const w = await scenario();
  await w.port.reconcileTrustedImpoundPayment(w.notice(10350, 100));
  const [line] = await w.report();
  // Papel de leitura limitado à transação de teste, com o contexto normal do produtor.
  const reader = "tarifa_" + randomUUID().replaceAll("-", "");
  await withRoleCatalogLock(db, async tx => {
    await setTenantRlsContext(tx, w.tenantId);
    await tx.$executeRawUnsafe(`CREATE ROLE "${reader}" NOSUPERUSER NOBYPASSRLS`);
    await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${reader}"`);
    await tx.$executeRawUnsafe(`GRANT SELECT ON impound_payment_ledgers, impound_payment_ledger_parts TO "${reader}"`);
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${reader}"`);
    const ledger = await tx.impoundPaymentLedger.findFirst({
      where: { tenant_id: w.tenantId, id: line.ledger_id, yard_id: w.yard.id, intent_id: w.input.intentId },
      include: { parts: { where: { tenant_id: w.tenantId } } },
    });
    assert.equal(ledger?.parts.length, 3);
    assert.equal(ledger?.parts.reduce((sum, part) => sum + part.amount_cents, 0), 10250);
    await tx.$executeRaw`RESET ROLE`;
    await tx.$executeRawUnsafe(`DROP OWNED BY "${reader}"`);
    await tx.$executeRawUnsafe(`DROP ROLE "${reader}"`);
  });
});
