import assert from "node:assert/strict";
import test from "node:test";

import type { LegacyImportBatch } from "@prisma/client";

import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { checkpointAfterTable } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";

const table = (
  name: string, key: string, foreignKey: string, ids: readonly number[], references: readonly number[],
) => ({
  name,
  keyColumns: [key],
  rows: ids.map((id, index) => ({ [key]: id, [foreignKey]: references[index] })),
});

const tables = [
  {
    ...table("patios", "pa_id", "pa_id", [7, 8], [7, 8]),
    businessDateColumn: "pa_data",
    rows: [{ pa_id: 7, pa_data: "2026-01-01" }, { pa_id: 8, pa_data: "impossível" }],
  },
  table("veiculos", "ve_id", "ve_patio", [101, 202], [7, 8]),
  table("veiculos_itens", "vei_id", "vei_id_veic", [31, 32], [101, 202]),
  table("config", "co_id", "co_id", [1], [1]),
];
const input = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  sourceSystem: "legado-teste",
  sourceSnapshot: "sha256-snapshot-aprovado",
  extractorVersion: "v1",
  transformerVersion: "v1",
  dictionaryVersion: "v1",
  sourceOrganizationMapVersion: "de-para-v1",
  scope: "archive",
  targetYardLegacyId: "7",
  tables,
  manifest: { patios: 2, veiculos: 2, veiculos_itens: 2, config: 1 },
  columns: tables.flatMap(({ name, rows }) => Object.keys(rows[0]).map((column) => ({
    itemId: name + "." + column, table: name, column, description: "", usage: "", destination: "historical_record" as const,
  }))),
} satisfies RunLegacyImportInput;

function harness() {
  let batch: LegacyImportBatch | null = null;
  let interruptedTable: string | undefined;
  let writes = 0;
  const records: string[] = [];
  const archived = new Map<string, { sourceTable: string; sourceKey: string }>();
  const issues: LegacyImportIssueDraft[] = [];
  const commits: string[] = [];

  function store(checkpoint: unknown, counters: Parameters<LegacyImportRepository["commitTable"]>[1]["counters"]) {
    writes += 1;
    batch = {
      ...batch!,
      checkpoint: checkpoint as LegacyImportBatch["checkpoint"],
      rows_read: counters.rowsRead,
      rows_written: counters.rowsWritten,
      rows_held: counters.rowsHeld,
      rows_skipped_structure_only: counters.rowsSkippedStructureOnly,
    };
    return batch;
  }

  const repository = {
    async findBatch() { return batch; },
    async createBatch(tenantId, request) {
      writes += 1;
      batch = {
        id: "lote",
        tenant_id: tenantId,
        source_snapshot: request.sourceSnapshot,
        source_organization_map_version: request.sourceOrganizationMapVersion ?? null,
        target_yard_legacy_id: request.targetYardLegacyId ?? null,
        extractor_version: request.extractorVersion,
        transformer_version: request.transformerVersion,
        dictionary_version: request.dictionaryVersion,
        scope: request.scope,
        checkpoint: request.yardSelection ? { yardSelection: { ...request.yardSelection, tables: [...request.yardSelection.tables] } } : null,
        rows_read: 0n,
        rows_written: 0n,
        rows_held: 0n,
        rows_skipped_structure_only: 0n,
        state: "planned",
      } as LegacyImportBatch;
      return batch;
    },
    async acquireLeaseForBatch(_tenantId, batchId) {
      writes += 1;
      return { batchId, generation: 1n, ownerToken: "lease-teste" };
    },
    async countOpenBlockingIssues() {
      return issues.filter((issue) => issue.severity === "blocking").length;
    },
    async readYardArchiveOutcomes() {
      return [...archived.values()].map((origin) => ({ ...origin, disposition: "entered" as const }));
    },
    async commitTable(_tenantId, request) {
      if (request.table === interruptedTable) throw new Error("interrupção de teste");
      commits.push(request.table);
      records.push(...request.records.map((record) => record.sourceTable + ":" + record.sourceKey));
      for (const { sourceTable, sourceKey } of request.records) {
        archived.set(sourceTable + ":" + sourceKey, { sourceTable, sourceKey });
      }
      issues.push(...request.issues);
      const checkpoint = checkpointAfterTable(batch!.checkpoint, request.nextTableIndex, request.table);
      return { batch: store(checkpoint, request.counters), records: [] };
    },
    async resumeBatch(_tenantId, _batchId, request) {
      const updated = store(request.checkpoint, request.counters);
      batch = { ...updated, state: request.state };
      return batch;
    },
    async projectDepartmentTeams() {
      writes += 1;
      throw new Error("projeção sem fonte de departamento selecionada");
    },
  } satisfies Pick<LegacyImportRepository, "findBatch" | "createBatch" | "acquireLeaseForBatch" |
    "countOpenBlockingIssues" | "readYardArchiveOutcomes" | "commitTable" | "resumeBatch" | "projectDepartmentTeams">;
  return {
    runner: new LegacyImportBatchRunner(repository as LegacyImportRepository),
    records, issues, commits,
    interruptOn: (name?: string) => { interruptedTable = name; },
    state: () => ({ batch, writes }),
  };
}

test("T-15: arquiva e conta só as origens selecionadas, incluindo dependente sem selecionar veículos", async () => {
  const h = harness();
  const result = await h.runner.run(input, undefined, { tables: ["veiculos_itens", "patios"] });
  assert.deepEqual(h.records, ["veiculos_itens:31", "patios:7"]);
  assert.deepEqual(h.commits, ["veiculos_itens", "patios"]);
  assert.deepEqual(h.issues, []);
  assert.equal(result.rows_read, 2n);
  assert.equal(result.rows_written, 2n);
  assert.equal((result.checkpoint as { nextTableIndex: number }).nextTableIndex, 2);
});

test("T-15: divergência em tabela excluída recusa antes de criar lote ou adquirir lease", async () => {
  const h = harness();
  await assert.rejects(h.runner.run({ ...input, manifest: { ...input.manifest, config: 2 } }, undefined, {
    tables: ["patios"],
  }), { message: "legacy_table_count:config:1:2" });
  assert.equal(h.state().writes, 0);
});

test("T-41: retoma a mesma seleção quando omitida e recusa troca de identidade antes da lease", async () => {
  const h = harness();
  h.interruptOn("veiculos_itens");
  await assert.rejects(h.runner.run(input, undefined, { tables: ["patios", "veiculos_itens"] }), /interrupção de teste/);
  const interrupted = h.state();
  const batch = interrupted.batch!;
  const resume = { ...input, existingBatchId: batch.id };

  for (const [changed, selection, field] of [
    [resume, ["patios"], "tables"],
    [resume, ["veiculos_itens", "patios"], "tables"],
    [{ ...resume, sourceSnapshot: "outro-hash" }, undefined, "source_snapshot"],
    [{ ...resume, sourceOrganizationMapVersion: "outro-de-para" }, undefined, "source_organization_map_version"],
    [{ ...resume, sourceOrganizationMap: { "1": "00000000-0000-4000-8000-000000000002" } }, undefined, "source_organization_map"],
    [{ ...resume, sourceSystem: "outra-origem" }, undefined, "source_system"],
    [{ ...resume, targetYardLegacyId: "8" }, undefined, "target_yard_legacy_id"],
  ] as const) {
    await assert.rejects(h.runner.run(changed, undefined, { tables: selection }), {
      message: "legacy_import_checkpoint_identity_mismatch:" + field,
    });
    assert.deepEqual(h.state(), interrupted);
  }

  h.interruptOn();
  const resumed = await h.runner.run(resume);
  assert.equal(resumed.id, batch.id);
  assert.equal(resumed.source_snapshot, input.sourceSnapshot);
  assert.equal(resumed.source_organization_map_version, input.sourceOrganizationMapVersion);
  assert.equal(resumed.target_yard_legacy_id, "7");
  assert.deepEqual(h.records, ["patios:7", "veiculos_itens:31"]);
  assert.deepEqual(h.commits, ["patios", "veiculos_itens"]);
  assert.equal(resumed.rows_read, 2n);
  assert.equal((resumed.checkpoint as { nextTableIndex: number }).nextTableIndex, 2);
});

test("T-41: seleção padrão segue a ordem aprovada e permanece igual na retomada", async () => {
  const h = harness();
  const first = await h.runner.run(input);
  const resumed = await h.runner.run({ ...input, existingBatchId: first.id });
  assert.equal(resumed.id, first.id);
  assert.deepEqual(h.commits, ["patios", "veiculos", "veiculos_itens"]);
  assert.deepEqual(h.records, ["patios:7", "veiculos:101", "veiculos_itens:31"]);
  assert.equal(resumed.rows_read, 3n);
});

test("T-41: grava a seleção antes de processar a primeira tabela", async () => {
  const h = harness();
  h.interruptOn("veiculos_itens");
  await assert.rejects(h.runner.run(input, undefined, { tables: ["veiculos_itens"] }), /interrupção de teste/);
  const interrupted = h.state();
  assert.deepEqual(h.records, []);
  await assert.rejects(h.runner.run({ ...input, existingBatchId: interrupted.batch!.id }, undefined, { tables: ["patios"] }), {
    message: "legacy_import_checkpoint_identity_mismatch:tables",
  });
  assert.deepEqual(h.state(), interrupted);
});

test("T-15: recusa canais sem suporte no recorte antes de qualquer escrita", async () => {
  const h = harness();
  for (const field of ["m01Projection", "m08People", "m04Projection", "departmentProjection"] as const) {
    await assert.rejects(
      h.runner.run({ ...input, [field]: {} }, undefined, { tables: ["patios"] }),
      { message: "legacy_import_yard_channel_unsupported:" + field },
    );
    assert.equal(h.state().writes, 0);
  }
});
