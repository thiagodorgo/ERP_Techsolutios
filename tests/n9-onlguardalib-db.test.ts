import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { PrismaReleaseRepository, RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { createReleaseRouter } from "../src/modules/release/release.routes.js";
import { ReleaseService } from "../src/modules/release/release.service.js";
import { releaseVersionToken } from "../src/modules/release/release-version.js";
import type { ConsumeReleaseInput } from "../src/modules/release/release.types.js";

import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const paidAt = new Date("2027-02-01T01:40:00.000Z");
const registeredAt = new Date("2027-02-02T12:00:00.000Z");
const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória para a suíte PostgreSQL.");
const db = createPrismaClient(databaseUrl);
test.after(() => db.$disconnect());

async function fixture() {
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
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 11, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${registeredAt}, ARRAY[]::uuid[], ${actor.id}::uuid) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id)
      VALUES (${intent.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection.id}::uuid)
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
    return { actor, account, yard, process, connection, intent, ledgerReference };
  });
  const { account, process, connection, intent, ledgerReference } = fixtures;
  const runner = new PrismaSettlementUnitRunner(db);
  const chargeId = "ch_" + mark;
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: "pi_" + mark, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 1100, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };

  return { tenantId, ...fixtures, input, runner };
}

async function readyRelease(w: Awaited<ReturnType<typeof fixture>>): Promise<ConsumeReleaseInput> {
  const { tenantId, process, actor, yard } = w;
  const frozenAt = paidAt;
  const releaseId = await withTenantRls(db, tenantId, async tx => {
    const area = await tx.yardArea.create({
      data: { tenant_id: tenantId, yard_id: yard.id, kind: "BLOCK", name: "Quadra" },
    });
    await tx.yardSpot.create({
      data: { tenant_id: tenantId, area_id: area.id, code: "V1", status: "OCCUPIED", current_process_id: process.id },
    });
    await tx.impoundProcess.updateMany({
      where: { tenant_id: tenantId, id: process.id },
      data: { status: "RELEASE_IN_PROGRESS", entered_at: paidAt, frozen_at: frozenAt },
    });
    const [release] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_releases (tenant_id, process_id, kind, status, recipient_name,
        recipient_phone, recipient_street, authority_approved_by, authority_approved_at)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'STANDARD', 'AUTHORIZED', 'Recebedor',
        '11900000000', 'Rua', ${actor.id}::uuid, ${frozenAt}) RETURNING id
    `;
    return release.id;
  });
  return {
    tenantId, processId: process.id, releaseId, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "10.00",
    occurredAt: registeredAt, actorId: actor.id, eventPayload: { event: "RELEASE" }, overAccruedDailyIds: [],
    chargeBasis: { enteredAt: paidAt, frozenAt, expectedDailyCount: 0 },
  };
}

async function liveInvoice(w: Awaited<ReturnType<typeof fixture>>) {
  const { tenantId, process, actor, yard } = w;
  return withTenantRls(db, tenantId, async tx => {
    const charge = await tx.processCharge.findFirstOrThrow({ where: { tenant_id: tenantId, process_id: process.id } });
    const [classification] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by)
      VALUES (${tenantId}::uuid, '06.04', 'Estadia', false, false, 'ACTIVE', ${actor.id}::uuid, now(), ${actor.id}::uuid, ${actor.id}::uuid)
      RETURNING id
    `;
    const [tax] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by)
      VALUES (${tenantId}::uuid, ${yard.id}::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE', ${actor.id}::uuid, now(), ${actor.id}::uuid)
      RETURNING id
    `;
    const [issuer] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
      VALUES (${tenantId}::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/test', 'ACTIVE', ${actor.id}::uuid, now(), ${actor.id}::uuid)
      RETURNING id
    `;
    const [invoice] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount,
        currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
        service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, ${charge.id}::uuid, ${yard.id}::uuid, 'NFSE', 'CONFIRMED', 10.00,
        'BRL', 'OWNER', '{}'::jsonb, ${classification.id}::uuid, ${tax.id}::uuid, ${issuer.id}::uuid,
        '{}'::jsonb, ${actor.id}::uuid, ${randomUUID()}, repeat('a', 64), 'PENDING', ${actor.id}::uuid, ${actor.id}::uuid)
      RETURNING id
    `;
    return invoice.id;
  });
}

function snapshot(input: ConsumeReleaseInput) {
  const { tenantId, processId, releaseId } = input;
  const processScope = { tenant_id: tenantId, process_id: processId };
  return withTenantRls(db, tenantId, async tx => ({
    process: await tx.impoundProcess.findFirstOrThrow({ where: { tenant_id: tenantId, id: processId } }),
    release: await tx.impoundRelease.findFirstOrThrow({ where: { tenant_id: tenantId, id: releaseId } }),
    charges: await tx.processCharge.findMany({ where: processScope, orderBy: { id: "asc" } }),
    events: await tx.custodyEvent.findMany({ where: processScope, orderBy: { seq: "asc" } }),
    spot: await tx.yardSpot.findFirst({ where: { tenant_id: tenantId, current_process_id: processId } }),
  }));
}

function facts(input: OnlinePaymentInput, adjustment: Partial<TrustedImpoundPayment>): OnlinePaymentInput {
  return {
    ...input,
    adjustment: {
      tenantId: input.tenantId, intentId: input.intentId, provider: input.provider,
      externalResourceId: input.providerIntentId, externalEventId: "evt_" + randomUUID(),
      receivedAt: registeredAt, providerPaidAt: paidAt, paidCents: input.grossCents, ...adjustment,
    },
  };
}

function barrier<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const pendingError = { statusCode: 409, code: "RELEASE_GUARD_FAILED", reason: "online_reversal_pending" };

async function consumeViaHttp(repo: RlsPrismaReleaseRepository, release: ConsumeReleaseInput) {
  const { tenantId, actorId, processId, releaseId, chargeBasis } = release;
  assert.ok(actorId);
  const view = await repo.findReleaseById(tenantId, releaseId);
  assert.ok(view);
  const service = new ReleaseService(
    repo, new RlsPrismaImpoundRepository(db),
    async () => ({
      enteredAt: chargeBasis.enteredAt ?? undefined, frozenAt: chargeBasis.frozenAt ?? undefined,
      debtsSettled: true, reconciliationConsistent: true, settledTotal: "10.00", overAccruedDailyIds: [],
      persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 1,
    }),
    async () => ({ examined: false, accrued: 0, errors: 0 }),
    undefined,
    {
      accessScopes: { listByUserForTenant: async (userId, tenant) =>
        userId === actorId && tenant === tenantId ? [{ scope_type: "ORGANIZATION" }] : [] },
      yards: { findYardById: async () => undefined },
      branches: { findById: async () => undefined },
      vehicleTypes: { findById: async () => undefined },
      processParties: { listByProcess: async () => [] },
      parties: {
        findLegalParty: async () => undefined,
        findById: async () => undefined,
        logAccess: async () => { throw new Error("O consumo não consulta dados pessoais."); },
      },
      events: { listEvents: async () => [] },
      chargeTermItems: async () => undefined,
    },
  );
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createReleaseRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const result = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${processId}/release/consume`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actorId, "x-role": "manager" },
      body: JSON.stringify({ expected_version: releaseVersionToken(view) }),
    });
    return { status: result.status, body: await result.json() };
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("T-8 PostgreSQL / BO12: consumo aguarda o commit da pendência fiscal e preserva a dívida carimbada", async () => {
  const w = await fixture();
  const paid = await applyOnlinePayment(w.runner, w.input);
  assert.ok(paid.outcome === "applied" && paid.kind === "settled");
  const release = await readyRelease(w);
  const invoiceId = await liveInvoice(w);
  const before = await snapshot(release);
  assert.ok(before.charges.length > 0 && before.charges.every(charge => charge.settled_at !== null));
  const refund = { refundId: "re_partial", movementId: "txn_partial", amountCents: 150, refundedAt: "2027-02-02T10:00:00Z" };
  const notice = facts(w.input, { refunds: [refund], refundedCents: 150 });
  const reachedFiscalCheck = barrier<void>();
  const finish = barrier<void>();
  const runner: Parameters<typeof applyOnlinePayment>[0] = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit,
      async assertFiscalRitoBeforeReversal(tenant, process) {
        reachedFiscalCheck.resolve();
        await finish.promise;
        await unit.assertFiscalRitoBeforeReversal(tenant, process);
      },
    })),
  };

  const reversal = applyOnlinePayment(runner, notice);
  const backend = barrier<number>();
  let consume: Promise<void> | undefined;
  try {
    await Promise.race([reachedFiscalCheck.promise, reversal.then(result => {
      throw new Error("Devolução terminou antes de verificar a nota: " + result.outcome);
    })]);
    consume = assert.rejects(withTenantRls(db, w.tenantId, async tx => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      backend.resolve(pid);
      return new PrismaReleaseRepository(tx).consumeReleaseAtomic(release);
    }), pendingError);
    const pid = await Promise.race([backend.promise, consume.then(() => {
      throw new Error("Consumo terminou antes de esperar a devolução");
    })]);
    const deadline = Date.now() + 2000;
    let blocked = false;
    while (!blocked && Date.now() < deadline) {
      [{ blocked }] = await db.$queryRaw<Array<{ blocked: boolean }>>`
        SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS blocked
      `;
    }
    assert.ok(blocked, "O PostgreSQL deve mostrar a transação de consumo aguardando a trava");
  } finally {
    finish.resolve();
    await Promise.all([reversal, consume]);
  }
  assert.equal((await reversal).outcome, "pending_reconciliation");
  assert.deepEqual(await snapshot(release), before);

  const read = () => w.runner.run(w.tenantId, unit => unit.onlinePayments.read(w.input, false));
  const pending = await read();
  assert.equal(pending?.receipts[0].pendingCode, "fiscal_rito_required");
  assert.equal(pending?.receipts[0].refundedObservedCents, 150);
  assert.equal(pending?.receipts[0].refundedGrossCents, 0);
  await withTenantRls(db, w.tenantId, tx => tx.fiscalDocument.updateMany({
    where: { tenant_id: w.tenantId, id: invoiceId }, data: { status: "CANCELLED" },
  }));

  const repeated = await Promise.all([
    applyOnlinePayment(w.runner, notice),
    applyOnlinePayment(w.runner, facts(w.input, { refunds: [refund], refundedCents: 150 })),
  ]);
  assert.ok(repeated.every(result => result.outcome === "applied"));
  const resumed = await read();
  assert.equal(resumed?.receipts[0].pendingCode, null);
  assert.equal(resumed?.receipts[0].refundedGrossCents, 150);
  assert.equal(resumed?.events.filter(event => event.kind === "refund" && event.state === "posted").length, 1);
  await withTenantRls(db, w.tenantId, async tx => {
    assert.equal(await tx.financialEntry.count({ where: { tenant_id: w.tenantId, direction: "out" } }), 1);
    assert.equal(await tx.impoundOnlineSettlementUnlink.count({ where: { tenant_id: w.tenantId } }), 1);
  });
});

test("T-8 PostgreSQL / BO37: disputa aberta do duplicado recusa saída mesmo com principal quitado", async () => {
  const w = await fixture();
  const other = await fixture();
  const releaseRepo = new RlsPrismaReleaseRepository(db);
  const paid = await applyOnlinePayment(w.runner, w.input);
  assert.ok(paid.outcome === "applied" && paid.kind === "settled");
  const otherPaid = await applyOnlinePayment(other.runner, other.input);
  assert.ok(otherPaid.outcome === "applied" && otherPaid.kind === "settled");
  const chargeId = "ch_dup_" + randomUUID();
  const duplicate = { ...w.input, chargeId, captures: [{ ...w.input.captures[0], providerFactKey: chargeId }] };
  assert.equal((await applyOnlinePayment(w.runner, duplicate)).outcome, "applied");
  const dispute = { disputed: true, disputeId: "dp_duplicate", disputedCents: 1100, disputedAt: "2027-02-02T10:00:00Z" };
  assert.equal((await applyOnlinePayment(w.runner, facts(duplicate, dispute))).outcome, "applied");
  const receipt = await w.runner.run(w.tenantId, async unit =>
    (await unit.onlinePayments.read(duplicate, false))?.receipts.find(row => row.chargeId === chargeId));
  assert.equal(receipt?.isDuplicate, true);
  assert.equal(receipt?.pendingCode, null);
  assert.equal(receipt?.disputeId, dispute.disputeId);
  assert.equal(receipt?.disputeResult, undefined);

  const release = await readyRelease(w);
  const otherRelease = await readyRelease(other);
  const before = await snapshot(release);
  const response = await consumeViaHttp(releaseRepo, release);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error.code, pendingError.code);
  assert.equal(response.body.error.reason, pendingError.reason);
  assert.deepEqual(await snapshot(release), before);
  assert.equal((await releaseRepo.consumeReleaseAtomic(otherRelease)).release.status, "COMPLETED");

  const refund = { refundId: "re_duplicate", movementId: "txn_duplicate", amountCents: 1100, refundedAt: "2027-02-03T10:00:00Z" };
  const closed = facts(duplicate, { ...dispute, disputeResult: "lost", refunds: [refund], refundedCents: 1100 });
  assert.equal((await applyOnlinePayment(w.runner, closed)).outcome, "applied");
  assert.equal((await releaseRepo.consumeReleaseAtomic(release)).release.status, "COMPLETED");
});
