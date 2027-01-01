import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFiscalDocumentRepositoryForTests } from "../src/modules/fiscal/fiscal-document.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { getMemoryImpoundPaymentRepositoryForTests } from "../src/modules/impound-payments/impound-payment.service.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { InMemoryReleaseRepository } from "../src/modules/release/release.repository.js";
import type { ConsumeReleaseInput } from "../src/modules/release/release.types.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

const now = new Date("2027-02-03T12:00:00Z");

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(tenantId = randomUUID()) {
  const impound = getMemoryImpoundRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const payment = getMemoryImpoundPaymentRepositoryForTests();
  const actorId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietaria", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintetico", vehicleColor: "Prata",
    tenantId, actorId, serviceOrderId: randomUUID(), profileId: randomUUID(), completedAt: now,
    originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria",
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  const processId = process.id;
  const yard = await yards.createYard({
    tenantId, name: "Pátio", address: "Rua", branchId: randomUUID(), timezone: "America/Sao_Paulo",
  });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta " + processId, kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "V1" });
  await impound.assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: now });
  await charges.createManualCharge({
    tenantId, processId, actorId, kind: "ADDITIONAL", quantity: "1", totalAmount: "10.00",
    unitAmount: "10.00", currency: "BRL", occurredAt: now,
  });
  const connection = { scope: "organization", connectionId: randomUUID() } as const;
  const intent = await payment.withProcessLock(tenantId, processId, async scope => {
    const created = await scope.insertIntent({
      tenantId, processId, amountCents: 1100, currency: "BRL", methods: ["pix"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection, actorId,
      occurredAt: now, expiresAt: now,
    });
    await scope.insertRef({ tenantId, intentId: created.id, provider: "stripe", account: connection, watch: "open" });
    await scope.enqueue({
      tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id,
      ledgers: [{
        id: randomUUID(), tenantId, yardId: yard.id, intentId: created.id, operation: "charge:pix",
        provider: "stripe", externalReference: "pcl_" + created.id, currency: "BRL",
        amountCents: 1100, serviceDueCents: 1000,
      } as ImpoundPaymentLedgerSnapshot],
    });
    return created;
  });
  assert.ok(intent);
  const runner = createMemorySettlementUnitRunner(charges, impound, async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, yards);
  const chargeId = "ch_" + randomUUID();
  const paymentInput: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", chargeId, reference: "patio:" + intent.id,
    providerIntentId: "pi_" + randomUUID(), account: connection, grossCents: 1100, method: "pix", registeredAt: now,
    captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: now }],
  };
  const paid = await applyOnlinePayment(runner, paymentInput);
  assert.ok(paid.outcome === "applied" && paid.kind === "settled");
  let closingCalls = 0;
  const release = new InMemoryReleaseRepository(impound, yards, undefined, async () => {
    closingCalls += 1;
    return { errors: 0 };
  }, async (tenant, process) => {
    const lines = await charges.listCharges({ tenantId: tenant, processId: process });
    return {
      persistedDailyCount: 0, exigibleCount: lines.length,
      debtsSettled: lines.every(line => line.settledAt), reconciliationConsistent: true,
    };
  });
  const started = await release.startReleaseAtomic({
    tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [],
    occurredAt: now, chargeBasis: { enteredAt: null, frozenAt: null, expectedDailyCount: 0 },
    recipientName: "Recebedor", recipientPhone: "11900000000", recipientStreet: "Rua",
  });
  const releaseId = started.release.id;
  await release.approve({ tenantId, releaseId });
  const input: ConsumeReleaseInput = {
    tenantId, processId, releaseId, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "10.00",
    overAccruedDailyIds: [], eventPayload: { event: "RELEASE" }, occurredAt: now, closeDailiesInsideTransaction: true,
    chargeBasis: { enteredAt: null, frozenAt: now, expectedDailyCount: 0 },
  };
  return {
    tenantId, processId, impound, runner, paymentInput,
    consume: () => release.consumeReleaseAtomic(input),
    snapshot: async () => ({
      process: await impound.findProcessById(tenantId, processId),
      release: await release.findReleaseById(tenantId, releaseId),
      events: await impound.listEvents(tenantId, processId),
      charges: await charges.listCharges({ tenantId, processId }),
      spot: await yards.findSpotById(tenantId, spot.id),
      closingCalls,
    }),
  };
}

const pendingError = { statusCode: 409, code: "RELEASE_GUARD_FAILED", reason: "online_reversal_pending" };

function adjustment(input: OnlinePaymentInput, facts: Partial<TrustedImpoundPayment>): OnlinePaymentInput {
  return {
    ...input,
    adjustment: {
      tenantId: input.tenantId, intentId: input.intentId, provider: input.provider,
      externalResourceId: input.providerIntentId, externalEventId: "evt_" + randomUUID(),
      receivedAt: now, providerPaidAt: now, paidCents: input.grossCents, ...facts,
    },
  };
}

function partialRefund(input: OnlinePaymentInput): OnlinePaymentInput {
  return adjustment(input, {
    refunds: [{ refundId: "re_partial", movementId: "txn_partial", amountCents: 150, refundedAt: now.toISOString() }],
    refundedCents: 150,
  });
}

test("T-8 memória: consumo enfileirado atrás da devolução lê a pendência e preserva a saída", async t => {
  const w = await fixture();
  const before = await w.snapshot();
  const entered = barrier();
  const finish = barrier();
  const fiscal = getMemoryFiscalDocumentRepositoryForTests();
  const list = fiscal.listByProcessIds.bind(fiscal);
  t.mock.method(fiscal, "listByProcessIds", async (tenantId: string, processIds: readonly string[]) => {
    if (tenantId !== w.tenantId || !processIds.includes(w.processId)) return list(tenantId, processIds);
    entered.resolve();
    await finish.promise;
    return [{ status: "CONFIRMED" }];
  });
  const reversal = applyOnlinePayment(w.runner, partialRefund(w.paymentInput));
  await Promise.race([entered.promise, reversal.then(result => {
    throw new Error("Devolução terminou antes de verificar a nota: " + result.outcome);
  })]);
  const consume = assert.rejects(w.consume(), pendingError);
  finish.resolve();
  await Promise.all([consume, reversal]);
  assert.equal((await reversal).outcome, "pending_reconciliation");
  assert.deepEqual(await w.snapshot(), before);
});

test("T-8 memória / BO37: disputa aberta do duplicado bloqueia só seu processo até encerrar", async () => {
  const w = await fixture();
  const otherProcess = await fixture(w.tenantId);
  const otherTenant = await fixture();
  const chargeId = "ch_dup_" + randomUUID();
  const duplicate = { ...w.paymentInput, chargeId, captures: [{ ...w.paymentInput.captures[0], providerFactKey: chargeId }] };
  assert.equal((await applyOnlinePayment(w.runner, duplicate)).outcome, "applied");
  const dispute = { disputed: true, disputeId: "dp_dup", disputedCents: 1100, disputedAt: now.toISOString() };
  assert.equal((await applyOnlinePayment(w.runner, adjustment(duplicate, dispute))).outcome, "applied");
  const before = await w.snapshot();
  await assert.rejects(w.consume(), pendingError);
  assert.deepEqual(await w.snapshot(), before);
  assert.equal((await otherProcess.consume()).release.status, "COMPLETED");
  assert.equal((await otherTenant.consume()).release.status, "COMPLETED");
  const refund = { refundId: "re_dup", movementId: "txn_dup", amountCents: 1100, refundedAt: now.toISOString() };
  const closed = adjustment(duplicate, { ...dispute, disputeResult: "lost", refunds: [refund], refundedCents: 1100 });
  assert.equal((await applyOnlinePayment(w.runner, closed)).outcome, "applied");
  assert.equal((await w.consume()).release.status, "COMPLETED");
});

test("T-8 memória: a reversão que chega depois do consumo só obtém a fila após a saída", async t => {
  const w = await fixture();
  const transition = w.impound.applyTransition.bind(w.impound);
  const entered = barrier();
  const finish = barrier();
  t.mock.method(w.impound, "applyTransition", async (input: Parameters<typeof transition>[0]) => {
    if (input.processId === w.processId) {
      entered.resolve();
      await finish.promise;
    }
    return transition(input);
  });
  const consume = w.consume();
  await Promise.race([entered.promise, consume]);
  const checked = barrier();
  const reversal = applyOnlinePayment({
    run: (tenantId, work) => w.runner.run(tenantId, async unit => {
      checked.resolve();
      assert.equal((await w.impound.findProcessById(tenantId, w.processId))?.status, "RELEASED");
      return work(unit);
    }),
  }, partialRefund(w.paymentInput));
  try {
    const first = await Promise.race([
      checked.promise.then(() => "reversal"),
      new Promise(resolve => setImmediate(() => resolve("consume"))),
    ]);
    assert.equal(first, "consume");
  } finally {
    finish.resolve();
    await Promise.all([consume, reversal]);
  }
  assert.equal((await reversal).outcome, "applied");
});
