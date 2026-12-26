import assert from "node:assert/strict";
import test from "node:test";

import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";

const issues = [
  { id: "1", tenant_id: "a", import_batch_id: "b1", issue_code: "DATE_IMPOSSIBLE", state: "open" },
  { id: "2", tenant_id: "a", import_batch_id: "b1", issue_code: "DATE_IMPOSSIBLE", state: "open" },
  { id: "3", tenant_id: "a", import_batch_id: "b1", issue_code: "TEST_ROW", state: "resolved" },
  { id: "4", tenant_id: "a", import_batch_id: "b2", issue_code: "TEST_ROW", state: "open" },
  { id: "5", tenant_id: "b", import_batch_id: "b3", issue_code: "TEST_ROW", state: "open" },
];
const maps = [
  { tenant_id: "a", import_batch_id: "b1", target_model: "ImpoundProcess", target_id: "p1" },
  { tenant_id: "a", import_batch_id: "b1", target_model: "ImpoundProcess", target_id: "p1" },
  { tenant_id: "a", import_batch_id: "b1", target_model: "ImpoundProcess", target_id: "p2" },
  { tenant_id: "a", import_batch_id: "b2", target_model: "ImpoundProcess", target_id: "p3" },
  { tenant_id: "b", import_batch_id: "b3", target_model: "ImpoundProcess", target_id: "p4" },
  { tenant_id: "a", import_batch_id: "b1", target_model: "Other", target_id: "p5" },
];
const processes = [
  { id: "p1", tenant_id: "a", vehicle_unidentified: true },
  { id: "p2", tenant_id: "a", vehicle_unidentified: false },
  { id: "p3", tenant_id: "a", vehicle_unidentified: true },
  { id: "p4", tenant_id: "b", vehicle_unidentified: true },
  { id: "p5", tenant_id: "a", vehicle_unidentified: true },
];

function matches(row: Record<string, unknown>, where: Record<string, unknown>) {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function memoryPrisma() {
  const tx = {
    $executeRaw: async () => 1,
    legacyImportIssue: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => issues.filter((issue) => matches(issue, where)),
      groupBy: async ({ where }: { where: Record<string, unknown> }) => {
        const counts = new Map<string, number>();
        for (const issue of issues.filter((row) => matches(row, where))) {
          counts.set(issue.issue_code, (counts.get(issue.issue_code) ?? 0) + 1);
        }
        return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([issue_code, count]) => ({ issue_code, _count: { _all: count } }));
      },
    },
    legacyRecordMap: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => maps.filter((map) => matches(map, where)),
    },
    impoundProcess: {
      count: async ({ where }: { where: { tenant_id: string; vehicle_unidentified: boolean; id: { in: string[] } } }) =>
        processes.filter((p) => p.tenant_id === where.tenant_id && p.vehicle_unidentified === where.vehicle_unidentified && where.id.in.includes(p.id)).length,
    },
  };
  return { $transaction: async (fn: (transaction: typeof tx) => unknown) => fn(tx) };
}

test("F5 Prisma: mesma seleção da lista, agrupamento e processos únicos por carga", async () => {
  const repo = new PrismaLegacyImportIssueRepository(memoryPrisma() as never);
  assert.deepEqual(await repo.summary("a", {}), {
    total: 4,
    byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 2 }, { issueCode: "TEST_ROW", count: 2 }],
    unidentifiedVehicles: 2,
  });
  for (const [filters, ids, expected] of [
    [{ batchId: "b1" }, ["1", "2", "3"], { total: 3, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 2 }, { issueCode: "TEST_ROW", count: 1 }], unidentifiedVehicles: 1 }],
    [{ batchId: "b1", issueCode: "DATE_IMPOSSIBLE", state: "open" }, ["1", "2"], { total: 2, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 2 }], unidentifiedVehicles: 1 }],
    [{ state: "resolved" }, ["3"], { total: 1, byCode: [{ issueCode: "TEST_ROW", count: 1 }], unidentifiedVehicles: 2 }],
    [{ batchId: "b3" }, [], { total: 0, byCode: [], unidentifiedVehicles: 0 }],
  ] as const) {
    assert.deepEqual((await repo.list("a", filters)).map((row) => row.id), ids);
    assert.deepEqual(await repo.summary("a", filters), expected);
  }
  assert.deepEqual(await repo.summary("c", {}), { total: 0, byCode: [], unidentifiedVehicles: 0 });
});

test("F5 serviço: leitura e resumo recusam as mesmas permissões ausentes", async () => {
  const repo = new PrismaLegacyImportIssueRepository(memoryPrisma() as never);
  const service = new LegacyImportIssuesService(repo);
  for (const permissions of [[], ["legacy_import:read"], ["legacy_import:read_holds"]]) {
    const actor = { tenantId: "a", userId: "u", permissions } as never;
    for (const operation of [() => service.list(actor, {}), () => service.summary(actor, {})]) {
      await assert.rejects(operation, (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 403);
    }
  }
});
