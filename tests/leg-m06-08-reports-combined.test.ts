import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { LegacyImportBatch } from "@prisma/client";

import { createCutoverReadinessVerifier } from "../src/modules/legacy-import/cutover-gates.js";
import type { CutoverOrigins } from "../src/modules/legacy-import/cutover-origins.js";
import { archiveLegacyM06 } from "../src/modules/legacy-import/importers/m06.import.js";
import { projectLegacyM05Presentations } from "../src/modules/legacy-import/importers/m05.presentations.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import type { LegacyHistoricalRecordInput, LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { m08Input } from "./helpers/legacy-m08-input.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";

const tenantId = "00000000-0000-4000-8000-000000000001";
const batchId = "00000000-0000-4000-8000-000000000002";
const primary = "legacy_reconciliation@1";
const auction = "legacy_reconciliation_m06@1";
const presentations = "veiculos_apresentar";
const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").split(/\r?\n/)
  .map(line => line.split(";"))
  .filter(([table, , module]) => module === "M06" && [
    "leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos",
  ].includes(table!))
  .map(([table, column]) => ({ itemId: `${table}.${column}`, description: "", usage: "" }));
const names = [presentations, ...Array.from({ length: 26 }, (_, index) => `fixture_${index}`)];
const columns = names.flatMap(table => (table === presentations
  ? LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.veiculos_apresentar.payloadFields
  : ["id"]).map(column => ({
  table, column, itemId: `${table}.${column}`, description: "", usage: "", destination: "historical_record" as const,
})));
const tables = names.map(name => ({
  name, keyColumns: [name === presentations ? "ve_id" : "id"],
  rows: name === presentations ? ["1", "2"].map(ve_id => ({
    ...Object.fromEntries(columns.filter(({ table }) => table === name).map(({ column }) => [column, null])),
    ve_id, ve_apagado: "S",
  })) : [],
}));
const auctionRow = (table: string, fields: Record<string, unknown>) => ({
  ...Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith(`${table}.`))
    .map(({ itemId }) => [itemId.split(".")[1], null])),
  ...fields,
});
const base = {
  tenantId, sourceSystem: "patio_legacy", sourceSnapshot: "combinado-sintetico", scope: "archive",
  extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1",
  sourceOrganizationMapVersion: "unmapped", sourceOrganizationMap: {},
  columns, tables, manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
} satisfies RunLegacyImportInput;
const m06Projection = {
  inventory,
  rows: {
    leilao_nome: [auctionRow("leilao_nome", { le_id: "1", le_data: "2026-01-02" })],
    leilao_veiculos: [auctionRow("leilao_veiculos", { lv_id: "1", lv_id_leilao: "1", lv_id_veic: "9" })],
    leilao_classificacao: [auctionRow("leilao_classificacao", { lc_id: "1" })],
  },
};
const combined = { ...base, m05PresentationsProjection: {}, m06Projection };
const actor = { tenantId, userId: "00000000-0000-4000-8000-000000000003", roles: [], explicitPermissions: true, permissions: [] } as const;

function harness(interruption?: "between" | "after-m06" | "missing-m06" | "shared-version") {
  const rows = new InMemoryLegacyReconciliationRepository();
  const writer = new LegacyReconciliationService(rows);
  const snapshots = new Map<string, LegacyReconciliationSnapshot>();
  const archived = new Map<string, LegacyHistoricalRecordInput>();
  const observedLotHold: number[] = [];
  let processMapped = false;
  let interrupt = interruption;
  let batch = {
    id: batchId, tenant_id: tenantId, source_snapshot: base.sourceSnapshot, extractor_version: base.extractorVersion,
    transformer_version: base.transformerVersion, dictionary_version: base.dictionaryVersion, scope: base.scope, target_yard_legacy_id: null,
    source_organization_map_version: "unmapped", state: "planned", checkpoint: null, operator_id: actor.userId,
    rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
  } as LegacyImportBatch;
  const lease = { batchId, generation: 1n, ownerToken: "synthetic" };
  const recordSnapshot = async (tenant: string, user: string | null, snapshot: LegacyReconciliationSnapshot) => {
    const report = await writer.generate(tenant, user, snapshot);
    snapshots.set(report.version, snapshot);
    return report;
  };
  const update: LegacyImportRepository["resumeBatch"] = async (_tenant, _id, input) => {
    batch = {
      ...batch, state: input.state, checkpoint: structuredClone(input.checkpoint) as LegacyImportBatch["checkpoint"],
      rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten, rows_held: input.counters.rowsHeld,
      rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
    };
    return batch;
  };
  const repo = {
    m06Reconciliation: Object.assign(new LegacyReconciliationService(rows), { generate: async (tenant: string, user: string | null, snapshot: LegacyReconciliationSnapshot) => {
      if (interrupt === "between") {
        interrupt = undefined;
        throw new Error("queda entre relatórios");
      }
      if (interrupt === "missing-m06") {
        interrupt = undefined;
        return new LegacyReconciliationService(new InMemoryLegacyReconciliationRepository()).generate(tenant, user, snapshot);
      }
      const report = await recordSnapshot(tenant, user, interrupt === "shared-version"
        ? { ...snapshot, reportVersion: undefined }
        : snapshot);
      if (interrupt === "after-m06") {
        interrupt = undefined;
        throw new Error("queda depois do M06");
      }
      return report;
    } }),
    createBatchAndAcquireLease: async () => ({ batch, lease }),
    acquireLeaseForBatch: async () => lease,
    findBatch: async () => batch,
    countOpenBlockingIssues: async () => 0,
    commitTable: async (_tenant, input) => {
      for (const record of input.records) archived.set(`${record.sourceTable}:${record.sourceKey}`, record);
      batch = {
        ...batch,
        checkpoint: {
          ...batch.checkpoint as object,
          ...(input.m05PresentationDigest ? { m05PresentationDigest: input.m05PresentationDigest } : {}),
          nextTableIndex: input.nextTableIndex,
        },
        rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten,
        rows_held: input.counters.rowsHeld, rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
      };
      return { batch, records: [] };
    },
    resumeBatch: update,
    finishBatchAndReleaseLease: update,
    failBatchAndReleaseLease: async () => { batch = { ...batch, state: "failed" }; },
    projectM06Archive: async (_tenant, input) => {
      const result = await archiveLegacyM06(input, {
        archive: async () => true, hold: async () => {},
        hasMap: async (table, key) => (table === "veiculos" && processMapped && key === "9") || table === "leilao_nome",
      });
      observedLotHold.push(result.reconciliation.tables.find(table => table.sourceTable === "m06:leilao_veiculos:espera")!.heldKeys.length);
      return result;
    },
    projectM05Presentations: async (tenant, input) => {
      const counters = await projectLegacyM05Presentations({
        ...input, records: input.sourceRecords.map(source => {
          const record = archived.get(`${presentations}:${source.sourceKey}`)!;
          assert.equal(source.integritySha256, record.integritySha256);
          return { id: record.sourceKey, sourceKey: record.sourceKey, payloadHash: record.integritySha256, payload: record.payload };
        }),
      }, {
        findExistingProjection: async () => null, resolveCandidates: async () => [],
        persist: async () => { throw new Error("a apresentação histórica não gera obrigação"); },
        hold: async issue => { throw new Error(issue.issueCode); },
      });
      if (input.saveReconciliation !== false) {
        await recordSnapshot(tenant, null, { batchId, tables: counters.tables, money: [], fiscal: [], media: [], parity: [] });
      }
      return counters;
    },
    readTenantModules: async () => ["patios"],
    projectM08People: async () => ({
      rowsRead: 0, archived: 0, held: 0, structureOnly: 0, counters: { total: 0, written: 0, held: 0, skipped: 0 },
      partiesCreated: 0, partiesReused: 0, documents: 0, contacts: 0, kinds: 0, roles: 0, bankAccountHolds: 0,
      autoMerges: 0, suggestions: 0, byOrganization: {}, awaitingOwnerDecision: 0, deletedInSource: {},
    }),
    projectM01Processes: async (_tenant, _input, _lease, onPlan) => {
      processMapped = true;
      onPlan?.({ steps: [], holds: new Map() });
      return { total: 0, projected: 0, held: 0, alreadyLoaded: 0, excluded: 0, pendingByReason: {}, excludedByReason: {}, noticesByReason: {} };
    },
    linkM08ProcessRoles: async () => ({ linked: 0, countedByReason: {} }),
  } satisfies Partial<LegacyImportRepository>;
  return { runner: new LegacyImportBatchRunner(repo as LegacyImportRepository, () => "2026-02-01"),
    rows, snapshots, observedLotHold, batch: () => batch };
}

async function sourceCounts(world: ReturnType<typeof harness>) {
  const saved = await world.rows.list(tenantId, batchId);
  return Object.fromEntries(saved.filter(row => row.dimension === "counts").map(row => {
    const { data } = row.result as { data: { tables: { sourceCount: number }[] } };
    return [row.report_version, data.tables.reduce((sum, table) => sum + table.sourceCount, 0)];
  }));
}

async function readiness(world: ReturnType<typeof harness>) {
  const { expectedReconciliationVersions } = world.batch().checkpoint as Pick<CutoverOrigins, "expectedReconciliationVersions">;
  return createCutoverReadinessVerifier(async () => ({
    identity: {
      batch_ref: batchId, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
      approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1",
    },
    expectedReconciliationVersions,
    reconciliation: JSON.parse(JSON.stringify([...world.snapshots.values()])),
  }))({ stage: "T-7" });
}

test("T-M0608-JUNTO preserva @1 em cada execução isolada, inclusive quando M05 não pede relatório", async () => {
  for (const [input, expectedCount] of [
    [{ ...base, m05PresentationsProjection: {} }, 2],
    [{ ...base, m06Projection }, 3],
    [{ ...combined, m05PresentationsProjection: { saveReconciliation: false } }, 3],
  ] as const) {
    const world = harness();
    assert.equal((await world.runner.run(input)).state, "done");
    assert.deepEqual(await sourceCounts(world), { [primary]: expectedCount });
    assert.equal((await world.rows.list(tenantId, batchId)).length, 5);
  }
});

test("T-M0608-JUNTO fecha ambas as origens com as contagens dos produtores", async () => {
  const world = harness();
  const result = await world.runner.run(combined);
  assert.equal(result.state, "done");
  assert.deepEqual((result.checkpoint as Pick<CutoverOrigins, "expectedReconciliationVersions">).expectedReconciliationVersions, [primary, auction]);
  assert.deepEqual(await sourceCounts(world), { [primary]: 2, [auction]: 3 });
  const gate = await readiness(world);
  assert.equal(gate.gates.gate_05.passed, true);
  assert.equal(gate.summary?.source_count, "2");
  assert.equal(gate.gates.gate_03.passed, false);
  assert.equal(gate.gates.gate_04.passed, false);
});

test("T-M0608-JUNTO mantém o portão fechado entre gravações e retoma sem reescrever M05", async () => {
  const world = harness("between");
  await assert.rejects(world.runner.run(combined), /queda entre relatórios/);
  assert.equal(world.batch().state, "failed");
  const partial = await world.rows.list(tenantId, batchId);
  assert.deepEqual(await sourceCounts(world), { [primary]: 2 });
  assert.equal((await readiness(world)).gates.gate_05.passed, false);
  const { m05PresentationsProjection: _, ...withoutM05 } = combined;
  await assert.rejects(world.runner.run({ ...withoutM05, existingBatchId: batchId }), /reconciliation_versions_or_m06_source/);
  assert.equal((await world.runner.run({ ...combined, existingBatchId: batchId })).state, "done");
  assert.deepEqual(await sourceCounts(world), { [primary]: 2, [auction]: 3 });
  assert.deepEqual((await world.rows.list(tenantId, batchId)).filter(row => row.report_version === primary), partial);
});

test("T-M0608-JUNTO recusa o fecho se o gerador retornar sem gravar o M06", async () => {
  const world = harness("missing-m06");
  await assert.rejects(world.runner.run(combined), /legacy_import_reconciliation_incomplete/);
  assert.equal(world.batch().state, "failed");
  assert.deepEqual(await sourceCounts(world), { [primary]: 2 });
});

test("E2 mantém o retrato M06 após M01 criar a correspondência e a execução cair depois de gravar M06", async () => {
  const world = harness("after-m06");
  const input = {
    ...base, m06Projection, m08People: m08Input(),
    m01Projection: {
      statusMap: new Map(), yardMap: new Map(), testYardKeys: new Set<string>(), branchMap: new Map(),
      profileByYardMap: new Map(), originAuthorityMap: new Map(), excludedSignals: new Map(),
    },
  };
  await assert.rejects(world.runner.run(input, actor), /queda depois do M06/);
  const saved = await world.rows.list(tenantId, batchId);
  assert.deepEqual(await sourceCounts(world), { [primary]: 3 });
  assert.equal((await world.runner.run({ ...input, existingBatchId: batchId }, actor)).state, "done");
  assert.deepEqual(world.observedLotHold, [1, 0]);
  assert.deepEqual(await world.rows.list(tenantId, batchId), saved);
});

test("M-M0608-JUNTO conflita quando a dupla tenta gravar M06 usando o mesmo @1 de M05", async () => {
  const world = harness("shared-version");
  await assert.rejects(world.runner.run(combined), /reconciliation_integrity_mismatch/);
  assert.equal(world.batch().state, "failed");
  assert.deepEqual(await sourceCounts(world), { [primary]: 2 });
});
