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
    $queryRaw: async () => [],
    // O banco só guarda os estados do CHECK legacy_import_batches_state_chk; o finalizador grava "done".
    // O mock reproduce isso: consulta com estado que o lote não tem (p.ex. "completed") não encontra nada.
    legacyImportBatch: { findFirst: async ({ where }: { where: { tenant_id: string; id?: string; state?: string } }) =>
      where.tenant_id === "a" && where.state === "done" && (!where.id || where.id === "b1")
        ? { id: "b1", checkpoint: { m01: { projected: 2, alreadyLoaded: 5, held: 3, excluded: 1 } } } : null },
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
      groupBy: async ({ where }: { where: Record<string, unknown> }) => {
        const { target_id, ...rest } = where;
        const selected = maps.filter((map) => matches(map, rest) && (!target_id || map.target_id > (target_id as { gt: string }).gt));
        return [...new Set(selected.map((map) => map.target_id))].sort().slice(0, 5000).map((target_id) => ({ target_id }));
      },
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
    unidentifiedVehicles: 1,
    lastLoad: { batchId: "b1", processes: 7, waiting: 3, excluded: 1 },
  });
  for (const [filters, ids, expected] of [
    [{ batchId: "b1" }, ["1", "2", "3"], { total: 3, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 2 }, { issueCode: "TEST_ROW", count: 1 }], unidentifiedVehicles: 1, lastLoad: { batchId: "b1", processes: 7, waiting: 3, excluded: 1 } }],
    [{ batchId: "b1", issueCode: "DATE_IMPOSSIBLE", state: "open" }, ["1", "2"], { total: 2, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 2 }], unidentifiedVehicles: 1, lastLoad: { batchId: "b1", processes: 7, waiting: 3, excluded: 1 } }],
    [{ state: "resolved" }, ["3"], { total: 1, byCode: [{ issueCode: "TEST_ROW", count: 1 }], unidentifiedVehicles: 1, lastLoad: { batchId: "b1", processes: 7, waiting: 3, excluded: 1 } }],
    [{ batchId: "b3" }, [], { total: 0, byCode: [], unidentifiedVehicles: 0, lastLoad: null }],
  ] as const) {
    assert.deepEqual((await repo.list("a", filters)).map((row) => row.id), ids);
    assert.deepEqual(await repo.summary("a", filters), expected);
  }
  assert.deepEqual(await repo.summary("c", {}), { total: 0, byCode: [], unidentifiedVehicles: 0, lastLoad: null });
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

test("F5 lista e resumo compartilham uma transação", async () => {
  const client = memoryPrisma();
  let transactions = 0;
  let options: unknown;
  const original = client.$transaction;
  client.$transaction = async (fn, ...args: unknown[]) => { transactions++; options = args[0]; return original(fn); };
  const repo = new PrismaLegacyImportIssueRepository(client as never);
  const result = await (repo as any).listWithSummary("a", {});
  assert.equal(result.data.length, 4);
  assert.equal(result.summary.total, 4);
  assert.equal(transactions, 1);
  assert.deepEqual(options, { isolationLevel: "RepeatableRead", timeout: 60000 });
});

test("F5 contagem pagina IDs distintos e limita cada consulta", async () => {
  const ids = Array.from({ length: 10001 }, (_, i) => String(i).padStart(5, "0"));
  const sizes: number[] = [];
  const tx = {
    $executeRaw: async () => 1,
    legacyImportBatch: { findFirst: async () => ({ id: "b1", checkpoint: { m01: { projected: 1, held: 0, excluded: 0 } } }) },
    legacyImportIssue: { groupBy: async () => [] },
    legacyRecordMap: {
      findMany: async () => ids.map((target_id) => ({ target_id })),
      groupBy: async ({ where, take }: { where: { target_id?: { gt: string } }; take: number }) =>
        ids.filter((id) => !where.target_id || id > where.target_id.gt).slice(0, take).map((target_id) => ({ target_id })),
    },
    impoundProcess: { count: async ({ where }: { where: { id: { in: string[] } } }) => {
      sizes.push(where.id.in.length);
      assert.ok(where.id.in.length <= 5000);
      return where.id.in.length;
    } },
  };
  const repo = new PrismaLegacyImportIssueRepository({ $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } as never);
  assert.equal((await repo.summary("a", {})).unidentifiedVehicles, 10001);
  assert.deepEqual(sizes, [5000, 5000, 1]);
});

test("CA-13: lista restrita omite o resumo da organização", async () => {
  const repo = { listWithSummary: async () => ({ data: [], summary: { total: 42 } }), list: async () => [] };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: "yard-1" }] };
  const yards = { listYardBranches: async () => [{ yardId: "yard-1", branchId: "branch-1" }] };
  const service = new LegacyImportIssuesService(repo as never, scopes, yards);
  const actor = { tenantId: "a", userId: "u", permissions: ["legacy_import:read", "legacy_import:read_holds"] } as never;
  const result = await service.listWithSummary(actor, {});
  assert.equal(Object.hasOwn(result, "summary"), false);
});
