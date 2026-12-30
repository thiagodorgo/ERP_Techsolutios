import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  PayoutOutboxDispatcher, type ConfirmedRefundRecovery, type ObservedRefundRecovery, type PayoutDispatchCommand,
  type PayoutDispatchLease, type PayoutDispatchResult, type PayoutDispatchStore,
} from "../src/modules/payouts/payout-outbox.dispatcher.js";
import type { RecoveryPart, SplitPart, SplitPaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/split-payment-provider.port.js";
import { PAYOUT_REFUND_RECOVERY_SEEN, PAYOUT_SEND_NOT_STARTED, PAYOUT_SEND_OUTCOME_UNKNOWN } from "../src/modules/payouts/payout-outbox.types.js";
import { OUTBOX_MAX_ATTEMPTS } from "../src/modules/subscription-billing/outbox/outbox.types.js";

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

function fixture(command: PayoutDispatchCommand, enabled?: boolean, priorAttempts = 0) {
  let lease: PayoutDispatchLease = {
    tenantId: "org", id: "event", aggregateId: "aggregate", eventType: command.kind === "release" ? "hold_release" : "refund",
    target: "stripe", token: "token", attempt: priorAttempts, sendWindowOpen: false, operationFingerprint: null,
  };
  let fingerprint: string | null = priorAttempts > 0 ? PAYOUT_SEND_NOT_STARTED : null;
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
        lease = {
          ...lease, attempt: Math.min(lease.attempt + 1, OUTBOX_MAX_ATTEMPTS),
          sendWindowOpen: lease.attempt < OUTBOX_MAX_ATTEMPTS, operationFingerprint: fingerprint,
        };
        return lease;
      }
    },
    async readCommand(current) {
      assert.equal(current, lease);
      assert.equal(open, true);
      open = false;
      return command;
    },
    async beginSend(current) {
      assert.equal(open, false);
      assert.equal(current, lease);
      if (fingerprint !== null && fingerprint !== PAYOUT_SEND_NOT_STARTED) return false;
      fingerprint = PAYOUT_SEND_OUTCOME_UNKNOWN;
      return true;
    },
    async checkRefundCounters() {},
    async beginRefundObservation() { return true; },
    async endRefundObservation(current, evidence) {
      assert.equal(current.id, "event");
      if (!terminal && evidence.length) fingerprint = PAYOUT_REFUND_RECOVERY_SEEN;
    },
    async finish(current, input, result) {
      assert.equal(open, false);
      assert.equal(current, lease);
      assert.equal(input, command);
      results.push(result);
      terminal = result.status !== "PENDING";
      if (result.status === "PENDING") {
        if (fingerprint !== PAYOUT_REFUND_RECOVERY_SEEN) fingerprint = result.operationFingerprint ?? fingerprint ?? PAYOUT_SEND_NOT_STARTED;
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
  const { dispatcher, port, results } = fixture({ ...release, holdSplitRef: "unrelated" }, true);
  let sends = 0;
  port.transferBetweenRecipients = async () => { sends++; return { status: "PENDING", transferRef: "unexpected" }; };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.equal(sends, 0);
  assert.equal(results[0]?.status === "PENDING" && results[0].reason, "hold_funding_unconfirmed");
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

test("T-18/T-19 · sucesso global ou débito do pátio na conta da gestora não comprovam estorno", async () => {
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
    assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
    assert.equal(results[0]?.status === "PENDING" && results[0].reason, reason);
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

test("T-12 · retomada usa 1, 5, 15 e 60 minutos e pede conferência no limite sem habilitar envio", async () => {
  const { dispatcher, port, results } = fixture(release, true);
  port.getSplitStatus = async () => { throw new Error("segredo sintético indisponível"); };
  const minute = 60_000;
  let now = start.getTime();
  for (const delay of [1, 5, 15, 60, 60, 60, 60]) {
    assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
    now += delay * minute;
    assert.deepEqual(results.at(-1), { status: "PENDING", reason: "provider_response_unavailable", operationFingerprint: undefined, retryAt: new Date(now) });
  }
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.deepEqual(results.at(-1), {
    status: "PENDING", reason: "payout_dispatch_needs_review", operationFingerprint: undefined, retryAt: new Date(now + 60 * minute),
  });
  port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding] });
  let sends = 0;
  port.transferBetweenRecipients = async () => { sends++; return { status: "PENDING", transferRef: "unexpected" }; };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.equal(sends, 0);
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

for (const attempt of [1, 7, 8]) {
  test(`G1 · devolução sem resposta na tentativa ${attempt} reconsulta sem reenviar e contabiliza uma vez`, async () => {
    const { dispatcher, port, store, results } = fixture(refund, true, attempt - 1);
    let sends = 0;
    let postedCents = 0;
    let visible = false;
    port.getRefundStatus = async () => visible ? recovered : [];
    port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding, credit] });
    port.refundSplit = async () => {
      sends++;
      throw new Error("resposta perdida depois da devolução");
    };
    const finish = store.finish;
    store.finish = async (lease, command, result, now) => {
      if (result.status === "SENT") postedCents += result.evidence.reduce((sum, part) => sum + part.amountCents, 0);
      return finish(lease, command, result, now);
    };
    assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
    assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
    assert.deepEqual([sends, postedCents], [1, 0]);
    if (attempt >= 7) {
      const result = results.at(-1);
      assert.equal(result?.status === "PENDING" && result.reason, "payout_dispatch_needs_review");
    }
    visible = true;
    assert.equal(await dispatcher.dispatchOne("org"), "SENT");
    assert.equal(await dispatcher.dispatchOne("org"), "EMPTY");
    assert.deepEqual([sends, postedCents], [1, 90]);
  });
}

test("G1 · processo cai depois da resposta e a próxima execução reconsulta antes de contabilizar", async () => {
  const { dispatcher, port, store, results } = fixture(refund, true, 7);
  let sends = 0;
  let visible = false;
  port.getRefundStatus = async () => visible ? recovered : [];
  port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding, credit] });
  port.refundSplit = async () => { sends++; return recovered; };
  const finish = store.finish;
  store.finish = async () => { throw new Error("processo interrompido antes do COMMIT"); };
  await assert.rejects(dispatcher.dispatchOne("org"), /antes do COMMIT/);
  store.finish = finish;
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.equal(sends, 1);
  visible = true;
  assert.equal(await dispatcher.dispatchOne("org"), "SENT");
  assert.equal(await dispatcher.dispatchOne("org"), "EMPTY");
  assert.deepEqual(results.map((result) => result.status), ["PENDING", "SENT"]);
});

for (const attempt of [1, 8]) {
  test(`G1 · repasse sem resposta na tentativa ${attempt} aguarda crédito individual sem segunda transferência`, async () => {
    const { dispatcher, port } = fixture(release, true, attempt - 1);
    let sends = 0;
    let visible = false;
    port.getSplitStatus = async (id) => ({
      chargeId: id, status: "paid", parts: visible ? [funding, credit] : [funding],
    });
    port.transferBetweenRecipients = async () => {
      sends++;
      throw new Error("resposta perdida depois da transferência");
    };
    assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
    assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
    assert.equal(sends, 1);
    visible = true;
    assert.equal(await dispatcher.dispatchOne("org"), "SENT");
    assert.equal(await dispatcher.dispatchOne("org"), "EMPTY");
  });
}

test("G1 · recusa de toda a devolução encerra após duas consultas, sem reenvio e sem prender o saldo", async () => {
  const { dispatcher, port, results } = fixture(refund, true, 7);
  const refused: readonly RecoveryPart[] = recovered.map(({ role, recipientRef, amountCents, holdReductionCents }) => ({
    role, recipientRef, amountCents, holdReductionCents, status: "FAILED",
  }));
  port.getRefundStatus = async () => refused;
  const orphan = fixture(refund, true, 7);
  orphan.port.getRefundStatus = async () => refused;
  assert.equal(await orphan.dispatcher.dispatchOne("org"), "PENDING");
  const claim = orphan.store.claim;
  let reclaimed = true;
  orphan.store.claim = async (...args) => {
    const current = await claim(...args);
    if (current) current.reclaimed = reclaimed;
    return current;
  };
  assert.equal(await orphan.dispatcher.dispatchOne("org"), "PENDING");
  reclaimed = false;
  assert.equal(await orphan.dispatcher.dispatchOne("org"), "FAILED");
  const interrupted = fixture(refund, true, 7);
  for (const response of [refused, [], refused, [refused[0]!], refused, recovered]) {
    interrupted.port.getRefundStatus = async () => response;
    assert.equal(await interrupted.dispatcher.dispatchOne("org"), response === recovered ? "SENT" : "PENDING");
  }
  let sends = 0;
  port.refundSplit = async () => { sends++; return recovered; };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  assert.equal(await dispatcher.dispatchOne("org"), "FAILED");
  assert.deepEqual(results.map(({ status }) => status), ["PENDING", "FAILED"]);
  assert.equal(sends, 0);
});

test("DIN-02 · confirmação integral sobrevive à perda da concessão e à reconsulta indisponível", async () => {
  type Proof = Extract<PayoutDispatchResult, { status: "SENT" }>["evidence"];
  const { dispatcher, port, store, results } = fixture(refund, true, 7);
  let saved: Proof | undefined;
  let reads = 0;
  port.getRefundStatus = async () => {
    reads++;
    if (reads === 1) return recovered;
    throw new Error("Reconsulta indisponível");
  };
  const end = store.endRefundObservation;
  store.endRefundObservation = async (lease, evidence, confirmed?: ConfirmedRefundRecovery) => {
    await end(lease, evidence);
    saved = confirmed?.confirmedParts;
  };
  const read = store.readCommand;
  store.readCommand = async (lease) => {
    const command = await read(lease);
    return command?.kind === "refund" ? { ...command, confirmedRecovery: saved } : command;
  };
  const finish = store.finish;
  let lost = true;
  store.finish = async (lease, _command, result, now) => {
    if (lost) {
      lost = false;
      return false;
    }
    return finish(lease, refund, result, now);
  };

  assert.equal(await dispatcher.dispatchOne("org"), "LEASE_LOST");
  assert.equal(await dispatcher.dispatchOne("org"), "SENT");
  assert.equal(reads, 1);
  assert.deepEqual(results, [{ status: "SENT", evidence: recovered.map((part, index) => ({
    role: part.role,
    amountCents: part.amountCents,
    referenceHash: createHash("sha256").update(part.recoveryRef!).digest("hex"),
    partKeys: refund.debits[index]!.partIds.map((id) => `payout-refund-part:${id}`),
  })) }]);
});

test("G1 · falha local após confirmação agenda reconsulta e preserva um lançamento", async () => {
  const { dispatcher, port, store, results } = fixture(refund, true, 7);
  let sends = 0;
  let postedCents = 0;
  port.getRefundStatus = async () => sends ? recovered : [];
  port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding, credit] });
  port.refundSplit = async () => { sends++; return recovered; };
  const finish = store.finish;
  let rollback = true;
  store.finish = async (lease, command, result, now) => {
    if (result.status === "SENT") {
      if (rollback) {
        rollback = false;
        throw new Error("competência indisponível no fechamento");
      }
      postedCents += result.evidence.reduce((sum, part) => sum + part.amountCents, 0);
    }
    return finish(lease, command, result, now);
  };
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  const [review] = results;
  assert.equal(review?.status === "PENDING" && review.reason, "payout_dispatch_needs_review");
  assert.deepEqual([sends, postedCents], [1, 0]);
  assert.equal(await dispatcher.dispatchOne("org"), "SENT");
  assert.equal(await dispatcher.dispatchOne("org"), "EMPTY");
  assert.deepEqual([sends, postedCents], [1, 90]);
});

test("G1 · resposta perdida do COMMIT não reabre devolução contabilizada", async () => {
  const { dispatcher, port, store, results } = fixture(refund, true);
  port.getRefundStatus = async () => recovered;
  const finish = store.finish;
  store.finish = async (lease, command, result, now) => {
    if (results.length) return false;
    await finish(lease, command, result, now);
    throw new Error("resposta do COMMIT perdida");
  };
  assert.equal(await dispatcher.dispatchOne("org"), "LEASE_LOST");
  assert.equal(await dispatcher.dispatchOne("org"), "EMPTY");
  assert.deepEqual(results.map(({ status }) => status), ["SENT"]);
});

test("G1 · recusa de uma parte e débito confirmado de outra exigem conferência", async () => {
  const { dispatcher, port } = fixture(refund, true, 7);
  const [yard, manager] = recovered;
  port.getRefundStatus = async () => [
    yard!,
    { ...manager!, status: "FAILED", recoveredCents: undefined, recoveryRef: undefined },
  ];
  assert.equal(await dispatcher.dispatchOne("org"), "PENDING");
  port.getRefundStatus = async () => recovered;
  assert.equal(await dispatcher.dispatchOne("org"), "SENT");
});

test("DIN-01 · débito já confirmado de uma parte impede encerrar o estorno como recusado", async () => {
  const refused: readonly RecoveryPart[] = recovered.map((part) => ({
    ...part, status: "FAILED", recoveredCents: 0, recoveryRef: undefined,
  }));
  const partial = [recovered[0]!, refused[1]!];

  // Visto na reconsulta.
  const seen = fixture(refund, true, 7);
  for (const response of [partial, refused, [], refused, refused]) {
    seen.port.getRefundStatus = async () => response;
    assert.equal(await seen.dispatcher.dispatchOne("org"), "PENDING");
  }
  seen.port.getRefundStatus = async () => recovered;
  assert.equal(await seen.dispatcher.dispatchOne("org"), "SENT");

  // Visto na resposta do próprio envio.
  const sent = fixture(refund, true);
  sent.port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding, credit] });
  sent.port.refundSplit = async () => partial;
  assert.equal(await sent.dispatcher.dispatchOne("org"), "PENDING");
  sent.port.getRefundStatus = async () => refused;
  for (let round = 0; round < 3; round++) assert.equal(await sent.dispatcher.dispatchOne("org"), "PENDING");

  // Devolução inteira vista, mas o fechamento local falhou.
  const unsaved = fixture(refund, true, 7);
  const finish = unsaved.store.finish;
  unsaved.store.finish = async (lease, command, result, now) => {
    if (result.status === "SENT") throw new Error("competência indisponível no fechamento");
    return finish(lease, command, result, now);
  };
  unsaved.port.getRefundStatus = async () => recovered;
  assert.equal(await unsaved.dispatcher.dispatchOne("org"), "PENDING");
  unsaved.port.getRefundStatus = async () => refused;
  for (let round = 0; round < 3; round++) assert.equal(await unsaved.dispatcher.dispatchOne("org"), "PENDING");
});

test("DIN-02 · devolução vista por quem perdeu a vez continua valendo para o próximo", async () => {
  const refused: readonly RecoveryPart[] = recovered.map((part) => ({
    ...part, status: "FAILED", recoveredCents: 0, recoveryRef: undefined,
  }));
  const partial = [recovered[0]!, refused[1]!];
  // A devolução é vista na reconsulta (parcial e inteira) ou na resposta do próprio envio.
  for (const [first, sent] of [[partial, false], [recovered, false], [partial, true]] as const) {
    const { dispatcher, port, store } = fixture(refund, true, sent ? 0 : 7);
    port.getSplitStatus = async (id) => ({ chargeId: id, status: "paid", parts: [funding, credit] });
    port.refundSplit = async () => first;
    const { claim, finish } = store;
    let round = 0;
    store.claim = async (...args) => {
      const lease = await claim(...args);
      if (lease) lease.reclaimed = round === 1;
      return lease;
    };
    store.finish = async (lease, command, result, now) => {
      if (round++ === 0) return false;
      if (result.status !== "PENDING") return assert.fail("o estorno não pode encerrar");
      return finish(lease, command, result, now);
    };
    const outcomes: string[] = [];
    for (const response of [sent ? [] : first, refused, refused, refused]) {
      port.getRefundStatus = async () => response;
      outcomes.push(await dispatcher.dispatchOne("org"));
    }
    assert.deepEqual(outcomes, ["LEASE_LOST", "PENDING", "PENDING", "PENDING"]);
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
test("DIN-02 · fechamento chega antes da anotação de uma consulta antiga", async () => {
  const refused: readonly RecoveryPart[] = recovered.map((part) => ({
    ...part, status: "FAILED", recoveredCents: 0, recoveryRef: undefined,
  }));
  const started = deferred<void>();
  const reply = deferred<readonly RecoveryPart[]>();
  const observations = new Set<string>();
  let owner = "";
  let attempt = 0;
  let sends = 0;
  let recordedEvidence: unknown;
  let status: PayoutDispatchResult["status"] = "PENDING";
  let fingerprint = PAYOUT_SEND_OUTCOME_UNKNOWN;
  const store = {
    async claim(tenantId: string): Promise<PayoutDispatchLease | undefined> {
      if (status !== "PENDING") return;
      owner = String(++attempt);
      return {
        tenantId, token: owner, id: "event", aggregateId: refund.refundId, eventType: "refund",
        attempt, sendWindowOpen: true, operationFingerprint: fingerprint, reclaimed: attempt === 2, target: "stripe",
      };
    },
    async readCommand() { return refund; },
    async beginSend() { sends++; throw new Error("envio inesperado"); },
    async checkRefundCounters() {},
    async beginRefundObservation(lease: PayoutDispatchLease) {
      observations.add(lease.token);
      return true;
    },
    async endRefundObservation(lease: PayoutDispatchLease, recovered: readonly ObservedRefundRecovery[]) {
      if (status === "PENDING" && observations.delete(lease.token) && recovered.length) {
        fingerprint = PAYOUT_REFUND_RECOVERY_SEEN;
        if (lease.token === "1") recordedEvidence = recovered;
      }
    },
    async finish(lease: PayoutDispatchLease, _command: PayoutDispatchCommand | undefined, result: PayoutDispatchResult) {
      if (lease.token !== owner || status !== "PENDING") return false;
      if (result.status === "FAILED" && (observations.size || fingerprint !== "refund_refused_once")) return false;
      status = result.status;
      if (result.status === "PENDING" && fingerprint !== PAYOUT_REFUND_RECOVERY_SEEN) {
        fingerprint = result.operationFingerprint ?? fingerprint;
      }
      return true;
    },
  };
  let queries = 0;
  const dispatcher = new PayoutOutboxDispatcher({
    store, enabled: true, targets: ["stripe"],
    resolvePort: () => ({
      async getRefundStatus(_chargeRef, key) {
        assert.equal(key, `payout-refund:${refund.refundId}`);
        if (++queries > 1) return refused;
        started.resolve();
        return reply.promise;
      },
      async getSplitStatus() { throw new Error("consulta de crédito inesperada"); },
      async transferBetweenRecipients() { throw new Error("transferência inesperada"); },
      async refundSplit() { sends++; throw new Error("envio inesperado"); },
    }),
  });
  const old = dispatcher.dispatchOne("org");
  await started.promise;
  const outcomes = [await dispatcher.dispatchOne("org"), await dispatcher.dispatchOne("org")];
  reply.resolve([recovered[0]!, refused[1]!]);
  outcomes.push(await old);
  assert.equal(sends, 0);
  assert.deepEqual(recordedEvidence, [{
    role: recovered[0]!.role,
    recoveredCents: recovered[0]!.recoveredCents,
    referenceHash: createHash("sha256").update(recovered[0]!.recoveryRef!).digest("hex"),
  }]);
  assert.deepEqual({ outcomes, status, fingerprint }, {
    outcomes: ["PENDING", "PENDING", "LEASE_LOST"],
    status: "PENDING",
    fingerprint: PAYOUT_REFUND_RECOVERY_SEEN,
  });
});
test("G1 · transferência explicitamente recusada continua terminal", async () => {
  const { dispatcher, port } = fixture(release, true, 7);
  port.transferBetweenRecipients = async () => ({ status: "FAILED", transferRef: "transfer-refused" });
  assert.equal(await dispatcher.dispatchOne("org"), "FAILED");
  assert.equal(await dispatcher.dispatchOne("org"), "EMPTY");
});
