import assert from "node:assert/strict";
import test from "node:test";
import type { NfseKpiLine } from "../src/modules/fiscal/nfse-read-kpis.js";

const now = new Date("2027-01-03T12:00:00.000Z");
const yards = [
  { yardId: "yard-a", yardName: "Pátio A" },
  { yardId: "yard-b", yardName: "Pátio B" },
  { yardId: "yard-c", yardName: "Pátio C" },
];
const daily: NfseKpiLine = {
  kind: "DAILY",
  amountCents: 1n,
  isCte: false,
  settled: true,
  document: null,
  confirmedAt: null,
};

test("T-02C0-KPIS-CONTAGENS · conta notas e processos distintos por situação e inclui pátios zerados", async () => {
  const { buildNfseReadKpis } = await import("../src/modules/fiscal/nfse-read-kpis.js");
  const stuck: NfseKpiLine = {
    ...daily,
    document: { status: "PROCESSING", issuedAt: new Date("2027-01-01T12:00:00.000Z") },
  };

  const result = buildNfseReadKpis(now, yards, [
    {
      processId: "process-a",
      yardId: "yard-a",
      lines: [daily, daily, stuck, stuck, { ...daily, document: { status: "UNKNOWN" } }],
    },
    {
      processId: "process-b",
      yardId: "yard-b",
      lines: [
        daily,
        { ...daily, document: { status: "DRAFT", dispatchState: "SENT" } },
        { ...daily, document: { status: "REJECTED", archivedAt: null } },
      ],
    },
    {
      processId: "process-unsettled",
      yardId: "yard-c",
      lines: [{ ...daily, settled: false }],
    },
  ]);

  assert.deepEqual(result, {
    toIssue: { processes: 2, notes: 3 },
    processing: { processes: 1, notes: 1 },
    stuck: { processes: 1, notes: 2 },
    rejected: { processes: 1, notes: 1 },
    unknown: { processes: 1, notes: 1 },
    confirmedThisMonth: { processes: 0, notes: 0, amount: "0.00" },
    stuckByYard: [
      { yardId: "yard-a", yardName: "Pátio A", notes: 2 },
      { yardId: "yard-b", yardName: "Pátio B", notes: 0 },
      { yardId: "yard-c", yardName: "Pátio C", notes: 0 },
    ],
  });
});

test("T-02C0-KPIS-MES · soma centavos no mês civil e mantém CANCELLING entre as emitidas", async () => {
  const { buildNfseReadKpis } = await import("../src/modules/fiscal/nfse-read-kpis.js");
  const confirmed = {
    ...daily,
    document: { status: "CONFIRMED" },
    confirmedAt: new Date("2027-01-01T03:00:00.000Z"),
  } satisfies NfseKpiLine;

  const result = buildNfseReadKpis(now, yards, [
    {
      processId: "process-a",
      yardId: "yard-a",
      lines: [
        { ...confirmed, amountCents: 9_007_199_254_740_999n },
        { ...confirmed, amountCents: 10n, document: { status: "CANCELLING" } },
        { ...confirmed, confirmedAt: new Date("2027-01-01T02:59:59.999Z") },
        { ...confirmed, confirmedAt: null },
        { ...confirmed, document: { status: "CANCELLED" } },
      ],
    },
    { processId: "process-b", yardId: "yard-b", lines: [confirmed] },
  ]);

  assert.deepEqual(result.confirmedThisMonth, { processes: 2, notes: 3, amount: "90071992547410.10" });
});

test("T-02C0-KPIS-VIRADA · determina o mês atual pelo relógio de São Paulo", async () => {
  const { buildNfseReadKpis } = await import("../src/modules/fiscal/nfse-read-kpis.js");
  const beforeMidnight = new Date("2027-01-01T02:59:59.999Z");
  const result = buildNfseReadKpis(beforeMidnight, yards, [
    {
      processId: "process-a",
      yardId: "yard-a",
      lines: [{ ...daily, document: { status: "CONFIRMED" }, confirmedAt: beforeMidnight }],
    },
  ]);

  assert.deepEqual(result.confirmedThisMonth, { processes: 1, notes: 1, amount: "0.01" });
});
