import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { applyHeldPayment, applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { RECOVERY_LEASE_MS, RECOVERY_SCAN_COMPLETE } from "../src/modules/impound-payments/impound-payment.recovery.js";
import { runPatioRecoveryTick } from "../src/modules/impound-payments/impound-payment.recovery-tick.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import { PATIO_CHARGE_KIND, type PatioChargeOutboxRow } from "../src/modules/impound-payments/patio-charge.repository.js";
import { composePatioRecovery } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import type { PatioProviderEvent } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { projectConfirmedStripe05bFee } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória.");
const db = createPrismaClient(databaseUrl);
test.after(() => db.$disconnect());
const paidAt = new Date("2027-02-01T01:40:00Z");
const registeredAt = new Date("2027-02-02T12:00:00Z");
const expiresAt = new Date("2027-02-02T13:00:00Z");
const before = new Date("2027-02-02T11:30:00Z");
const createdAt = new Date("2027-01-30T12:00:00Z");

async function seedYardOperator(tx: Prisma.TransactionClient, tenantId: string, yardId: string) {
  const actor = await tx.user.create({
    data: { tenant_id: tenantId, name: "Operador", email: `${randomUUID()}@example.invalid`, status: "active" },
    select: { id: true },
  });
  await tx.userAccessScope.create({
    data: {
      tenant_id: tenantId, user_id: actor.id, scope_type: "YARD", yard_id: yardId,
      created_by: actor.id, updated_by: actor.id,
    },
  });
  return actor;
}

async function fixture() {
  const mark = randomUUID();
  const tenant = (await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${mark}, ${mark}) RETURNING id`)[0];
  const tenantId = tenant.id;
  const fixtures = await withTenantRls(db, tenantId, async tx => {
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenantId}::uuid, ${mark}) RETURNING id
    `;
    const fixtureBranchId = await insertFilialSql(tx, tenantId);
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, name, address, financial_account_id, branch_id)
      VALUES (${tenantId}::uuid, ${mark}, 'Rua', ${account.id}::uuid, ${fixtureBranchId}::uuid) RETURNING id
    `;
    const actor = await seedYardOperator(tx, tenantId, yard.id);
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenantId}::uuid, ${mark}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
    `;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
    `;
    const connection = (await tx.paymentConnection.findFirst({ where: { tenant_id: tenantId, provider: "stripe" } })) ?? (await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
    `)[0];
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection.id}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
      ON CONFLICT (id) DO NOTHING
    `;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 11, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${expiresAt}, ARRAY[]::uuid[], ${actor.id}::uuid) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id, next_check_at, created_at)
      VALUES (${intent.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection.id}::uuid, ${before}, ${createdAt})
    `;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'ADDITIONAL', 1, 10, 10, 'BRL')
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
        1000, 0, 0, 100, 1100, ${tariff.id}::uuid, ${paidAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${paidAt}, repeat('a', 64), ${actor.id}::uuid)
    `;
    const ledger = await tx.impoundPaymentLedger.findFirstOrThrow({ where: { tenant_id: tenantId, intent_id: intent.id } });
    await tx.impoundPaymentLedgerPart.createMany({ data: [
      { tenant_id: tenantId, ledger_id: ledger.id, kind: "YARD", amount_cents: 800, recipient_ref: "yard" },
      { tenant_id: tenantId, ledger_id: ledger.id, kind: "MANAGER", amount_cents: 200, recipient_ref: "manager" },
    ] });
    const queued = await tx.patioChargeOutbox.create({
      data: {
        tenant_id: tenantId, ledger_id: ledger.id, kind: PATIO_CHARGE_KIND, reference: "patio:" + intent.id,
        status: "LEASED", attempts: 1, next_attempt_at: before, lease_until: expiresAt,
      },
    });
    return { actor, account, yard, process, connection, intent, ledger, ledgerReference, queued };
  });
  const { intent, connection, ledger, ledgerReference, queued } = fixtures;
  const resourceId = "pi_" + mark.replaceAll("-", "");
  const chargeId = "ch_" + mark.replaceAll("-", "");
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: resourceId, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 1100, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };
  const outbox: PatioChargeOutboxRow = {
    id: queued.id, tenantId, ledgerId: ledger.id, kind: PATIO_CHARGE_KIND, reference: queued.reference,
    status: "LEASED", attempts: 1, nextAttemptAt: before, leaseUntil: expiresAt, lastErrorCode: null,
  };
  return { tenantId, ...fixtures, input, resourceId, outbox };
}
for (const incomplete of [false, true]) {
  const scenario = incomplete ? "linha incompleta" : "linha ausente";
  test("T-4-db · B repara tarifa do ato E8 com " + scenario, { timeout: 900_000 }, async t => {
    const f = await fixture();
    const { tenantId, input, ledger, resourceId } = f;
    const runner = new PrismaSettlementUnitRunner(db);
    assert.ok(await new PrismaPatioChargeRepository(db).markDone(f.outbox, { attempt: 1 }, { providerChargeId: resourceId }));
    await withTenantRls(db, tenantId, tx => tx.impoundPaymentIntent.updateMany({
      where: { tenant_id: tenantId, id: f.intent.id },
      data: { status: "cancelled", cancel_reason: "cancel" },
    }));
    assert.equal((await applyOnlinePayment(runner, input)).outcome, "applied");

    const intent = await new RlsPrismaImpoundPaymentRepository(db).findById(tenantId, f.intent.id);
    assert.ok(intent);
    const operator = await withTenantRls(db, tenantId, tx => seedYardOperator(tx, tenantId, f.yard.id));
    const clientActionId = randomUUID();
    const act = await applyHeldPayment(runner, {
      actor: { tenantId, userId: operator.id, roles: ["tenant_admin"], permissions: [] },
      intent, clientActionId, confirmedAt: registeredAt,
    });

    const where = { tenant_id: tenantId };
    const refWhere = { ...where, intent_id: intent.id };
    const financialState = () => withTenantRls(db, tenantId, async tx => ({
      account: await tx.financialAccount.findFirstOrThrow({ where: { ...where, id: f.account.id } }),
      entries: await tx.financialEntry.findMany({ where, orderBy: { id: "asc" } }),
      titles: await tx.financialTitle.findMany({ where, orderBy: { id: "asc" } }),
      acts: await tx.impoundManualSettlement.findMany({ where, orderBy: { id: "asc" } }),
      allocations: await tx.impoundOnlineSettlementAllocation.findMany({ where, orderBy: { money_event_id: "asc" } }),
      charges: await tx.processCharge.findMany({ where, orderBy: { id: "asc" } }),
      payouts: await tx.payoutCharge.findMany({ where, orderBy: { id: "asc" } }),
      payoutAllocations: await tx.payoutAllocation.findMany({ where, orderBy: { id: "asc" } }),
      dispatch: await tx.patioChargeOutbox.findMany({ where, orderBy: { id: "asc" } }),
      billingOutbox: await tx.billingOutbox.findMany({ where, orderBy: { id: "asc" } }),
      intent: await tx.impoundPaymentIntent.findFirstOrThrow({ where: { ...where, id: intent.id } }),
      receipts: await tx.impoundPaymentReceipt.findMany({ where: refWhere, orderBy: { id: "asc" } }),
      money: await tx.impoundPaymentMoneyEvent.findMany({ where, orderBy: { id: "asc" } }),
    }));
    const readFee = () => withTenantRls(db, tenantId, tx => tx.billingProviderReconciliation.findMany({
      where: { ...refWhere, ledger_id: ledger.id },
    }));
    const readQueue = () => withTenantRls(db, tenantId, tx => tx.impoundPaymentRef.findFirstOrThrow({ where: refWhere }));
    const stateBefore = await financialState();
    assert.ok(stateBefore.entries.length > 0);
    assert.equal(stateBefore.entries.reduce((cents, entry) => cents + Math.round(Number(entry.amount) * 100), 0), 1000);
    assert.equal(stateBefore.titles.length, 1);
    assert.equal(stateBefore.acts.length, 1);
    assert.equal(stateBefore.acts[0]?.id, act.settlementId);
    assert.equal(stateBefore.acts[0]?.client_action_id, "held:" + createHash("sha256").update(clientActionId).digest("hex"));
    assert.equal(stateBefore.acts[0]?.actor_user_id, operator.id);
    assert.notEqual(operator.id, f.actor.id);
    assert.equal(stateBefore.intent.status, "settled");

    if (incomplete) {
      await runner.run(tenantId, unit => projectConfirmedStripe05bFee({
        tenantId, unit, ledgerId: ledger.id, yardIds: [f.yard.id], now: registeredAt,
      }, act.settlementId));
    }
    const feeBefore = await readFee();
    assert.equal(feeBefore.length, incomplete ? 1 : 0);
    if (incomplete) assert.equal(feeBefore[0]?.actual_provider_fee_cents, null);

    const original: PatioProviderEvent = {
      eventId: "evt_original", kind: "charge.captured", occurredAt: paidAt.toISOString(),
      chargeId: resourceId, externalReference: input.reference,
      providerIntentId: resourceId, providerChargeId: input.chargeId,
    };
    const latest = { ...original, eventId: "evt_latest", providerChargeId: "ch_latest" };
    const reads: string[] = [];
    let now = registeredAt;
    let feeKnown = !incomplete;
    const deps = composePatioRecovery({
      db, now: () => now,
      events: { insertIfAbsent: async () => { throw new Error("B voltou ao ingresso do pagamento"); } },
      resolveReference: async () => { throw new Error("B resolveu a baixa novamente"); },
      port: {
        async listPatioEvents() { return { events: [latest, original] }; },
        async readPatioEvent(target, id) {
          assert.equal(target.providerIntentId, resourceId);
          reads.push(id);
          const event = id === original.eventId ? original : latest;
          return target.providerChargeId === event.providerChargeId ? event : null;
        },
        async getCharge(resource, context) {
          assert.equal(resource, resourceId);
          const event = context?.externalEventId === original.eventId ? original : latest;
          return {
            status: "paid", paidAt: event.occurredAt, paidCents: input.grossCents,
            providerFeeCents: event === latest ? 70 : feeKnown ? 0 : undefined,
            raw: {
              id: resourceId, externalReference: input.reference, ledgerReference: input.ledgerReference,
              providerIntentId: event.providerIntentId, providerChargeId: event.providerChargeId,
              feeMovementId: event === latest ? "txn_latest" : feeKnown ? "txn_original" : undefined,
              adjustmentPending: false,
            },
          };
        },
      },
    });
    assert.ok(deps);
    const { repo } = deps;
    const first = await repo.claimNext(tenantId);
    assert.equal(first?.kind, "A");
    assert.ok(await repo.finish(first, { kind: "handoff", completed: { from: createdAt, through: now } }));
    const queueBefore = await readQueue();
    assert.equal(queueBefore.recovery_cursor, RECOVERY_SCAN_COMPLETE);
    assert.equal(queueBefore.recovery_scan_target, resourceId);
    assert.equal(queueBefore.recovery_closed_at, null);

    const tick = () => runPatioRecoveryTick({
      ...deps, now: () => now, reconcile: async () => { throw new Error("B reaplicou um webhook"); },
    }, [tenantId]);
    if (incomplete) {
      assert.deepEqual((await tick()).failures, []);
      const pending = await readQueue();
      assert.equal(pending.recovery_closed_at, null);
      assert.equal(pending.recovery_attempts, queueBefore.recovery_attempts + 1);
      assert.ok(pending.next_check_at && pending.next_check_at > now);
      assert.equal(pending.recovery_cursor, RECOVERY_SCAN_COMPLETE);
      assert.equal(pending.recovery_scan_target, resourceId + ":" + input.chargeId);
      assert.equal((await readFee())[0]?.actual_provider_fee_cents, null);
      assert.deepEqual(await financialState(), stateBefore);
      now = pending.next_check_at;
      feeKnown = true;
    }

    // Simula a parada após o commit da tarifa, mantendo a posse e o cursor gravados.
    const close = t.mock.method(repo, "finish", async (...[claim, outcome]: Parameters<typeof repo.finish>) => {
      assert.equal(claim.kind, "B");
      assert.equal(outcome.kind, "close");
      assert.equal((await readFee())[0]?.actual_provider_fee_cents, 0);
      return false;
    });
    assert.deepEqual((await tick()).failures, []);
    assert.equal(close.mock.callCount(), 1);
    const committed = await readQueue();
    assert.equal(committed.recovery_closed_at, null);
    assert.ok(committed.recovery_claim_token);
    assert.equal(committed.recovery_scan_target, resourceId + ":" + input.chargeId);
    assert.equal(committed.next_check_at?.getTime(), now.getTime());
    close.mock.restore();

    now = new Date(+now + RECOVERY_LEASE_MS);
    const nReads = reads.length;
    assert.ok(nReads > 0);
    assert.deepEqual((await tick()).failures, []);
    assert.deepEqual(reads, Array.from({ length: nReads }, () => original.eventId));
    const [fee, ...otherFees] = await readFee();
    assert.deepEqual(otherFees, []);
    assert.ok(fee);
    if (incomplete) assert.equal(fee.id, feeBefore[0]?.id);
    assert.equal(fee.actual_provider_fee_cents, 0);
    assert.deepEqual(fee.fee_basis, {
      settlementId: act.settlementId, providerIntentId: resourceId, providerChargeId: input.chargeId,
      platformMarginCents: 0, facts: [{
        factKey: input.chargeId, moneyEventId: stateBefore.money[0]?.id, grossCents: 1100,
        occurredAt: paidAt.toISOString(), allocatedCents: 1000, fee: { movementId: "txn_original", cents: 0 },
      }],
    });
    assert.deepEqual(await financialState(), stateBefore);
    const closed = await readQueue();
    assert.equal(closed.watch, "none");
    assert.equal(closed.recovery_closed_at?.getTime(), now.getTime());
    assert.equal(closed.next_check_at, null);
    assert.equal(closed.recovery_claim_token, null);
    assert.equal(closed.recovery_cursor, null);
    assert.equal(closed.recovery_review_reason, null);
    assert.equal(await repo.claimNext(tenantId), null);
    assert.equal((await tick()).claims, 0);
  });
}