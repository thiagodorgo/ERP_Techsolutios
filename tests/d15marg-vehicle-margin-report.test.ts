// d15marg · etapa 5 · relatório de recebido por fora — unidade (sem banco). Cobre: agrupamento por mês/pátio,
// estimativa com percentual vigente (half-up), estimativa VAZIA sem percentual, e "charged: false" sempre.

import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createVehicleMarginReportRepository } from "../src/modules/impound-payments/vehicle-margin-report.prisma.js";

import {
  buildVehicleMarginReport,
  type VehicleMarginReportRate,
  type VehicleMarginSettlementRow,
} from "../src/modules/impound-payments/vehicle-margin-report.service.js";

const rate: VehicleMarginReportRate = { rateId: "rate-a", version: 3, ratePercent: "2.500000" };
const noRate: VehicleMarginReportRate = { rateId: null, version: null, ratePercent: null };

test("T-GFIMPROV-SERVIDOR · totais monetários por pátio e competência vêm do servidor", () => {
  const report = buildVehicleMarginReport([
    settlement("2026-01-05", "yard-1", 10000),
    settlement("2026-01-10", "yard-2", 5000),
    settlement("2026-02-01", "yard-1", 3000),
  ], paidAt => paidAt.getUTCMonth() === 0 ? rate : noRate);
  const totals = (month: string | null, yardId: string | null) =>
    report.scopeTotals?.find(row => row.month === month && row.yardId === yardId);

  assert.deepEqual(totals(null, null), {
    month: null, yardId: null, receivedCents: 18000, estimatedMarginCents: null,
  });
  assert.deepEqual(totals("2026-01", null), {
    month: "2026-01", yardId: null, receivedCents: 15000, estimatedMarginCents: 375,
  });
  assert.deepEqual(totals(null, "yard-1"), {
    month: null, yardId: "yard-1", receivedCents: 13000, estimatedMarginCents: null,
  });
  assert.deepEqual(totals("2026-01", "yard-2"), {
    month: "2026-01", yardId: "yard-2", receivedCents: 5000, estimatedMarginCents: 125,
  });
  assert.deepEqual(totals("2026-02", "yard-1"), {
    month: "2026-02", yardId: "yard-1", receivedCents: 3000, estimatedMarginCents: null,
  });
  assert.deepEqual(buildVehicleMarginReport([], () => noRate).scopeTotals, [
    { month: null, yardId: null, receivedCents: 0, estimatedMarginCents: 0 },
  ]);
  const withoutYard = buildVehicleMarginReport([
    { ...settlement("2026-01-05", "yard-1", 10000), yardId: null },
  ], () => rate);
  assert.deepEqual(withoutYard.scopeTotals, [
    { month: null, yardId: null, receivedCents: 10000, estimatedMarginCents: 250 },
    { month: "2026-01", yardId: null, receivedCents: 10000, estimatedMarginCents: 250 },
  ]);
});

function settlement(monthDay: string, yardId: string, amountCents: number, paymentMethod = "cash"): VehicleMarginSettlementRow {
  return { paidAt: new Date(`${monthDay}T12:00:00Z`), amountCents, yardId, paymentMethod };
}

test("T-5 · agrupa por empresa–pátio–mês e soma quantidade e valor recebido", () => {
  const report = buildVehicleMarginReport([
    settlement("2026-01-05", "yard-1", 10000),
    settlement("2026-01-10", "yard-1", 5000, "pix"),
    settlement("2026-01-12", "yard-2", 2000),
    settlement("2026-02-01", "yard-1", 3000),
  ], () => rate);

  assert.deepEqual(report.rows.map((r) => [r.month, r.yardId, r.count, r.receivedCents]), [
    ["2026-01", "yard-1", 2, 15000],
    ["2026-01", "yard-2", 1, 2000],
    ["2026-02", "yard-1", 1, 3000],
  ]);
  assert.equal(report.totalCount, 4);
  assert.equal(report.totalReceivedCents, 20000);
});

test("T-5 · margem estimada com percentual vigente na data (half-up), marcada não cobrada", () => {
  const report = buildVehicleMarginReport([
    settlement("2026-01-05", "yard-1", 10000), // 2,5% → 250
    settlement("2026-01-06", "yard-1", 1),     // 2,5% de 1 centavo → 0,025 → 0
    settlement("2026-01-07", "yard-1", 335),   // 2,5% de 335 = 8,375 → 8
  ], () => rate);

  const row = report.rows.find((r) => r.yardId === "yard-1")!;
  assert.equal(row.count, 3);
  assert.equal(row.estimatedMarginCents, 250 + 0 + 8);
  assert.equal(row.rateId, "rate-a");
  assert.equal(row.rateVersion, 3);
  assert.equal(row.charged, false, "por fora nunca é cobrado");
});

test("T-5 · sem percentual vigente a estimativa é VAZIA (nunca inventa centavos)", () => {
  const report = buildVehicleMarginReport([
    settlement("2026-01-05", "yard-1", 10000),
  ], () => noRate);

  assert.equal(report.rows[0].estimatedMarginCents, null);
  assert.equal(report.rows[0].rateId, null);
  assert.equal(report.totalEstimatedMarginCents, null, "total vazio sem percentual");
});

test("T-5 · percentual ausente num único pagamento do grupo invalida a estimativa do grupo", () => {
  const report = buildVehicleMarginReport([
    settlement("2026-01-05", "yard-1", 10000),
    settlement("2026-01-20", "yard-1", 5000),
  ], (paidAt) => (paidAt.getUTCDate() === 5 ? rate : noRate));

  const row = report.rows.find((r) => r.yardId === "yard-1")!;
  assert.equal(row.count, 2);
  assert.equal(row.estimatedMarginCents, null, "grupo sem percentual em todos os pagamentos = vazio");
});
test("T-MARGEM-TAXA-ARQUIVADA conserva a taxa historica e usa a nova a partir da ativacao", async () => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const cutover = new Date("2026-02-01T12:00:00Z");
  const previous = {
    id: "old", tenant_id: tenantId, version: 1, status: "ACTIVE" as const,
    rate_percent: { toFixed: () => "2.500000" },
    effective_from: new Date("2026-01-01T12:00:00Z"), effective_to: null,
    contract_approved_at: new Date("2026-01-01T11:00:00Z"),
  };
  type RateRow = Omit<typeof previous, "status" | "effective_to"> & {
    status: "ACTIVE" | "ARCHIVED" | "DRAFT";
    effective_to: Date | null;
  };
  let rates: RateRow[] = [previous];
  const oldPayment = {
    paid_at: new Date(cutover.getTime() - 1), amount: { toFixed: () => "100.00" },
    payment_method: "counter_received", process: { yard_id: "yard-1" },
  };
  let payments = [oldPayment];
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [],
    platformPayoutShareRate: {
      findMany: async ({ where }: Prisma.PlatformPayoutShareRateFindManyArgs) => {
        const status = where?.status;
        return rates.filter(row => row.tenant_id === where?.tenant_id && (
          typeof status === "string" ? row.status === status : Array.isArray(status?.in) && status.in.includes(row.status)
        ));
      },
    },
    impoundManualSettlement: { findMany: async () => payments },
  };
  const client = { $transaction: async (run: (db: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;
  const report = createVehicleMarginReportRepository(client);
  const before = await report.read(tenantId);
  rates = [
    { ...previous, status: "ARCHIVED", effective_to: cutover },
    { ...previous, id: "new", version: 2, rate_percent: { toFixed: () => "5.000000" }, effective_from: cutover },
    { ...previous, id: "draft", version: 3, status: "DRAFT" },
  ];
  payments = [oldPayment, { ...oldPayment, paid_at: cutover, process: { yard_id: "yard-2" } }];
  const after = await report.read(tenantId);

  assert.equal(before.totalEstimatedMarginCents, 250);
  assert.deepEqual(after.rows.map(row => [row.rateId, row.receivedCents, row.estimatedMarginCents, row.charged]), [
    ["old", 10000, 250, false],
    ["new", 10000, 500, false],
  ]);
  assert.equal(after.totalEstimatedMarginCents, 750);
});

test("T-MARGEM-ESTORNADO: recebimento de balcão estornado não conta na margem nem no total", async () => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const paidAt = new Date("2026-02-01T12:00:00Z");
  const row = (amount: string, reversal: { readonly id: string } | null) => ({
    paid_at: paidAt, amount: { toFixed: () => amount }, payment_method: "counter_received",
    process: { yard_id: "yard-1", yard: { name: "Pátio 1" } }, reversal,
  });
  const stored = [row("100.00", null), row("350.00", { id: "estorno" })];
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [],
    platformPayoutShareRate: { findMany: async () => [] },
    impoundManualSettlement: {
      findMany: async ({ where }: Prisma.ImpoundManualSettlementFindManyArgs) => {
        const onlyOpen = (where?.reversal as { is?: unknown } | undefined)?.is === null;
        return stored.filter((item) => !onlyOpen || item.reversal === null);
      },
    },
  };
  const client = { $transaction: async (run: (db: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;
  const report = await createVehicleMarginReportRepository(client).read(tenantId);
  assert.equal(report.totalCount, 1);
  assert.equal(report.totalReceivedCents, 10_000);
});

test("T-MARGEM-MES-MISTO conserva a soma sem atribuir uma taxa unica ao mes", () => {
  const report = buildVehicleMarginReport([
    settlement("2026-01-05", "yard-1", 10000),
    settlement("2026-01-10", "yard-1", 10000),
    settlement("2026-01-20", "yard-1", 10000),
  ], paidAt => {
    switch (paidAt.getUTCDate()) {
      case 5: return rate;
      case 10: return { rateId: "rate-b", version: 4, ratePercent: "5.000000" };
      default: return { rateId: "rate-c", version: 5, ratePercent: "7.500000" };
    }
  });

  assert.deepEqual(report.rows.map(row => [row.estimatedMarginCents, row.rateId, row.rateVersion]), [
    [1500, null, null],
  ]);
});
