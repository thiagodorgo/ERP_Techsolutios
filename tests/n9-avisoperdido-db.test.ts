import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { applyHeldPayment, applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { PrismaImpoundPaymentRecoveryRepository } from "../src/modules/impound-payments/impound-payment.recovery.prisma.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import { PATIO_CHARGE_KIND, type PatioChargeOutboxRow } from "../src/modules/impound-payments/patio-charge.repository.js";
import { projectConfirmedStripe05bFee } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória.");
const db = createPrismaClient(databaseUrl);
test.after(() => db.$disconnect());

const paidAt = new Date("2027-02-01T01:40:00Z");
const registeredAt = new Date("2027-02-02T12:00:00Z");
const expiresAt = new Date("2027-02-02T13:00:00Z");
const before = new Date("2027-02-02T11:30:00Z");
const after = new Date("2027-02-02T12:30:00Z");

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

async function fixture(due: Date | null, existingTenant?: { id: string }) {
  const mark = randomUUID();
  const tenant = existingTenant ?? (await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${mark}, ${mark}) RETURNING id`)[0];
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
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id, next_check_at)
      VALUES (${intent.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection.id}::uuid, ${due})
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
  const ref = () => withTenantRls(db, tenantId, async tx => {
    const [row] = await tx.$queryRaw<Array<{
      external_charge_id: string | null;
      recovery_closed_at: Date | null;
      next_check_at: Date | null;
      recovery_attempts: number;
      recovery_cursor: string | null;
    }>>`
      SELECT external_charge_id, recovery_closed_at, next_check_at, recovery_attempts, recovery_cursor
      FROM impound_payment_refs WHERE tenant_id = ${tenantId}::uuid AND intent_id = ${intent.id}::uuid
    `;
    return row;
  });
  return { tenant, tenantId, ...fixtures, input, resourceId, outbox, ref };
}

test("T-1-db F1a · despacho, ordem, paginação, espera, posse vencida e rearme único", async () => {
  const role = await createEphemeralRole(db, databaseUrl);
  try {
    const dispatch = new PrismaPatioChargeRepository(role.client);
    const open = await fixture(before);
    const future = await fixture(after, open.tenant);
    const expired = await fixture(null, open.tenant);
    const withoutId = await fixture(before, open.tenant);
    const otherOrganization = await fixture(before);
    assert.equal((await open.ref()).external_charge_id, null);
    assert.ok(await dispatch.markDone(open.outbox, { attempt: 1 }, { providerChargeId: open.resourceId }));
    assert.ok(await dispatch.markDone(future.outbox, { attempt: 1 }, { providerChargeId: future.resourceId }));
    assert.ok(await dispatch.markExpired(expired.outbox, { attempt: 1 },
      await dispatch.loadContext(expired.outbox, before), expired.resourceId));
    assert.ok(await dispatch.markDone(otherOrganization.outbox, { attempt: 1 }, { providerChargeId: otherOrganization.resourceId }));
    assert.equal((await open.ref()).external_charge_id, null);
    assert.equal((await withoutId.ref()).external_charge_id, null);

    let now = registeredAt;
    const repo = new PrismaImpoundPaymentRecoveryRepository(role.client, () => now);
    assert.equal(await repo.rearm(open.tenantId), 1);
    assert.equal(await repo.rearm(open.tenantId), 0);
    const original = await repo.claimNext(open.tenantId);
    assert.equal(original?.intentId, open.intent.id);
    assert.equal(original.resourceId, open.resourceId);
    assert.equal(original.yardId, open.yard.id);
    const rearmed = await repo.claimNext(open.tenantId);
    assert.equal(rearmed?.intentId, expired.intent.id);
    assert.equal(rearmed.yardId, expired.yard.id);
    assert.equal(await repo.claimNext(open.tenantId), null, "Futura, sem ID e de outra organização ficam fora da rodada");
    assert.equal((await repo.claimNext(otherOrganization.tenantId))?.intentId, otherOrganization.intent.id);
    assert.equal(await repo.finish(rearmed, { kind: "close" }), true);
    assert.equal(await repo.rearm(open.tenantId), 0);
    assert.ok((await expired.ref()).recovery_closed_at);

    now = original.leaseUntil;
    assert.equal(await repo.finish(original, { kind: "close" }), false);
    const replacement = await repo.claimNext(open.tenantId);
    assert.equal(replacement?.intentId, open.intent.id);
    assert.notEqual(replacement.token, original.token);
    assert.equal(await repo.finish(original, { kind: "close" }), false);
    const firstPage = { from: paidAt, through: registeredAt, cursor: "evt_first" };
    const nextPage = { ...firstPage, cursor: "evt_page" };
    assert.equal(await repo.checkpointPage(original, firstPage, null), false);
    assert.equal(await repo.checkpointPage(replacement, firstPage, null), true);
    assert.equal(await repo.checkpointPage(replacement, nextPage, null), false);
    assert.equal(await repo.checkpointPage(replacement, { ...nextPage, through: after }, firstPage.cursor), false);
    assert.equal(await repo.checkpointPage(replacement, nextPage, firstPage.cursor), true);
    assert.equal(await repo.finish(replacement, { kind: "page", scan: nextPage }), true);
    assert.equal(await repo.claimNext(open.tenantId), null);
    now = new Date(+now + 15 * 60_000);
    const page = await repo.claimNext(open.tenantId);
    assert.equal(page?.attempts, 0);
    assert.deepEqual(page.scan, { from: paidAt, through: registeredAt, cursor: "evt_page" });
    assert.equal(await repo.finish(page, { kind: "retry" }), true);
    const delayed = await open.ref();
    assert.equal(delayed.recovery_attempts, 1);
    assert.equal(+delayed.next_check_at!, +now + 15 * 60_000);
    assert.equal(delayed.recovery_cursor, null);
    assert.equal(await repo.claimNext(open.tenantId), null);
  } finally {
    await role.drop();
  }
});

test("T-1-db F1a · B usa ato vigente, alocação e ch_ do recibo, inclusive após E8", async () => {
  const role = await createEphemeralRole(db, databaseUrl);
  try {
    const writer = new PrismaSettlementUnitRunner(db);
    const dispatch = new PrismaPatioChargeRepository(role.client);
    const repo = new PrismaImpoundPaymentRecoveryRepository(role.client, () => registeredAt);
    for (const held of [false, true]) {
      const f = await fixture(before);
      assert.ok(await dispatch.markDone(f.outbox, { attempt: 1 }, { providerChargeId: f.resourceId }));
      if (held) await withTenantRls(db, f.tenantId, tx => tx.impoundPaymentIntent.updateMany({
        where: { tenant_id: f.tenantId, id: f.intent.id }, data: { status: "cancelled", cancel_reason: "cancel" },
      }));
      const paid = await applyOnlinePayment(writer, f.input);
      assert.equal(paid.outcome, "applied");
      if (held) {
        const intent = await new RlsPrismaImpoundPaymentRepository(db).findById(f.tenantId, f.intent.id);
        assert.ok(intent);
        const otherOperator = await withTenantRls(db, f.tenantId, async tx => {
          const otherYard = await tx.yard.create({
            data: { tenant_id: f.tenantId, branch_id: await insertFilialSql(tx, f.tenantId), name: "Outro pátio", address: "Rua", financial_account_id: f.account.id },
            select: { id: true },
          });
          return seedYardOperator(tx, f.tenantId, otherYard.id);
        });
        const actor = { tenantId: f.tenantId, userId: f.actor.id, roles: ["tenant_admin"], permissions: [] };
        await assert.rejects(() => applyHeldPayment(writer, {
          actor: { ...actor, userId: otherOperator.id }, intent, clientActionId: randomUUID(), confirmedAt: registeredAt,
        }), { statusCode: 404, code: "CHARGE_PROCESS_NOT_FOUND" });

        const heldClaim = await repo.claimNext(f.tenantId);
        assert.equal(heldClaim?.kind, "A");
        assert.ok(await repo.finish(heldClaim, { kind: "release" }));
        await applyHeldPayment(writer, {
          actor, intent, clientActionId: randomUUID(), confirmedAt: registeredAt,
        });
      }
      const scan = await repo.claimNext(f.tenantId);
      assert.equal(scan?.kind, "A");
      assert.ok(await repo.finish(scan, { kind: "handoff", completed: { from: paidAt, through: registeredAt } }));
      const repair = await repo.claimNext(f.tenantId);
      assert.equal(repair?.kind, "B");
      assert.equal(repair.providerChargeId, f.input.chargeId);
      assert.equal(repair.providerIntentId, f.resourceId);
      assert.ok(await repo.finish(repair, { kind: "release" }));

      // Um zero confirmado é prova completa. A mesma referência deixa de ser selecionada.
      await writer.run(f.tenantId, unit => projectConfirmedStripe05bFee({
        tenantId: f.tenantId, unit, now: registeredAt, notice: {
          tenantId: f.tenantId, intentId: f.intent.id, provider: "stripe",
          externalEventId: "evt_test", externalResourceId: f.resourceId, receivedAt: registeredAt,
          paidCents: f.input.grossCents, providerPaidAt: paidAt, providerFeeCents: 0,
          stripeCharge: {
            chargeId: f.input.chargeId, intentId: f.resourceId, method: "pix",
            ledgerReference: f.ledgerReference, feeMovementId: "txn_test", adjustmentPending: false,
          },
        },
      }, repair.settlementId));
      const fee = await withTenantRls(db, f.tenantId, tx => tx.billingProviderReconciliation.findFirst({
        where: { tenant_id: f.tenantId, ledger_id: f.ledger.id },
      }));
      assert.equal(fee?.actual_provider_fee_cents, 0);
      assert.equal(await repo.claimNext(f.tenantId), null);
    }
  } finally {
    await role.drop();
  }
});
