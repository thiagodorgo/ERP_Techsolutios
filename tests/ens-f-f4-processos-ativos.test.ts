import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import * as types from "../src/modules/patios-dashboard/patios-dashboard.types.js";
import { toPatiosDashboardSummaryDto } from "../src/modules/patios-dashboard/patios-dashboard.dto.js";

// C-28 — processo encerrado não é processo ativo.
test("C-28: ativos são todas as fases menos a encerrada, e o resumo entrega o número", () => {
  const processesByPhase = { RECEPTION: 1, CUSTODY: 2, RELEASE: 3, AUCTION: 4, CLOSED: 50 };
  assert.equal(types.countActiveProcesses(processesByPhase), 10);
  const dto = toPatiosDashboardSummaryDto({
    occupancy: [], totalProcesses: 60, activeProcesses: 10, processesByPhase, overdueNotifications: 0, releaseQueueDepth: 0, openLots: 0,
    auctionRevenue: { currentMonthTotal: "0.00", grandTotal: "0.00", byBeneficiary: [] }, deadlineAlerts: [],
  });
  assert.deepEqual([dto.totalProcesses, dto.activeProcesses], [60, 10]);
});

test("C-28: memória e banco usam a mesma definição", () => {
  for (const file of ["patios-dashboard.repository.ts", "patios-dashboard-prisma.repository.ts"]) {
    const source = readFileSync(new URL(`../src/modules/patios-dashboard/${file}`, import.meta.url), "utf8");
    assert.match(source, /activeProcesses: countActiveProcesses\(processesByPhase\)/, file);
  }
});
