import assert from "node:assert/strict";
import test from "node:test";
import { projectNfseListRow } from "../src/modules/fiscal/nfse-read-list-row.js";
import type { NfseLineInput } from "../src/modules/fiscal/nfse-situation.js";

const now = new Date("2026-12-27T12:00:00Z");
const line: NfseLineInput = {
  kind: "DAILY", settled: true, isCte: false, amountCents: 1n, document: null,
};
const stuck = {
  ...line, document: { status: "PROCESSING", issuedAt: new Date("2026-12-25T12:00:00Z") },
} as const;
const unknown = { ...line, document: { status: "UNKNOWN" } } as const;

test("A14 soma elegíveis e mantém válida a nota em cancelamento", () => {
  assert.deepEqual(projectNfseListRow([
    { ...line, amountCents: 84799n, document: { status: "CONFIRMED" } },
    { ...line, amountCents: 3n, document: { status: "CANCELLING" } },
    { ...line, amountCents: 8642n, isCte: true },
  ], now), {
    worst: "confirmed", withNote: 2, confirmed: 2, withNoteAmount: "848.02",
    stuckDays: null, noNoteReason: null,
  });
});

test("A14 rejeitada prevalece sobre parada e sem confirmação", () => {
  const rejected = { ...line, document: { status: "REJECTED", archivedAt: null } } as const;
  assert.equal(projectNfseListRow([unknown, stuck, rejected], now).worst, "rejected");
});

test("A14 parada prevalece sobre sem confirmação e informa a maior espera", () => {
  const older = { ...stuck, document: { ...stuck.document, issuedAt: new Date("2026-12-22T11:00:00Z") } };
  const row = projectNfseListRow([unknown, older, stuck], now);
  assert.equal(row.worst, "stuck");
  assert.equal(row.stuckDays, 5);
  assert.equal(projectNfseListRow([line, unknown], now).worst, "unknown");
});

test("A14 distingue ausência de quitação de quitação sem elegibilidade", () => {
  const unpaid = { ...line, settled: false };
  const empty = {
    worst: null, withNote: 0, confirmed: 0, withNoteAmount: "0.00",
    stuckDays: null, noNoteReason: "no_settled_charges",
  };
  assert.deepEqual(projectNfseListRow([], now), empty);
  assert.deepEqual(projectNfseListRow([unpaid], now), empty);
  assert.deepEqual(projectNfseListRow([unpaid, { ...line, kind: "ADJUSTMENT" }], now), {
    ...empty, noNoteReason: "no_eligible_charges",
  });
});
