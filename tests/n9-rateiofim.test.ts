import assert from "node:assert/strict";
import test from "node:test";

import {
  CloudCostAllocationService,
  InMemoryCloudCostAllocationRepository,
} from "../src/modules/cloud-cost-allocation/index.js";

const periodStart = new Date("2026-06-01T00:00:00.000Z");
const periodEnd = new Date("2026-06-30T23:59:59.999Z");
const period = { periodStart, periodEnd };
const afterEnd = new Date(periodEnd.getTime() + 1);

function setup() {
  const repository = new InMemoryCloudCostAllocationRepository();
  const importId = "import-rateiofim";
  repository.seed({
    tenants: [
      { id: "tenant-a", name: "Tenant A", slug: "tenant-a" },
      { id: "tenant-b", name: "Tenant B", slug: "tenant-b" },
    ],
    imports: [{
      id: importId, provider: "aws", sourceType: "manual_csv", status: "completed",
      ...period, importedAt: periodEnd, rowCount: 1, totalUnblendedCost: 10.04,
      currency: "USD", metadata: {}, createdAt: periodStart, updatedAt: periodEnd,
    }],
    costLineItems: [{
      id: "s3-rateiofim", importId, provider: "aws",
      billingPeriodStart: periodStart, billingPeriodEnd: periodEnd,
      serviceCode: "AmazonS3", usageType: "TimedStorage-ByteHrs", unblendedCost: 10.04,
      currency: "USD", rawLineHash: "s3-rateiofim", metadata: {}, createdAt: periodStart,
    }],
  });
  const service = new CloudCostAllocationService(repository);
  const file = { model: "attachments", createdAt: periodStart } as const;

  function seedAttachments(deletedAt?: Date) {
    repository.seed({
      attachments: [
        { ...file, tenantId: "tenant-a", sizeBytes: 3_000, deletedAt },
        { ...file, tenantId: "tenant-a", sizeBytes: 1_000 },
        { ...file, tenantId: "tenant-b", sizeBytes: 2_000 },
      ],
    });
  }

  async function amounts(runId: string) {
    const allocations = await service.listTenantAllocations(runId);
    return Object.fromEntries(allocations.map((row) => [
      row.tenantId,
      { bytes: row.allocationBasisQuantity, cents: Math.round(row.allocatedCost * 100) },
    ]));
  }

  return { service, seedAttachments, amounts };
}

test("T-N9-1 · exclusão após o fim preserva base e centavos ao refazer o rateio", async () => {
  const { service, seedAttachments, amounts } = setup();
  seedAttachments();
  const run = await service.allocateCostsForPeriod(period);
  const before = await amounts(run.id);
  assert.deepEqual(before, {
    "tenant-a": { bytes: 4_000, cents: 669 },
    "tenant-b": { bytes: 2_000, cents: 335 },
  });

  seedAttachments(afterEnd);
  await service.executeAllocationRun(run.id);
  assert.deepEqual(await amounts(run.id), before);
});

for (const [name, deletedAt] of [
  ["T-N9-2 · arquivo apagado dentro do período fica fora do rateio", new Date("2026-06-15T00:00:00.000Z")],
  ["T-N9-3 · arquivo apagado exatamente no fim fica fora do rateio", periodEnd],
] as const) {
  test(name, async () => {
    const { service, seedAttachments, amounts } = setup();
    seedAttachments(deletedAt);
    const run = await service.allocateCostsForPeriod(period);
    assert.deepEqual(await amounts(run.id), {
      "tenant-a": { bytes: 1_000, cents: 335 },
      "tenant-b": { bytes: 2_000, cents: 669 },
    });
  });
}
