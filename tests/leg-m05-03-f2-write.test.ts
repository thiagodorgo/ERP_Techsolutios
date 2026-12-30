import assert from "node:assert/strict";
import test from "node:test";

import { splitPayoutRefundProportional, sumPayoutRefundParts, type PayoutRefundPartInput } from "../src/modules/payouts/payout-refund.service.js";
import { toPayoutReconciliationWrite, verifyPayoutWebhookEvent, type PayoutReconciliationWriteBody } from "../src/modules/payouts/payout-reconciliation.service.js";
import { parseHoldReleaseBody } from "../src/modules/payouts/payout.validators.js";

const body = (changes: Partial<PayoutReconciliationWriteBody> = {}): PayoutReconciliationWriteBody => ({
  provider: "stripe", paymentRef: "ch_1", currency: "BRL", accumulatedCents: 10_250, confirmedAt: "2026-12-28T12:00:00Z",
  evidenceRef: "evidencia", obligationKey: "acervo:titulo", expectedCents: 10_250, recipientCredits: [], state: "PAID", ...changes,
});

test("G5 · verify: moeda/provedor/referência/timestamp fora da correlação são recusados", () => {
  const expected = { currency: "BRL", provider: "stripe" };
  assert.deepEqual(verifyPayoutWebhookEvent(body(), expected), { ok: true });
  assert.deepEqual(verifyPayoutWebhookEvent(body({ provider: "asaas" }), expected), { ok: false, reason: "provider_mismatch" });
  assert.deepEqual(verifyPayoutWebhookEvent(body({ currency: "USD" }), expected), { ok: false, reason: "currency_mismatch" });
  assert.deepEqual(verifyPayoutWebhookEvent(body({ accumulatedCents: 10.5 }), expected), { ok: false, reason: "invalid_amount" });
  assert.deepEqual(verifyPayoutWebhookEvent(body({ confirmedAt: "ontem" }), expected), { ok: false, reason: "invalid_timestamp" });
  assert.deepEqual(verifyPayoutWebhookEvent(body({ paymentRef: "  " }), expected), { ok: false, reason: "missing_reference" });
  assert.deepEqual(verifyPayoutWebhookEvent(body({ state: "PAID" as const }), expected), { ok: true });
});

test("G5 · escrita mapeia decisão do produtor para 202/200 (review nunca registra)", () => {
  assert.deepEqual(toPayoutReconciliationWrite("i1", { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" }),
    { intentId: "i1", recorded: false, state: "needs_review", reason: "UNVERIFIED_PAYMENT" });
  assert.deepEqual(toPayoutReconciliationWrite("i1", { status: "REPLAY", receipt: { kind: "PRIMARY" } as never }),
    { intentId: "i1", recorded: true, state: "replayed", receipt: { kind: "PRIMARY" } });
  assert.deepEqual(toPayoutReconciliationWrite("i1", { status: "NEW_RECEIPT", receipt: { kind: "DUPLICATE_HELD", refundCase: { status: "OPEN" } } as never, payout: "NO_NEW_PAYOUT" }),
    { intentId: "i1", recorded: true, state: "recorded", receipt: { kind: "DUPLICATE_HELD", payout: "NO_NEW_PAYOUT", refundCase: "OPEN" } });
});

test("G3 · soma das partes é centavos inteiros positivos; ausente ou não positivo recusa", () => {
  assert.equal(sumPayoutRefundParts([{ kind: "hold", holdId: "h", cents: 40n }, { kind: "allocation", allocationId: "a", cents: 10n }]), 50n);
  assert.throws(() => sumPayoutRefundParts([]), { reason: "invalid_refund" });
  assert.throws(() => sumPayoutRefundParts([{ kind: "hold", holdId: "h", cents: -1n } as PayoutRefundPartInput]), { reason: "invalid_refund" });
});

test("G3 · rateio proporcional reusa o vetor monetário exato", () => {
  assert.deepEqual(splitPayoutRefundProportional(9_200n, 700n, 5_000n), { refundHold: 4_646n, refundGestora: 354n });
});

test("G3 · corpo de release não aceita mais ruleSnapshot (regra/conta vêm do banco)", () => {
  assert.deepEqual(parseHoldReleaseBody({ reason: "Conta confirmada", target: "asaas", idempotencyKey: "k" }),
    { reason: "Conta confirmada", target: "asaas", idempotencyKey: "k" });
  assert.throws(() => parseHoldReleaseBody({ reason: "x", target: "asaas", idempotencyKey: "k", ruleSnapshot: { version: 1 } }),
    { reason: "invalid_request" });
});
test("CA-13 · conferência manual recusa divergência do total e da prova oficial antes de registrar", async () => {
  const { EmptyPayoutReconciliationReader, PayoutReconciliationService } = await import("../src/modules/payouts/payout-reconciliation.service.js");
  const reach = { organizationWide: true, yardIds: new Set<string>() } as never;
  const actor = { tenantId: "org", userId: "finance" } as never;
  const official = body();
  const target = { processId: "processo", yardId: "patio", provider: "stripe", currency: "BRL", expectedCents: 10_250 };
  let reads = 0;
  const recorded: unknown[] = [];
  const writer = {
    findCharge: async () => target,
    readOfficial: async () => { reads += 1; return official; },
    record: async (_tenantId: string, _processId: string, payment: unknown) => {
      recorded.push(payment);
      return { status: "REPLAY" as const, receipt: { kind: "PRIMARY" } as never };
    },
  };
  const service = new PayoutReconciliationService(new EmptyPayoutReconciliationReader(), async () => reach, writer);

  await assert.rejects(service.reconcile(actor, "intent", body({ expectedCents: 9_900, accumulatedCents: 9_900 })), { reason: "unverified_return" });
  await assert.rejects(service.reconcile(actor, "intent", body({ evidenceRef: "outra-evidencia" })), { reason: "unverified_return" });
  assert.deepEqual(recorded, []);
  assert.equal((await service.reconcile(actor, "intent", official)).state, "replayed");
  assert.equal(reads, 2);
  assert.equal(recorded.length, 1);
});
