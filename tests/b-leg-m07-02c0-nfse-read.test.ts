import assert from "node:assert/strict";
import test from "node:test";
import type { NfseLineInput } from "../src/modules/fiscal/nfse-situation.js";

const now = new Date("2026-12-27T12:00:00.000Z");
const daily: NfseLineInput = {
  kind: "DAILY",
  amountCents: 1n,
  isCte: false,
  settled: true,
  document: null,
};
const counts = {
  none: 0,
  to_issue: 0,
  processing: 0,
  stuck: 0,
  unknown: 0,
  confirmed: 0,
  rejected: 0,
  cancelled: 0,
};

test("T-02C0-TOTAL · reconcilia os subtotais e conta cada situação sem perder centavos", async () => {
  const { buildNfseReadTotals } = await import("../src/modules/fiscal/nfse-read.service.js");
  const lines: NfseLineInput[] = [
    { ...daily, amountCents: 9_007_199_254_740_999n, document: { status: "CONFIRMED" } },
    { ...daily, amountCents: 10n },
    { ...daily, document: { status: "PROCESSING", issuedAt: new Date("2026-12-25T12:00:00.000Z") } },
    { ...daily, amountCents: 7n, isCte: true },
    { ...daily, amountCents: 5n, settled: false },
    { ...daily, amountCents: -21n, kind: "ADJUSTMENT" },
    { ...daily, amountCents: -2n },
    { ...daily, amountCents: 0n },
  ];

  assert.deepEqual(buildNfseReadTotals("90071992547409.99", now, lines), {
    settledTotal: "90071992547409.99",
    withNoteCount: 2,
    withNoteTotal: "90071992547410.00",
    withoutNoteTotal: "-0.01",
    reconciled: true,
    counts: { ...counts, none: 5, to_issue: 1, stuck: 1, confirmed: 1 },
  });
  assert.equal(buildNfseReadTotals("90071992547409.98", now, lines).reconciled, false);
});

test("T-02C0-SEM-QUITACAO · distingue ausência, diferença de um centavo e zero quitado", async () => {
  const { buildNfseReadTotals } = await import("../src/modules/fiscal/nfse-read.service.js");
  const zeroTotals = { withNoteCount: 0, withNoteTotal: "0.00", withoutNoteTotal: "0.00", counts };

  assert.deepEqual(buildNfseReadTotals(null, now, []), {
    ...zeroTotals,
    settledTotal: null,
    reconciled: false,
  });
  assert.equal(buildNfseReadTotals("0.01", now, []).reconciled, false);
  assert.deepEqual(buildNfseReadTotals("0.00", now, []), {
    ...zeroTotals,
    settledTotal: "0.00",
    reconciled: true,
  });
});

test("T-02C0-LEAD-TIME · agrupa dias civis de São Paulo e filtra o mês local", async () => {
  const { buildNfseLeadTime } = await import("../src/modules/fiscal/nfse-read.service.js");
  const confirmedAt = new Date("2027-01-01T02:30:00Z"); // 31 de dezembro, 23h30 em São Paulo
  const confirmations = [
    "2026-12-31T03:00:00Z", // 0 dias, meia-noite local
    "2026-12-31T02:59:59Z", // 1 dia, antes da meia-noite local
    "2026-12-29T15:00:00Z", // 2 dias
    "2026-12-28T15:00:00Z", // 3 dias
    "2026-12-27T15:00:00Z", // 4 dias
  ].map((releasedAt) => ({ releasedAt: new Date(releasedAt), confirmedAt }));
  confirmations.push({ releasedAt: new Date("2027-01-01T03:00:00Z"), confirmedAt: new Date("2027-01-01T03:00:00Z") });

  assert.deepEqual(buildNfseLeadTime("2026-12", confirmations), [
    { bucket: "same_day", count: 1 },
    { bucket: "one_day", count: 1 },
    { bucket: "two_days", count: 1 },
    { bucket: "three_plus", count: 2 },
  ]);
  assert.deepEqual(buildNfseLeadTime("2026-11", confirmations), [
    { bucket: "same_day", count: 0 },
    { bucket: "one_day", count: 0 },
    { bucket: "two_days", count: 0 },
    { bucket: "three_plus", count: 0 },
  ]);
});
