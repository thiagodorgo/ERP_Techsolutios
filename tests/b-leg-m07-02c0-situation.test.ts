import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyNfseLine,
  NFSE_WORST_ORDER,
  type NfseLineInput,
  type NfseSituation,
} from "../src/modules/fiscal/nfse-situation.js";

test("T-02C0-SITUACAO · situação e motivo de cada linha da guia", () => {
  const now = new Date("2026-12-27T12:00:00.000Z");
  const issuedAt = new Date("2026-12-25T12:00:00.000Z");
  const eligible: NfseLineInput = {
    kind: "DAILY",
    amountCents: 1n,
    isCte: false,
    settled: true,
    document: null,
  };
  const none = (notEligibleReason: NonNullable<NfseSituation["notEligibleReason"]>): NfseSituation =>
    ({ situation: "none", notEligibleReason });

  const cases: ReadonlyArray<[string, Partial<NfseLineInput>, NfseSituation]> = [
    ["acréscimo pago", { kind: "ADJUSTMENT" }, { situation: "to_issue", notEligibleReason: null }],
    ["acréscimo sem valor recebido", { kind: "ADJUSTMENT", settled: false }, none("adjustment")],
    ["ajuste negativo", { kind: "ADJUSTMENT", amountCents: -1n }, none("adjustment")],
    ["zero", { amountCents: 0n }, none("non_positive_amount")],
    ["negativo", { amountCents: -1n }, none("non_positive_amount")],
    ["CT-e", { isCte: true }, none("cte")],
    ["sem quitação", { settled: false }, none("not_settled")],
    ["inelegível com documento", { isCte: true, document: { status: "CONFIRMED" } }, none("cte")],
    ["sem documento", {}, { situation: "to_issue", notEligibleReason: null }],
    ["fila pendente", { document: { status: "DRAFT", dispatchState: "PENDING" } },
      { situation: "to_issue", notEligibleReason: null }],
    ["fila reservada", { document: { status: "DRAFT", dispatchState: "LEASED" } },
      { situation: "processing", notEligibleReason: null }],
    ["fila enviada", { document: { status: "DRAFT", dispatchState: "SENT" } },
      { situation: "processing", notEligibleReason: null }],
    ["48 h menos 1 ms", { document: { status: "PROCESSING", issuedAt: new Date(issuedAt.getTime() + 1) } },
      { situation: "processing", notEligibleReason: null }],
    ["48 h exatas", { document: { status: "PROCESSING", issuedAt } },
      { situation: "stuck", notEligibleReason: null }],
    ["48 h mais 1 ms", { document: { status: "PROCESSING", issuedAt: new Date(issuedAt.getTime() - 1) } },
      { situation: "stuck", notEligibleReason: null }],
    ["sem confirmação", { document: { status: "UNKNOWN" } }, { situation: "unknown", notEligibleReason: null }],
    ["confirmada", { document: { status: "CONFIRMED" } }, { situation: "confirmed", notEligibleReason: null }],
    ["cancelamento pendente", { document: { status: "CANCELLING" } }, { situation: "confirmed", notEligibleReason: null }],
    ["rejeitada", { document: { status: "REJECTED", archivedAt: null } }, { situation: "rejected", notEligibleReason: null }],
    ["rejeitada arquivada", { document: { status: "REJECTED", archivedAt: now } },
      { situation: "to_issue", notEligibleReason: null }],
    ["cancelada", { document: { status: "CANCELLED" } }, { situation: "cancelled", notEligibleReason: null }],
  ];

  for (const [label, input, expected] of cases) {
    assert.deepEqual(classifyNfseLine({ ...eligible, ...input }, now), expected, label);
  }
});

test("T-02C0-ORDEM · precedência literal das situações agregáveis", () => {
  assert.deepEqual(NFSE_WORST_ORDER, [
    "rejected", "stuck", "unknown", "to_issue", "processing", "confirmed", "cancelled",
  ]);
});
