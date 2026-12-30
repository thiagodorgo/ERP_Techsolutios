import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  PayoutOutboxDispatcher, type PayoutDispatchCommand, type PayoutDispatchLease, type PayoutDispatchResult, type PayoutDispatchStore,
} from "../src/modules/payouts/payout-outbox.dispatcher.js";
import type { RecoveryPart, SplitPart, SplitPaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/split-payment-provider.port.js";

const release: Extract<PayoutDispatchCommand, { kind: "release" }> = {
  kind: "release", chargeRef: "ch-fixture", releaseId: "release-1", holdId: "hold-1", chargeId: "charge-1",
  holdSplitRef: "capture-manager", fromRecipientRef: "manager-account", toRecipientRef: "yard-account",
  heldCents: 9200, yardCents: 7360,
};
const funding: SplitPart = {
  role: "MANAGER", recipientRef: release.fromRecipientRef, allocationRef: "frozen-hold",
  amountCents: 9200, creditedCents: 9200, providerRef: release.holdSplitRef, status: "CREDITED",
};
const credit: SplitPart = {
  role: "YARD", recipientRef: release.toRecipientRef, allocationRef: "payout-release:release-1:yard",
  amountCents: 7360, creditedCents: 7360, providerRef: "transfer-1", status: "CREDITED",
};
const start = new Date("2027-01-13T01:00:00Z");

function fixture(command: PayoutDispatchCommand, enabled?: boolean) {
  let lease: PayoutDispatchLease = {
    tenantId: "org", id: "event", aggregateId: "aggregate", eventType: command.kind === "release" ? "hold_release" : "refund",
    target: "stripe", token: "token", attempt: 0, operationFingerprint: null,
  };
  let now = start;
  let open = false;
  let terminal = false;
  let resolved = 0;
  const results: PayoutDispatchResult[] = [];
  const store: PayoutDispatchStore = {
    async claim(tenantId, targets, at) {
      assert.equal(tenantId, "org");
      assert.deepEqual(targets, ["stripe"]);
      assert.equal(at, now);
      if (!terminal) {
        open = true;
        lease = { ...lease, attempt: lease.attempt + 1 };
        return lease;
      }
    },
    async readCommand(current) {
      assert.equal(current, lease);
      assert.equal(open, true);
      open = false;
      return command;
    },
    async checkRefundCounters() {},
    async finish(current, input, result) {
      assert.equal(open, false);
      assert.equal(current, lease);
      assert.equal(input, command);
      results.push(result);
      terminal = result.status !== "PENDING";
      if (result.status === "PENDING") {
        lease = { ...lease, operationFingerprint: result.operationFingerprint ?? lease.operationFingerprint };
        now = result.retryAt;
      }
      return true;
    },
  };
  type Methods = Pick<SplitPaymentProviderPort, "getSplitStatus" | "getRefundStatus" | "refundSplit" | "transferBetweenRecipients">;
  const unavailable = () => { throw new Error("chamada inesperada"); };
  const port: Methods = {
    async getSplitStatus(id) { assert.equal(open, false); return { chargeId: id, status: "paid", parts: [funding] }; },
    async getRefundStatus() { assert.equal(open, false); return []; },
    refundSplit: unavailable, transferBetweenRecipients: unavailable,
  };
  const dispatcher = new PayoutOutboxDispatcher({
    store, enabled, targets: ["stripe"], clock: () => now,
    resolvePort(tenantId, target) {
      assert.deepEqual([tenantId, target], ["org", "stripe"]);
      resolved++;
      return port;
    },
  });
  return { port, store, results, dispatcher, resolved: () => resolved };
}

test("A-08 · a fila fica desligada por padrão, sem resolver o provedor", async () => {
  const { dispatcher, results, resolved } = fixture(release);
  assert.equal(await dispatcher.dispatchOne("org"), "DISABLED");
  assert.deepEqual([resolved(), results.length], [0, 0]);
});

test("T-13/M45/M46 · transferência pendente mantém o acerto; crédito exige recebedor e valor comprovados", async () => {
  const { dispatcher, port, results } = fixture(release, true);
  let sent = false;
  port.getSplitStatus = async (id) => ({
    chargeId: id, status: "paid", parts: sent ? [funding, credit] : [funding],
  });
  port.transferBetweenRecipients = async (input) => {
    assert.deepEqual(input, {
      tenantId: "org", fromRecipientRef: "manager-account", toRecipientRef: "yard-account",
      amountCents: 7360, idempotencyKey: "payout-release:release-1:yard",
    });
    sent = true;
    return { transferRef: "transfer-1", status: "PENDING" };
  };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.equal(await dispatcher.dispatchOne("org"), "SENT");
  assert.equal(results[1]?.status === "SENT" && results[1].evidence[0]?.referenceHash, createHash("sha256").update("transfer-1").digest("hex"));
});

test("T-11 · perder a resposta obriga a reconsultar o crédito antes de transferir de novo", async () => {
  const { dispatcher, port } = fixture(release, true);
  const calls: string[] = [];
  port.getSplitStatus = async (id) => {
    calls.push("reconsulta");
    return { chargeId: id, status: "paid", parts: calls.length === 1 ? [funding] : [funding, credit] };
  };
  port.transferBetweenRecipients = async () => {
    calls.push("transferência");
    throw new Error("resposta perdida");
  };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.equal(await dispatcher.dispatchOne("org"), "SENT");
  assert.deepEqual(calls, ["reconsulta", "transferência", "reconsulta"]);
});

test("M45 · um split físico diferente impede saída de dinheiro", async () => {
  const { dispatcher, results } = fixture({ ...release, holdSplitRef: "unrelated" }, true);
  assert.equal(await dispatcher.dispatchOne("org"), "FAILED");
  assert.deepEqual(results, [{ status: "FAILED", reason: "hold_funding_unconfirmed" }]);
});

const refund: Extract<PayoutDispatchCommand, { kind: "refund" }> = {
  kind: "refund", chargeRef: "ch-fixture", refundId: "refund-1",
  debits: [
    { role: "YARD", recipientRef: "yard-account", amountCents: 50, heldCents: 0, partIds: ["yard"], sourceRefs: ["transfer-1"] },
    { role: "MANAGER", recipientRef: "manager-account", amountCents: 40, heldCents: 10, partIds: ["manager"], sourceRefs: ["capture-manager"] },
  ],
};
const recovered: readonly RecoveryPart[] = refund.debits.map((part) => ({
  role: part.role, recipientRef: part.recipientRef, amountCents: part.amountCents, status: "RECOVERED",
  recoveredCents: part.amountCents, recoveryRef: `recovery-${part.role}`, holdReductionCents: part.heldCents,
}));

test("T-18/T-19 · sucesso global ou débito do pátio na conta da gestora falham", async () => {
  for (const [response, reason] of [
    [[recovered[1]!], "recipient_recovery_missing"],
    [[{ ...recovered[0]!, recipientRef: "manager-account" }, recovered[1]!], "recipient_recovery_mismatch"],
  ] as const) {
    const { dispatcher, port, results } = fixture(refund, true);
    port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding, credit] });
    port.refundSplit = async (input) => {
      assert.deepEqual(input, { tenantId: "org", chargeId: "ch-fixture", refundCents: 90, idempotencyKey: "payout-refund:refund-1" });
      return response;
    };
    assert.equal(await dispatcher.dispatchOne("org"), "FAILED");
    assert.deepEqual(results, [{ status: "FAILED", reason }]);
  }
});

test("T-11/T-25 · reconsulta de estorno completa o evento pelos comprovantes sem emitir outro estorno", async () => {
  const { dispatcher, port, results } = fixture(refund, true);
  port.getRefundStatus = async (charge, key) => {
    assert.deepEqual([charge, key], ["ch-fixture", "payout-refund:refund-1"]);
    return recovered;
  };
  assert.equal(await dispatcher.dispatchOne("org"), "SENT");
  assert.deepEqual(results, [{ status: "SENT", evidence: [
    { role: "YARD", amountCents: 50, referenceHash: createHash("sha256").update("recovery-YARD").digest("hex"), partKeys: ["payout-refund-part:yard"] },
    { role: "MANAGER", amountCents: 40, referenceHash: createHash("sha256").update("recovery-MANAGER").digest("hex"), partKeys: ["payout-refund-part:manager"] },
  ] }]);
});

test("T-12 · retomada usa 1, 5, 15 e 60 minutos e termina na oitava falha", async () => {
  const { dispatcher, port, results } = fixture(release, true);
  port.getSplitStatus = async () => { throw new Error("segredo sintético indisponível"); };
  const minute = 60_000;
  let now = start.getTime();
  for (const delay of [1, 5, 15, 60, 60, 60, 60]) {
    assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
    now += delay * minute;
    assert.deepEqual(results.at(-1), { status: "PENDING", reason: "provider_response_unavailable", operationFingerprint: undefined, retryAt: new Date(now) });
  }
  assert.equal(await dispatcher.dispatchOne("org"), "FAILED");
  assert.deepEqual(results.at(-1), { status: "FAILED", reason: "provider_response_unavailable" });
  assert.equal(await dispatcher.dispatchOne("org"), "EMPTY");
});

test("T-11-R2 · 429 mantém a dívida pendente até a janela informada pelo provedor", async () => {
  const { dispatcher, port, results } = fixture(release, true);
  port.getSplitStatus = async () => { throw { code: "provider_rate_limited", retryAfterMs: 93_000 }; };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.deepEqual(results[0], {
    status: "PENDING", reason: "provider_rate_limited", operationFingerprint: undefined, retryAt: new Date(start.getTime() + 93_000),
  });
});

test("T-20 · competência fechada impede a chamada de estorno ao provedor", async () => {
  const { dispatcher, port, store, results } = fixture(refund, true);
  let sends = 0;
  port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding, credit] });
  store.checkRefundCounters = async () => { throw new Error("period_closed"); };
  port.refundSplit = async () => { sends++; return recovered; };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.equal(sends, 0);
  assert.equal(results[0]?.status === "PENDING" && results[0].reason, "refund_counter_not_ready");
});
