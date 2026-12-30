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

async function expectRefundCancelsRelease(cents: bigint) {
  const { requestPayoutRefundTx } = await import("../src/modules/payouts/payout-refund.service.js");
  const writes: string[] = [];
  let captured: Record<string, unknown> | undefined;
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...params: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("FOR UPDATE OF c")) return [{ id: "charge", intent_id: "intent", process_id: "process", provider: "stripe", payment_status: "settled" }];
      if (sql.includes("FROM payout_refunds")) return [];
      if (sql.includes("SELECT id FROM payout_holds")) return [{ id: "hold" }];
      if (sql.includes("AS release_exists")) return [{ id: "hold", status: "DUE", remaining_cents: 9300n, release_exists: false }];
      if (sql.includes("FROM payout_allocations")) return [];
      if (sql.includes("INSERT INTO payout_refunds")) return [{ id: "refund" }];
      if (sql.includes("FOR UPDATE OF h")) return [{ id: "hold", charge_id: "charge", status: "DUE", remaining_cents: 9300n }];
      if (sql.includes("FROM payout_hold_releases")) return [{ event_id: "release-event", status: "PENDING" }];
      if (sql.includes("UPDATE payout_holds")) return [{ remaining_cents: 9300n - cents }];
      if (sql.includes("INSERT INTO payout_outbox_events")) {
        captured = JSON.parse(String(params[4])) as Record<string, unknown>;
        return [{ id: "refund-event" }];
      }
      throw new Error(sql);
    },
    $executeRaw: async (strings: TemplateStringsArray, ...params: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("UPDATE payout_outbox_events")) {
        assert.deepEqual(params, ["org", "release-event"]);
        writes.push("cancelamento");
      } else if (sql.includes("UPDATE payout_hold_releases")) {
        assert.deepEqual(params, [new Date(0), "org", "hold", "release-event"]);
        writes.push("pedido cancelado");
      } else if (sql.includes("INSERT INTO payout_hold_refund_parts")) writes.push("parte");
      else throw new Error(sql);
      return 1;
    },
  };
  const result = await requestPayoutRefundTx(tx as never, {
    tenantId: "org", chargeId: "charge", yardIds: null, occurredAt: new Date(0),
    amountCents: cents, refundRef: "request", reason: "Cancelamento integral",
  });
  assert.deepEqual(result, { status: "CREATED", refundId: "refund", outboxEventId: "refund-event", totalCents: cents });
  assert.deepEqual(writes, ["cancelamento", "pedido cancelado", "parte"]);
  assert.deepEqual(captured, { refundId: "refund", chargeId: "charge", totalCents: cents.toString(), reason: "Cancelamento integral" });
}

for (const cents of [9300n, 4000n]) {
  test(`T-16 · estorno de ${cents} centavos cancela o acerto pendente antes de reduzir o saldo retido`, () =>
    expectRefundCancelsRelease(cents));
}

test("T-13 · pedido de acerto de 92,00 com regra 80% grava 73,60 e 18,40 sem reduzir o hold", async () => {
  const { releasePayoutHoldTx } = await import("../src/modules/payouts/payout-hold.service.js");
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const tx = {
    async $queryRaw(parts: TemplateStringsArray, ...params: unknown[]) {
      const sql = parts.join("?");
      if (sql.includes("FOR UPDATE OF h")) return [{
        id: "hold", charge_id: "charge", status: "DUE", amount_cents: 9200n, remaining_cents: 9200n,
        rule_id: "rule", due_recipient_id: "partner",
      }];
      if (sql.includes("FROM payout_hold_releases")) return [];
      if (sql.includes("FROM payout_rules")) return [{
        rule_id: "rule", rule_version: 2, rule_status: "ACTIVE", rule_scope: "YARD",
        rule_percentage: "80.000000", rule_yard_percentage: null,
        recipient_id: "partner", payment_account_ref: "partner-account", account_confirmed_at: new Date(0),
      }];
      if (sql.includes("INSERT INTO payout_outbox_events")) return [{ id: "event" }];
      if (sql.includes("INSERT INTO payout_hold_releases")) {
        writes.push({ sql, params });
        return [{ id: "release" }];
      }
      throw new Error(sql);
    },
  };
  const result = await releasePayoutHoldTx(tx as never, {
    tenantId: "org", holdId: "hold", target: "stripe", idempotencyKey: "release-1", reason: "Acerto", occurredAt: new Date(0),
  });
  assert.equal(result.status, "REQUESTED");
  assert.equal(result.status === "REQUESTED" && result.remainingCents, 9_200n);
  assert.equal(writes.length, 1);
  assert.match(writes[0]!.sql, /yard_amount, manager_residual_amount/);
  assert.deepEqual(writes[0]!.params.slice(-3), [9_200n, 7_360n, 1_840n]);
});

test("T-09 · estorno parcial usa as partes creditadas de versões distintas e fecha na RESIDUAL", async () => {
  const { tx, writes } = partialRefundFixture([
    { id: "rule-v2", kind: "RULE", rule_version: 2, status: "SETTLED", remaining_cents: 1000n },
    { id: "rule-v4", kind: "RULE", rule_version: 4, status: "SETTLED", remaining_cents: 2000n },
    { id: "manager", kind: "RESIDUAL", rule_version: null, status: "SETTLED", remaining_cents: 700n },
  ], [{ id: "hold", status: "DUE", remaining_cents: 9300n, release_exists: false }]);
  const { requestPayoutRefundTx } = await import("../src/modules/payouts/payout-refund.service.js");
  const result = await requestPayoutRefundTx(tx as never, {
    tenantId: "org", chargeId: "charge", yardIds: null, occurredAt: new Date(0),
    amountCents: 6501n, refundRef: "request", reason: "Estorno parcial",
  });
  assert.equal(result.totalCents, 6501n);
  assert.deepEqual(new Map(writes.filter(([, id]) => id !== undefined).map(([, id, cents]) => [id, cents])), new Map([
    ["hold", 4651n], ["rule-v2", 500n], ["rule-v4", 1000n], ["manager", 350n],
  ]));
});

test("T-09 · fechamento negativo, RESIDUAL ausente e duas retenções exigem conferência antes da escrita", async () => {
  const { requestPayoutRefundTx } = await import("../src/modules/payouts/payout-refund.service.js");
  const rules = ["first", "second"].map((id, index) => ({
    id, kind: "RULE", rule_version: index + 1, status: "SETTLED", remaining_cents: 4n,
  }));
  const residual = { id: "manager", kind: "RESIDUAL", rule_version: null, status: "SETTLED", remaining_cents: 1n };
  const hold = { id: "hold", status: "DUE", remaining_cents: 4n, release_exists: false };
  for (const [allocations, holds] of [
    [[...rules, residual], [hold]],
    [rules, [hold]],
    [[residual], [hold, { ...hold, id: "second-hold" }]],
  ] as const) {
    const { tx, writes } = partialRefundFixture(allocations, holds);
    await assert.rejects(requestPayoutRefundTx(tx as never, {
      tenantId: "org", chargeId: "charge", yardIds: null, occurredAt: new Date(0),
      amountCents: 2n, refundRef: "request", reason: "Estorno parcial",
    }), { reason: "refund_requires_review" });
    assert.deepEqual(writes, []);
  }
});

function partialRefundFixture(
  allocations: readonly { id: string; kind: string; rule_version: number | null; status: string; remaining_cents: bigint }[],
  holds: readonly { id: string; status: string; remaining_cents: bigint; release_exists: boolean }[],
) {
  const writes: unknown[][] = [];
  const tx = {
    async $queryRaw(parts: TemplateStringsArray, ...params: unknown[]) {
      const sql = parts.join("?");
      if (sql.includes("FOR UPDATE OF c")) return [{ id: "charge", intent_id: "intent", process_id: "process", provider: "stripe", payment_status: "settled" }];
      if (sql.includes("FROM payout_refunds") || sql.includes("FROM payout_hold_releases")) return [];
      if (sql.includes("SELECT id FROM payout_holds")) return holds;
      if (sql.includes("AS release_exists")) return holds;
      if (sql.includes("FROM payout_allocations")) return allocations;
      if (sql.includes("INSERT INTO payout_refunds")) {
        writes.push(["head"]);
        return [{ id: "refund" }];
      }
      if (sql.includes("FOR UPDATE OF h")) return [{ id: "hold", charge_id: "charge", status: "DUE", remaining_cents: holds[0]!.remaining_cents }];
      if (sql.includes("UPDATE payout_holds")) return [{ remaining_cents: holds[0]!.remaining_cents - BigInt(params[0] as bigint) }];
      if (sql.includes("INSERT INTO payout_outbox_events")) return [{ id: "refund-event" }];
      throw new Error(sql);
    },
    async $executeRaw(parts: TemplateStringsArray, ...params: unknown[]) {
      if (!parts.join("?").includes("INSERT INTO payout_")) throw new Error(parts.join("?"));
      writes.push(params.slice(1));
      return 1;
    },
  };
  return { tx, writes };
}
