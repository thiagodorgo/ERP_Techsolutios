import assert from "node:assert/strict";
import test from "node:test";
import type { LegacyReconciliationResult, Prisma } from "@prisma/client";

import type { CutoverOrigins } from "../src/modules/legacy-import/cutover-origins.js";
import { createCutoverReadinessVerifier } from "../src/modules/legacy-import/cutover-gates.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { saveLegacyReconciliationTx } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationReport } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

const tenantId = "tenant-synthetic";
const snapshot = syntheticReconciliationSnapshot();
const v1 = reconcileLegacySnapshot(snapshot);
const v2Snapshot = {
  ...snapshot,
  geography: [{ sourceTable: "cidades", sourceKey: "city-1", field: "cid_nome", sourceValue: "A", targetValue: "B" }],
};
const blockedV2 = reconcileLegacySnapshot(v2Snapshot);
const readyV2 = reconcileLegacySnapshot({ ...snapshot, geography: [] });
const conflictingV1 = reconcileLegacySnapshot({ ...snapshot, parity: [{ reportCode: "legacy-total", sourceCents: "1000", targetCents: "2000" }] });
const unknown = { ...v1, version: "legacy_reconciliation@99" } as unknown as LegacyReconciliationReport;

function prismaWriter() {
  const rows = new Map<string, LegacyReconciliationResult>();
  const tx = {
    $queryRaw: async () => [],
    legacyImportBatch: { findFirst: async () => ({ id: snapshot.batchId }) },
    legacyReconciliationResult: {
      findFirst: async ({ where }: Prisma.LegacyReconciliationResultFindFirstArgs) => {
        const version = where?.report_version;
        const hash = where?.integrity_sha256;
        return [...rows.values()].find((row) =>
          (typeof version === "string" ? row.report_version === version :
            !(Array.isArray(version?.notIn) && version.notIn.includes(row.report_version))) &&
          (typeof hash === "object" && hash?.not ? row.integrity_sha256 !== hash.not : true));
      },
      deleteMany: async ({ where }: Prisma.LegacyReconciliationResultDeleteManyArgs) => {
        const version = where?.report_version;
        for (const [key, row] of rows) {
          if (typeof version === "object" && version.not !== row.report_version) rows.delete(key);
        }
      },
      upsert: async ({ create, update }: Prisma.LegacyReconciliationResultUpsertArgs) => {
        const key = `${create.report_version}/${create.dimension}`;
        const existing = rows.get(key);
        if (existing && Object.keys(update).length === 0) return existing;
        rows.set(key, {
          ...create, ...existing, ...(existing && update), updated_at: new Date(rows.size),
        } as LegacyReconciliationResult);
      },
    },
  } as unknown as Prisma.TransactionClient;
  return {
    save: (tenant: string, actor: string | null, report: LegacyReconciliationReport) => saveLegacyReconciliationTx(tx, tenant, actor, report),
    list: async () => [...rows.values()],
  };
}

const actor = {
  tenantId, userId: "user-synthetic", roles: [], explicitPermissions: true,
  permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const,
};
const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

for (const [first, second] of [[v1, blockedV2], [blockedV2, v1]] as const) {
  test(`Prisma: ${second.version} depois de ${first.version} preserva as duas conferências`, async () => {
    const repository = prismaWriter();
    await repository.save(tenantId, null, first);
    const original = await repository.list();
    await repository.save(tenantId, null, second);
    const rows = await repository.list();
    assert.equal(rows.length, 11);
    assert.deepEqual(rows.filter((row) => row.report_version === first.version), original);
    assert.deepEqual(rows.filter((row) => row.dimension === "geography").map((row) => row.report_version), [blockedV2.version]);

    const service = new LegacyReconciliationService(repository, scopes);
    const lot = await service.get(actor, snapshot.batchId);
    assert.equal(lot.status, "blocked");
    assert.deepEqual(lot.reports?.map(({ version, status }) => [version, status]), [[v1.version, "ready"], [blockedV2.version, "blocked"]]);
    const onlyV1 = await service.get(actor, snapshot.batchId, v1.version);
    assert.equal(onlyV1.status, "ready");
    assert.equal(Object.hasOwn(onlyV1.dimensions, "geography"), false);
    const onlyV2 = await service.get(actor, snapshot.batchId, blockedV2.version);
    assert.equal(onlyV2.status, "blocked");
    assert.equal(Object.hasOwn(onlyV2.dimensions, "geography"), true);
  });
}

test("Prisma: rejeita versão desconhecida antes de gravar", async () => {
  const repository = prismaWriter();
  await assert.rejects(repository.save(tenantId, null, unknown), /reconciliation_version_mismatch/);
  assert.deepEqual(await repository.list(), []);
});

test("Prisma: repetição idêntica não duplica e origem divergente da mesma versão é recusada", async () => {
  const repository = prismaWriter();
  await repository.save(tenantId, null, v1);
  const original = await repository.list();
  await repository.save(tenantId, null, v1);
  assert.deepEqual(await repository.list(), original);
  await assert.rejects(repository.save(tenantId, null, conflictingV1), /reconciliation_integrity_mismatch/);
  assert.deepEqual(await repository.list(), original);
});

test("GET: duas versões prontas liberam o lote e versão desconhecida é recusada", async () => {
  const repository = prismaWriter();
  await repository.save(tenantId, null, readyV2);
  await repository.save(tenantId, null, v1);
  const service = new LegacyReconciliationService(repository, scopes);
  assert.equal((await service.get(actor, snapshot.batchId)).status, "ready");
  await assert.rejects(service.get(actor, snapshot.batchId, unknown.version), { reason: "invalid_report_version" });
});

test("virada: a conferência de geografia bloqueada impede a virada em qualquer ordem", async () => {
  const identity = {
    batch_ref: snapshot.batchId,
    snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1",
  };
  const primary = { ...snapshot, tables: [{ ...snapshot.tables[0]!, preservedKeys: ["row-1", "row-2"], heldKeys: [] }] };
  const readyGeography = { ...primary, geography: [] };
  const blockedGeography = { ...primary, geography: v2Snapshot.geography, money: [], fiscal: [] };
  const verify = (reconciliation: readonly [typeof primary, typeof primary]) =>
    createCutoverReadinessVerifier(async () => ({ identity, reconciliation } satisfies CutoverOrigins))({ stage: "T-7" });
  assert.equal((await verify([primary, readyGeography])).gates.gate_05.passed, true);
  for (const pair of [[primary, blockedGeography], [blockedGeography, primary]] as const) {
    const result = await verify(pair);
    assert.equal(result.gates.gate_03.passed, true);
    assert.equal(result.gates.gate_04.passed, true);
    assert.equal(result.gates.gate_05.passed, false);
  }
});

test("gate_05 exige tabelas de cada versão em qualquer ordem", async () => {
  const identity = {
    batch_ref: snapshot.batchId,
    snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1",
  };
  const withoutTables = { ...snapshot, geography: [], tables: [] };
  const passed = async (reconciliation: NonNullable<CutoverOrigins["reconciliation"]>) => {
    const verify = createCutoverReadinessVerifier(async () => ({ identity, reconciliation }));
    return (await verify({ stage: "T-7" })).gates.gate_05.passed;
  };

  assert.deepEqual({
    "@1": await passed(snapshot),
    "@2 sem tabelas": await passed(withoutTables),
    "[@1, @2 sem tabelas]": await passed([snapshot, withoutTables]),
    "[@2 sem tabelas, @1]": await passed([withoutTables, snapshot]),
    // O motor só emite @1 e @2. A terceira entrada repete @1.
    "[@1, @2 sem tabelas, @1]": await passed([snapshot, withoutTables, snapshot]),
    "lista vazia": await passed([]),
  }, {
    "@1": true,
    "@2 sem tabelas": false,
    "[@1, @2 sem tabelas]": false,
    "[@2 sem tabelas, @1]": false,
    "[@1, @2 sem tabelas, @1]": false,
    "lista vazia": false,
  });
});

test("GET: uma @1 bloqueada continua bloqueando quando a @2 pronta é a última gravação", async () => {
  const repository = prismaWriter();
  await repository.save(tenantId, null, conflictingV1);
  await repository.save(tenantId, null, readyV2);
  const service = new LegacyReconciliationService(repository, scopes);
  assert.equal((await service.get(actor, snapshot.batchId)).status, "blocked");
});

test("memória preserva as duas versões no mesmo lote nas duas ordens e aplica a mesma regra de repetição", async () => {
  for (const [first, second] of [[v1, blockedV2], [blockedV2, v1]] as const) {
    const repository = new InMemoryLegacyReconciliationRepository();
    await repository.save(tenantId, null, first);
    const original = await repository.list(tenantId, snapshot.batchId);
    await repository.save(tenantId, null, second);
    await repository.save(tenantId, null, second);
    await assert.rejects(repository.save(tenantId, null, conflictingV1), /reconciliation_integrity_mismatch/);
    await assert.rejects(repository.save(tenantId, null, unknown), /reconciliation_version_mismatch/);

    const rows = await repository.list(tenantId, snapshot.batchId);
    assert.equal(rows.length, 11);
    assert.deepEqual(rows.filter((row) => row.report_version === first.version), original);
    assert.deepEqual(rows.filter((row) => row.dimension === "geography").map((row) => row.report_version), [blockedV2.version]);
    const service = new LegacyReconciliationService(repository, scopes);
    const lot = await service.get(actor, snapshot.batchId);
    assert.equal(lot.status, "blocked");
    assert.deepEqual(lot.reports?.map(({ version, status }) => [version, status]), [[v1.version, "ready"], [blockedV2.version, "blocked"]]);
  }
});

test("GET mantém M10 disponível e inclui seu impedimento na situação do lote", async () => {
  const repository = prismaWriter();
  await repository.save(tenantId, null, v1);
  await repository.save(tenantId, null, readyV2);
  const rows = await repository.list();
  const m10 = { ...rows[0]!, report_version: "m10_parity@1", integrity_sha256: "m10-hash" };
  const service = new LegacyReconciliationService({
    ...repository,
    list: async () => [
      ...rows, { ...m10, dimension: "map_integrity", status: "ok" },
      { ...m10, dimension: "field_parity", status: "blocked" },
    ],
  }, scopes);
  const lot = await service.get(actor, snapshot.batchId);
  assert.equal(lot.status, "blocked");
  assert.deepEqual(lot.reports?.map(({ version, status }) => [version, status]), [
    [v1.version, "ready"], [readyV2.version, "ready"], ["m10_parity@1", "blocked"],
  ]);
  assert.equal((await service.get(actor, snapshot.batchId, "m10_parity@1")).status, "blocked");
});
