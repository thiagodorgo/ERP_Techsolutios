import assert from "node:assert/strict";
import test from "node:test";

import { PrismaPatiosDashboardRepository } from "../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js";

// #783-A02: exercita o repositório Prisma, sem substituir sua implementação pela memória.
test("T-01-Prisma: a coorte usa as duas fronteiras UTC semiabertas", async () => {
  const start = new Date("2026-11-01T00:00:00.000Z");
  const endExclusive = new Date("2026-12-01T00:00:00.000Z");
  let query: unknown;
  const client = {
    impoundProcess: { findMany: async (input: unknown) => { query = input; return []; } },
    impoundRelease: { findMany: async () => [] },
    processExit: { findMany: async () => [] },
    $queryRaw: async () => [],
  };
  const result = await new PrismaPatiosDashboardRepository(client as never).getStatistics({
    tenantId: "00000110-0000-4000-8000-000000000001",
    startDate: "2026-11-01", endDate: "2026-11-30", start, endExclusive, cutoff: endExclusive,
  });
  assert.deepEqual((query as { where: { entered_at: unknown } }).where.entered_at, { gte: start, lt: endExclusive });
  assert.equal(result.periodStart, "2026-11-01");
  assert.equal(result.periodEnd, "2026-11-30");
  assert.deepEqual(result.analyticalList, []);
  assert.deepEqual(result.indicators.map(({ key, label, count, percent }) => ({ key, label, count, percent })), [
    { key: "apprehended", label: "Apreendidos", count: 0, percent: null },
    { key: "released", label: "Liberados", count: 0, percent: null },
    { key: "renajud", label: "Renajud", count: 0, percent: null },
    { key: "theft", label: "Furto/Roubo", count: 0, percent: null },
    { key: "financial_pending", label: "Pendências Financeiras", count: 0, percent: null },
  ]);
});
