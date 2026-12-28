import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { LegacyImportBatch } from "@prisma/client";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import type { M04ArchiveInput } from "../src/modules/legacy-import/importers/m04.import.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import type { CreateLegacyImportBatchInput, LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";

const tenantId = "00000000-0000-4000-8000-000000000001";
const branchId = "00000000-0000-4000-8000-000000000002";
const batchId = "00000000-0000-4000-8000-000000000003";
const identity = {
  sourceSnapshot: "snapshot", extractorVersion: "extractor", transformerVersion: "transformer", dictionaryVersion: "dictionary",
};
const tables = [
  "atendimento_seguradora", "auto_socorro", "bancos", "centro_custo", "conta_corrente", "contas", "financeiras",
  "historico", "origem_conta", "patio_split", "patios", "pessoas", "veiculos", "veiculos_custo",
];
const inventory = inventoryLines("inventario-esquema-m04.csv").map((line) => {
  const [itemId, , origin, description, , usage] = line.split(";");
  return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
});

function inventoryLines(filename: string) {
  return readFileSync(new URL(`../docs/migracao-legado/${filename}`, import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
}

function m04Input() {
  const keys = [" 0007 ", "0007", "7"];
  const sources = Object.fromEntries(tables.map((table) => [table, table === "atendimento_seguradora"
    ? keys.map((sourceKey) => ({ sourceKey, row: { at_valor_cliente: "10,00" } }))
    : table === "contas" ? [{ sourceKey: "0007", row: { ct_id: "99" } }] : []]));
  return {
    ...identity, scope: "finance" as const, sourceSystem: "synthetic", tenantId,
    sourceOrganizationMap: { synthetic: branchId }, sourceOrganizationMapVersion: "v1",
    columns: [], tables: [], manifest: {},
    m04Projection: {
      inventory, rows: sources,
      manifest: Object.fromEntries(Object.entries(sources).map(([table, rows]) => [table, rows.length])),
    },
  };
}

function observeRepository(options: { target?: boolean; existing?: LegacyImportBatch } = {}) {
  const calls: string[] = [];
  const projections: M04ArchiveInput[] = [];
  let batch = options.existing;
  const repo: Partial<LegacyImportRepository> = {
    async listTenantBranches() {
      calls.push("listTenantBranches");
      return [{ id: branchId, kind: "FILIAL", status: "active" }];
    },
    async readLegacyImportBranchBinding() { return branchId; },
    async createBatch(_tenantId, input) {
      calls.push("createBatch");
      return batch = buildBatch(input);
    },
    async findBatch() { return batch ?? null; },
    async acquireLeaseForBatch() {
      calls.push("acquireLeaseForBatch");
      return { batchId, ownerToken: "owner", generation: 1n };
    },
    async commitTable(_tenantId, input) {
      calls.push(`commitTable:${input.table}`);
      batch = { ...batch!, checkpoint: { nextTableIndex: input.nextTableIndex, lastTable: input.table } };
      return { batch, records: [] };
    },
    async countOpenBlockingIssues() { return 0; },
    async resumeBatch(_tenantId, _batchId, input) {
      calls.push("resumeBatch");
      return batch = { ...batch!, checkpoint: input.checkpoint as LegacyImportBatch["checkpoint"], state: input.state };
    },
  };
  if (options.target) {
    repo.projectM04Archive = async (_tenantId, input, lease) => {
      calls.push("projectM04Archive");
      assert.equal(input.importBatchId, batchId);
      assert.equal(lease?.batchId, batchId);
      projections.push(input);
      return { archived: 0, held: 0, heldExisting: 0, tables: [], sums: {} };
    };
  }
  return { calls, projections, runner: new LegacyImportBatchRunner(repo as LegacyImportRepository) };
}

function buildBatch(input: CreateLegacyImportBatchInput): LegacyImportBatch {
  const now = new Date(0);
  return {
    id: batchId, tenant_id: tenantId, scope: input.scope, state: "planned",
    source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
    transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion,
    source_organization_map_version: input.sourceOrganizationMapVersion ?? null,
    target_yard_legacy_id: input.targetYardLegacyId ?? null,
    dry_run: false, checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
    started_at: null, finished_at: null, operator_id: null, created_by: null, updated_by: null, created_at: now, updated_at: now,
  };
}

test("T-08A1 recusa M04 sem alvo antes de tocar lote novo ou existente", async () => {
  const input = m04Input();
  for (const existing of [undefined, buildBatch(input)]) {
    const { calls, runner } = observeRepository({ existing });
    await assert.rejects(runner.run({ ...input, existingBatchId: existing?.id }), { message: "legacy_m04_archive_target_missing" });
    assert.deepEqual(calls, []);
  }
});

test("T-08A1 recusa manifesto ou projeção M14 no modo M04 antes de gravar", async () => {
  const input = m04Input();
  const { calls, runner } = observeRepository({ target: true });
  for (const mixed of [
    { manifest: { veiculos: 0 } },
    { tables: [{ name: "veiculos", keyColumns: ["ve_id"], rows: [] }] },
    { m05PresentationsProjection: {} },
    { departmentProjection: { departmentRows: [], userRows: [] } },
  ]) {
    await assert.rejects(runner.run({ ...input, ...mixed }), { message: "legacy_m04_mixed_mode" });
    assert.deepEqual(calls, []);
  }
});

test("T-08A1 recusa conjunto, contagem e chave de origem inválidos antes de gravar", async () => {
  const input = m04Input();
  const projection = input.m04Projection;
  const { contas: _count, ...missingCount } = projection.manifest;
  const { bancos: _emptyRows, ...missingRows } = projection.rows;
  const { calls, runner } = observeRepository({ target: true });
  for (const [override, error] of [
    [{ manifest: missingCount }, /legacy_m04_manifest_sources/],
    [{ manifest: { ...projection.manifest, webhook: 0 } }, /legacy_m04_manifest_sources/],
    [{ rows: missingRows }, /legacy_m04_row_sources/],
    [{ rows: { ...projection.rows, webhook: [] } }, /legacy_m04_row_sources/],
    [{ manifest: { ...projection.manifest, bancos: 1 } }, /legacy_m04_source_count:bancos/],
    [{ manifest: { ...projection.manifest, bancos: -1 } }, /legacy_m04_source_count:bancos/],
    [{ rows: { ...projection.rows, contas: [{ row: { ct_id: "99" } }] } }, /legacy_m04_source_key_blank:contas/],
    [{ rows: { ...projection.rows, contas: [{ sourceKey: "  ", row: {} }] } }, /legacy_m04_source_key_blank:contas/],
    [{ rows: { ...projection.rows, atendimento_seguradora: Array(3).fill(projection.rows.atendimento_seguradora![0]) } },
      /legacy_m04_source_key_duplicate:atendimento_seguradora/],
  ] as const) {
    const invalid = { ...input, m04Projection: { ...projection, ...override } } as RunLegacyImportInput;
    await assert.rejects(runner.run(invalid), error);
    assert.deepEqual(calls, []);
  }
});

test("T-08A1 recusa retomada M04 com identidade divergente antes da lease", async () => {
  const input = m04Input();
  for (const change of [
    { scope: "archive" }, { source_snapshot: "outro" }, { extractor_version: "outro" },
    { transformer_version: "outro" }, { dictionary_version: "outro" },
  ]) {
    const existing = { ...buildBatch(input), ...change };
    const { calls, runner } = observeRepository({ existing, target: true });
    await assert.rejects(runner.run({ ...input, existingBatchId: batchId }), /legacy_m04_checkpoint_identity_mismatch/);
    assert.deepEqual(calls, []);
  }
});

test("T-08A1 aceita as 14 fontes com zeros e conserva as chaves exatas do extrator", async () => {
  const input = m04Input();
  for (const existing of [undefined, buildBatch(input)]) {
    const { calls, projections, runner } = observeRepository({ target: true, existing });
    const result = await runner.run({ ...input, existingBatchId: existing?.id });
    assert.equal(result.state, "done");
    assert.deepEqual(calls, [
      "listTenantBranches", ...(existing ? [] : ["createBatch"]), "acquireLeaseForBatch", "projectM04Archive", "resumeBatch",
    ]);
    assert.deepEqual(projections[0]?.rows, input.m04Projection.rows);
  }
});

test("T-08A1 preserva a carga M14 com o manifesto das 27 tabelas", async () => {
  const columns = compileLegacyColumnPlan(inventoryLines("inventario-esquema-m14.csv").map((line) => {
    const [itemId, , , description, , usage] = line.split(";");
    return { itemId: itemId!, description: description!, usage: usage! };
  }));
  const names = [...new Set(columns.map(({ table }) => table))];
  const { calls, runner } = observeRepository();
  const result = await runner.run({
    ...identity, scope: "archive", tenantId, sourceSystem: "synthetic", columns,
    tables: names.map((name) => ({ name, keyColumns: [], rows: [] })),
    manifest: Object.fromEntries(names.map((name) => [name, 0])),
  });
  assert.equal(names.length, 27);
  assert.equal(result.state, "done");
  assert.deepEqual(calls, ["createBatch", "acquireLeaseForBatch", ...names.map((name) => `commitTable:${name}`), "resumeBatch"]);
});
