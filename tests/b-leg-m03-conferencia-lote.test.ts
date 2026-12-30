import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyLegacyEvidence,
  decideBatchItem,
  hashEvidence,
  verifiedBatchThrough,
  type LegacyBatchEvidence,
} from "../src/modules/release/legacy-billed-period-evidence.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F4) — o lote só aceita o que bate exatamente: "nada cobrado" ou "cobrado e
// recebido". Cada condição da seção "Lote" do plano, quebrada uma a uma, cai em "individual" (um a um).

const clean: LegacyBatchEvidence = {
  loadComplete: true,
  hash: "a".repeat(64),
  signals: [],
  frozenUnpaid: false,
  openCharge: false,
  items: [],
  receivedInFull: false,
  billedThrough: null,
};

test("lote: so entra o que bate — nada cobrado", () => {
  assert.equal(classifyLegacyEvidence(clean), "nothing_billed");
  assert.equal(classifyLegacyEvidence({ ...clean, loadComplete: false }), "individual");
  for (const signal of ["paid_date", "title_settled", "gateway_paid", "invoice"] as const) {
    assert.equal(classifyLegacyEvidence({ ...clean, signals: [signal] }), "individual", signal);
  }
  assert.equal(classifyLegacyEvidence({ ...clean, frozenUnpaid: true }), "individual");
  assert.equal(classifyLegacyEvidence({ ...clean, openCharge: true }), "individual");
  // Item "marcado e em aberto" vira cobrança; item sem preço vai para um a um.
  const priced = { ...clean, items: [{ kind: "REMOVAL" as const, description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" }] };
  assert.equal(classifyLegacyEvidence(priced), "nothing_billed");
  const unpriced = { ...clean, items: [{ kind: "ADDITIONAL" as const, description: "Sem valor", quantity: "1", unitAmount: null, amount: null }] };
  assert.equal(classifyLegacyEvidence(unpriced), "individual");
});

test("CA-13: lote conserva o tipo comprovado e não lança item de valor zero", () => {
  const items = [
    { kind: "REMOVAL", description: "Acionamento de guincho", quantity: "1", unitAmount: "164.00", amount: "164.00" },
    { kind: "ADDITIONAL", description: "Taxa isenta", quantity: "1", unitAmount: "0.00", amount: "0.00" },
  ] as const;
  const decision = decideBatchItem({
    ...clean,
    items,
  }, { processId: "p-1", evidenceHash: clean.hash! });
  assert.ok(decision.accepted);
  assert.deepEqual(decision.otherCharges.newItems, [
    { kind: "REMOVAL", description: "Acionamento de guincho", amount: "164.00" },
  ]);
});

test("CA-13: lote encaminha cobrança sem tipo, diária e valor inválido à conferência individual", () => {
  const item = { processId: "p-1", evidenceHash: clean.hash! };
  for (const [kind, amount] of [[null, "23.00"], ["DAILY", "23.00"], ["ADDITIONAL", "-23.00"], ["ADDITIONAL", "NaN"]] as const) {
    const items = [{ kind, amount, description: "Serviço", quantity: "1", unitAmount: amount }];
    const decision = decideBatchItem({ ...clean, items }, item);
    assert.equal(decision.accepted, false, `${kind}: ${amount}`);
  }
});

test("lote: so entra o que bate — cobrado e recebido (cada condicao quebrada cai um a um)", () => {
  const received = { ...clean, signals: ["paid_date"], receivedInFull: true, billedThrough: "2026-06-15", settledAmount: "61.75" };
  assert.equal(classifyLegacyEvidence(received), "billed_and_received");
  // Sinal de pagamento presente, mas o resumo não fecha o recebimento em cheio: cai para um a um.
  assert.equal(classifyLegacyEvidence({ ...received, receivedInFull: false }), "individual");
  // Conta ainda em aberto.
  assert.equal(classifyLegacyEvidence({ ...received, openCharge: true, receivedInFull: false }), "individual");
  // Valor travado sem recebimento.
  assert.equal(classifyLegacyEvidence({ ...received, frozenUnpaid: true, receivedInFull: false }), "individual");
  // Sinal de recebimento que não fecha a conta: recebimento parcial.
  assert.equal(classifyLegacyEvidence({ ...clean, signals: ["gateway_paid"], receivedInFull: false }), "individual");
  // Carga incompleta tira todos, mesmo com sinal.
  assert.equal(classifyLegacyEvidence({ ...received, loadComplete: false }), "individual");
});

test("lote: quitação sem total comprovado exige conferência individual", () => {
  const evidence = { ...clean, signals: ["paid_date"], receivedInFull: true, billedThrough: "2026-06-15" };
  const item = { processId: "p-1", evidenceHash: clean.hash! };
  assert.equal(decideBatchItem(evidence, item).accepted, false, "quitação sem total comprovado");
  assert.equal(decideBatchItem({ ...evidence, settledAmount: "61.75" }, item).accepted, true);
});

test("lote: reconfere o hash item a item", () => {
  const item = { processId: "p-1", evidenceHash: "b".repeat(64) };
  const decision = decideBatchItem({ ...clean, hash: "a".repeat(64) }, item);
  assert.equal(decision.accepted, false);
  assert.equal("reason" in decision && decision.reason, "legacy_billed_period_evidence_changed");
  assert.equal(decideBatchItem({ ...clean, hash: "b".repeat(64) }, item).accepted, true);
  assert.equal(hashEvidence(clean), "a".repeat(64));
  assert.equal(hashEvidence(null), null);
});

test("CA-13: só aceita as diárias quitadas quando o motor do pátio conta o mesmo período", () => {
  const now = new Date("2026-06-20T18:00:00Z");
  const context = {
    tenantId: "tenant", processId: "process",
    enteredAt: new Date("2026-06-10T17:30:00Z"),
    timezone: "America/Sao_Paulo", scope: "PUBLIC_AGREEMENT", model: "CALENDAR",
    cap: "SIX_MONTHS", suspensions: [],
  } as const;
  const batchReceipt = { entryDay: "2026-06-10", billedThrough: "2026-06-14", dailyCount: 5 };
  assert.equal(verifiedBatchThrough({ batchReceipt }, context, now), "2026-06-14");
  assert.equal(verifiedBatchThrough({ batchReceipt }, { ...context, model: "ROLLING_24H" }, now), null);
  assert.equal(verifiedBatchThrough({ batchReceipt }, { ...context, dailyFreeAllowance: 1 }, now), null);
  assert.equal(verifiedBatchThrough({ batchReceipt: { ...batchReceipt, entryDay: "2026-06-11" } }, context, now), null);
  assert.equal(verifiedBatchThrough({ batchReceipt: { ...batchReceipt, billedThrough: "2026-06-31" } }, context, now), null);
});

test("lote: corpo do lote valida quantidade, hash e duplicatas", async () => {
  const { parseLegacyBatchBody } = await import("../src/modules/release/legacy-billed-period-check.validators.js");
  const item = { process_id: "1f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", evidence_hash: "a".repeat(64) };
  assert.equal(parseLegacyBatchBody({ items: [item], acknowledged_count: 1 }).items.length, 1);
  const rejects = (body: unknown, reason: string) => assert.throws(() => parseLegacyBatchBody(body), (error: { reason?: string }) => error.reason === reason);
  rejects({ items: [], acknowledged_count: 0 }, "invalid_items");
  rejects({ items: Array.from({ length: 101 }, () => item), acknowledged_count: 101 }, "invalid_items");
  rejects({ items: [item], acknowledged_count: 2 }, "invalid_acknowledged_count");
  rejects({ items: [item, item], acknowledged_count: 2 }, "duplicate_process");
  rejects({ items: [{ ...item, evidence_hash: "bad" }], acknowledged_count: 1 }, "invalid_evidence_hash");
  rejects({ items: [{ ...item, process_id: "nao-uuid" }], acknowledged_count: 1 }, "invalid_uuid");
});