import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { PrismaExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup-prisma.repository.js";

test("P1: FAILED grava custo zero em ambas as consultas e mantém timeout para conferência", async () => {
  const writes: Prisma.ExternalLookupCallUncheckedCreateInput[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ usage_date: new Date("2026-12-03T00:00:00.000Z") }],
    externalLookupCall: {
      async create({ data }: { data: Prisma.ExternalLookupCallUncheckedCreateInput }) {
        writes.push(data);
        return { id: randomUUID(), source: data.source, occurred_at: new Date() };
      },
    },
  };
  const client = { $transaction: async (action: (client: typeof tx) => unknown) => action(tx) };
  const repository = new PrismaExternalLookupRepository(client as unknown as PrismaClient);
  const input = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    processId: randomUUID(),
    source: "fake-registry",
    unitCost: "1.250000",
    currency: "BRL",
  };
  await repository.recordFailure({
    ...input, reservation: { id: randomUUID(), usageDate: "2026-12-03", remaining: 0 },
  }, "provider_unavailable");
  const vehicle = {
    ...input, lookupKind: "VEHICLE" as const,
    reservation: { id: randomUUID(), usageDate: "2026-12-03", remaining: 0 },
  };
  await repository.recordFailure(vehicle, "timeout");
  assert.deepEqual(writes.map((row) => [row.lookup_kind, row.unit_cost, row.currency, row.failure_reason]), [
    ["OWNER", "0", "BRL", "provider_unavailable"],
    ["VEHICLE", "0", "BRL", "timeout"],
  ]);
});
