import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { LegacyImportBatch, PrismaClient } from "@prisma/client";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, prepareM04Archive, type M04ProveSource, readM04PrivatePayload, type M04ArchiveInput, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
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
  const sources: Record<string, M04SourceRow[]> = Object.fromEntries(tables.map((table) => [table, table === "atendimento_seguradora"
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
    async countOpenM04BlockingHolds() { return 0; },
    async resumeBatch(_tenantId, _batchId, input) {
      calls.push("resumeBatch");
      return batch = { ...batch!, checkpoint: input.checkpoint as LegacyImportBatch["checkpoint"], state: input.state };
    },
  };
  if (options.target) {
    Object.assign(repo, { m04ProveSource: () => ({}) });
    repo.projectM04Archive = async (_tenantId, input, lease) => {
      calls.push("projectM04Archive");
      assert.equal(input.importBatchId, batchId);
      assert.equal(lease?.batchId, batchId);
      projections.push(input);
      return batch!;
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
  const prepared = prepareM04Archive(tenantId, input.sourceSystem, input, input.m04Projection, () => ({}));
  for (const existing of [undefined, { ...buildBatch(input), checkpoint: { m04: prepared.initial } }]) {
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

function memoryM04Runner(input: ReturnType<typeof m04Input>, failCursor = false, prove: M04ProveSource = () => ({}), resolveYard = (key: unknown) => key) {
  type Row = Record<string, unknown>;
  let state = { batch: buildBatch(input), records: [] as Row[], maps: [] as Row[], links: [] as Row[], issues: [] as Row[] };
  async function saveCursor(candidate: typeof state, data: Row) {
    if (failCursor) {
      const count = state.records.length + 1;
      assert.deepEqual([candidate.records.length, candidate.maps.length, candidate.issues.length], [count, count, 1]);
      if (state.records.length) {
        assert.equal(candidate.links.length, 2);
        assert.equal(m04CheckpointOf(data.checkpoint)?.divergent, 1);
      }
      throw new Error("synthetic_cursor_write_error");
    }
    candidate.batch = { ...candidate.batch, ...data };
    return candidate.batch;
  }
  const client = {
    legacyImportBatch: { update: async ({ data }: { data: Row }) => saveCursor(state, data) },
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      const pending = structuredClone(state);
      const result = await work({
        $executeRaw: async () => 0,
        $queryRaw: async () => [{ locked: 1 }],
        legacyImportBatch: {
          findFirst: async () => pending.batch,
          update: async ({ data }: { data: Row }) => saveCursor(pending, data),
        },
        yard: { findFirst: async ({ where }: { where: Row }) => ({ id: where.id }) },
        historicalLink: {
          create: async ({ data }: { data: Row }) => { pending.links.push(data); },
        },
        historicalRecord: {
          create: async ({ data }: { data: Row }) => {
            const record = { ...data, id: `record-${pending.records.length}` };
            pending.records.push(record);
            return record;
          },
          findUnique: async ({ where }: { where: { tenant_id_source_table_source_key: { source_key: string } } }) => {
            const record = pending.records.find((item) => item.source_key === where.tenant_id_source_table_source_key.source_key);
            if (!record) return null;
            const links = pending.links.filter((link) => link.historical_record_id === record.id)
              .map(({ target_entity_type, target_entity_id, relation, match_confidence }) =>
                ({ target_entity_type, target_entity_id, relation, match_confidence }));
            return { ...record, links };
          },
        },
        legacyRecordMap: {
          findMany: async ({ where }: { where: Row }) => where.target_model === "Yard"
            ? [{ target_id: resolveYard(where.source_key) }]
            : pending.maps.filter((map) => map.source_key === where.source_key && map.source_table === where.source_table),
          create: async ({ data }: { data: Row }) => { pending.maps.push(data); },
          findUnique: async ({ where }: { where: { tenant_id_source_system_source_table_source_key_target_model_target_id: Row } }) => {
            const key = where.tenant_id_source_system_source_table_source_key_target_model_target_id;
            return pending.maps.find((map) => map.target_id === key.target_id && map.source_key === key.source_key) ?? null;
          },
        },
        legacyImportIssue: {
          count: async ({ where }: { where: { severity: string; state: string; reason: { startsWith: string }; source_table: { in: string[] } } }) =>
            pending.issues.filter(({ severity, state = "open", reason, source_table }) =>
              severity === where.severity && state === where.state
              && typeof reason === "string" && reason.startsWith(where.reason.startsWith.replace("\\_", "_"))
              && typeof source_table === "string" && where.source_table.in.includes(source_table)).length,
          findFirst: async ({ where }: { where: Row }) => pending.issues.find((issue) =>
            (where.state === undefined || issue.state === where.state)
            && (where.import_batch_id === undefined || issue.import_batch_id === where.import_batch_id)
            && issue.source_key_ref === where.source_key_ref && issue.issue_code === where.issue_code) ?? null,
          create: async ({ data }: { data: Row }) => { pending.issues.push({ state: "open", ...data }); },
        },
      });
      state = pending;
      return result;
    },
  };
  const repository = new PrismaLegacyImportRepository(client as unknown as PrismaClient,
    undefined, undefined, undefined, undefined, undefined, prove);
  let batchesCreated = 0;
  repository.createBatchAndAcquireLease = async (_tenantId, data) => {
    const id = batchesCreated++ === 0 ? batchId :
      `00000000-0000-4000-8000-${String(100 + batchesCreated).padStart(12, "0")}`;
    state.batch = { ...buildBatch(data), id, checkpoint: { m04: data.m04Checkpoint! } };
    return { batch: state.batch, lease: { batchId: id, ownerToken: "owner", generation: 1n } };
  };
  repository.acquireLeaseForBatch = async () => ({ batchId, ownerToken: "owner", generation: 2n });
  repository.findBatch = async () => state.batch;
  repository.listTenantBranches = async () => [{ id: branchId, kind: "FILIAL", status: "active" }];
  repository.readLegacyImportBranchBinding = async () => branchId;
  repository.failBatchAndReleaseLease = async () => state.batch = { ...state.batch, state: "failed" };
  repository.finishBatchAndReleaseLease = async (_tenantId, _batchId, data) => state.batch = {
    ...state.batch, state: data.state, checkpoint: data.checkpoint as LegacyImportBatch["checkpoint"],
    rows_read: data.counters.rowsRead, rows_held: data.counters.rowsHeld,
  };
  return {
    runner: new LegacyImportBatchRunner(repository),
    repository,
    get state() { return state; },
    allowCursorWrite() { failCursor = false; },
    rejectCursorWrite() { failCursor = true; },
  };
}

test("T-08A2 · erro no cursor desfaz revisão, mapa e espera da unidade; retomada e replay se distinguem", async () => {
  const input = m04Input();
  input.m04Projection.rows.atendimento_seguradora = [];
  input.m04Projection.manifest.atendimento_seguradora = 0;
  const memory = memoryM04Runner(input, true);
  const { runner } = memory;
  await assert.rejects(runner.run(input), /synthetic_cursor_write_error/);
  assert.equal(memory.state.batch.rows_read, 0n);
  assert.deepEqual([memory.state.records.length, memory.state.maps.length, memory.state.issues.length], [0, 0, 0]);
  memory.allowCursorWrite();
  await assert.rejects(runner.run({ ...input, existingBatchId: batchId }), /legacy_import_blocking_issues_open/);
  const retained = memory.state.batch;
  assert.equal(retained.rows_held, 1n);
  assert.deepEqual([memory.state.records.length, memory.state.maps.length, memory.state.issues.length], [1, 1, 1]);
  await assert.rejects(runner.run({ ...input, existingBatchId: batchId }), /legacy_import_blocking_issues_open/);
  const replay = memory.state.batch;
  assert.deepEqual(replay.checkpoint, retained.checkpoint);
  assert.deepEqual([memory.state.records.length, memory.state.maps.length, memory.state.issues.length], [1, 1, 1]);
});

const identityFields = ["revision", "digest", "original", "links", "references"] as const;
for (const field of identityFields) {
  for (const [first, second] of [["A", "B"], ["B", "A"]] as const) {
    test(`G-01 · T-61 · ${field} ${first} → ${second} · replay exato e divergência`, async () => {
      const input = m04Input();
      input.m04Projection.rows.atendimento_seguradora = [];
      input.m04Projection.manifest.atendimento_seguradora = 0;
      let side = first;
      let reverseKeys = false;
      const memory = memoryM04Runner(input, false, () => ({ yardSourceKey: "fixo" }),
        () => field === "links" ? side : "fixo");
      const project = memory.repository.projectM04Archive.bind(memory.repository);
      memory.repository.projectM04Archive = (tenant, projection, lease) => {
        const entry = projection.prepared.units[0]![0]!;
        const record = { ...entry.record };
        if (field === "digest") record.integritySha256 = side.toLowerCase().repeat(64);
        if (field === "revision") record.sourceKey = `m04rev:${side.toLowerCase().repeat(64)}`;
        if (field === "original") record.payload = { ...record.payload, ct_valor: side };
        if (reverseKeys) record.payload = Object.fromEntries(Object.entries(record.payload).reverse());
        const prepared = { ...projection.prepared, units: [[{ ...entry, record, missingReferences: reverseKeys ? [...entry.missingReferences, ...entry.missingReferences] : entry.missingReferences }]] };
        return project(tenant, { ...projection, prepared }, lease);
      };
      async function run(value: "A" | "B", snapshot: string) {
        side = value;
        const row = field === "references"
          ? { ct_banco: value === "A" ? 1 : "1", ct_cliente_forn: value === "B" ? 1 : "1" }
          : { ct_banco: "1", ct_cliente_forn: "1" };
        input.m04Projection.rows.contas = [{ sourceKey: "origem", row: { ...row, ct_emissao: "2026-01-01" } }];
        const load = memory.runner.run({ ...input, sourceSnapshot: snapshot });
        if (field === "references" || (field !== "revision" && ["diferente", "repetida", "anterior"].includes(snapshot))) {
          if (snapshot === "falha") return m04CheckpointOf((await load).checkpoint)!;
          await assert.rejects(load, /legacy_import_blocking_issues_open/);
        } else await load;
        return m04CheckpointOf(memory.state.batch.checkpoint)!;
      }
      await run(first, "original");
      const previous = structuredClone(memory.state);
      assert.equal((await run(first, "igual")).replayed, 1);
      if (field === "links") {
        memory.rejectCursorWrite();
        await assert.rejects(run(second, "falha"), /synthetic_cursor_write_error/);
        assert.deepEqual(memory.state.records, previous.records);
        assert.deepEqual(memory.state.maps, previous.maps);
        assert.deepEqual(memory.state.links, previous.links);
        assert.deepEqual(memory.state.issues, previous.issues);
        assert.equal(m04CheckpointOf(memory.state.batch.checkpoint)?.nextUnitIndex, 0);
        memory.allowCursorWrite();
      }
      const changed = await run(second, "diferente");
      assert.deepEqual([changed.replayed, changed.divergent, changed.nextUnitIndex], [0, 1, 1]);
      const { records, maps, links, issues } = memory.state;
      assert.equal(records.length, 2);
      assert.deepEqual(records[0], previous.records[0]);
      assert.deepEqual(maps.map((map) => [map.source_key, map.target_id]), records.map(({ id }) => ["origem", id]));
      assert.deepEqual(links.map((link) => [link.historical_record_id, link.target_entity_id]),
        records.map(({ id }, index) => [id, field === "links" ? [first, second][index] : "fixo"]));
      if (field === "links") {
        assert.equal(records[0]!.content_ref, records[1]!.content_ref);
        assert.equal(records[0]!.integrity_sha256, records[1]!.integrity_sha256);
        assert.deepEqual(records[0]!.payload, records[1]!.payload);
      }
      if (field === "references") {
        assert.deepEqual(records[0]!.payload, records[1]!.payload);
        assert.notEqual(records[0]!.content_ref, records[1]!.content_ref);
      }
      if (field === "links") {
        assert.equal(issues[0]?.reason, "m04_par_recombinado");
        assert.equal(memory.state.batch.rows_held, 1n);
      }
      reverseKeys = true;
      assert.equal((await run(second, "repetida")).replayed, 1);
      assert.equal((await run(first, "anterior")).replayed, 1);
      assert.deepEqual(memory.state.records, records);
      assert.deepEqual(memory.state.maps, maps);
      assert.deepEqual(memory.state.links, links);
      assert.deepEqual(memory.state.issues, issues);
    });
  }
}

test("G-01 · T-61 · um vínculo excedente no acervo impede replay mesmo com o pátio esperado", async () => {
  const input = m04Input();
  input.m04Projection.rows.atendimento_seguradora = [];
  input.m04Projection.manifest.atendimento_seguradora = 0;
  Object.assign(input.m04Projection.rows.contas![0]!.row, {
    ct_banco: "1", ct_cliente_forn: "1", ct_emissao: "2026-01-01",
  });
  const memory = memoryM04Runner(input, false, () => ({ yardSourceKey: "A" }));
  await memory.runner.run(input);
  const first = memory.state.links[0]!;
  memory.state.links.push({ ...first, target_entity_id: "B" });
  await assert.rejects(memory.runner.run({ ...input, sourceSnapshot: "com-vinculo-extra" }), /legacy_import_blocking_issues_open/);
  const cursor = m04CheckpointOf(memory.state.batch.checkpoint)!;
  assert.deepEqual([cursor.replayed, cursor.divergent], [0, 1]);
  assert.deepEqual(memory.state.links.map(({ historical_record_id, target_entity_id }) => [historical_record_id, target_entity_id]),
    [["record-0", "A"], ["record-0", "B"], ["record-1", "A"]]);
});

test("G-01 · T-61 · prova divergente já arquivada com vínculo excedente preserva a nova evidência", async () => {
  const input = m04Input();
  input.m04Projection.rows.atendimento_seguradora = [];
  input.m04Projection.manifest.atendimento_seguradora = 0;
  Object.assign(input.m04Projection.rows.contas![0]!.row, {
    ct_banco: "1", ct_cliente_forn: "1", ct_emissao: "2026-01-01",
  });
  let yard = "A";
  const memory = memoryM04Runner(input, false, () => ({ yardSourceKey: yard }));
  await memory.runner.run(input);
  yard = "B";
  await assert.rejects(memory.runner.run({ ...input, sourceSnapshot: "B" }), /legacy_import_blocking_issues_open/);
  const prior = memory.state.links[1]!;
  memory.state.links.push({ ...prior, target_entity_id: "C" });
  const before = structuredClone(memory.state);
  await assert.rejects(memory.runner.run({ ...input, sourceSnapshot: "B-novamente" }), /legacy_import_blocking_issues_open/);
  const cursor = m04CheckpointOf(memory.state.batch.checkpoint)!;
  assert.deepEqual([cursor.replayed, cursor.divergent, cursor.nextUnitIndex], [0, 1, 1]);
  assert.deepEqual(memory.state.records.slice(0, 2), before.records);
  assert.deepEqual(memory.state.links.slice(0, 3), before.links);
  assert.equal(memory.state.records.length, 3);
  assert.equal(memory.state.maps[2]?.target_id, memory.state.records[2]?.id);
  assert.equal(memory.state.links[3]?.historical_record_id, memory.state.records[2]?.id);
  assert.equal(memory.state.links[3]?.target_entity_id, "B");
  await assert.rejects(memory.runner.run({ ...input, sourceSnapshot: "B-replay" }), /legacy_import_blocking_issues_open/);
  assert.equal(m04CheckpointOf(memory.state.batch.checkpoint)?.replayed, 1);
  assert.equal(memory.state.records.length, 3);
});

const retainedFields = [
  "atendimento_seguradora.at_valor_cliente", "conta_corrente.cc_valor", "contas.ct_valor",
  "veiculos.ve_valor_pago", "veiculos_custo.vc_valor", "contas.ct_valorpago", "conta_corrente.cc_pago",
  "conta_corrente.cc_emissao", "conta_corrente.cc_vencto", "conta_corrente.cc_pagto",
  "contas.ct_emissao", "contas.ct_vencto", "contas.ct_pagto", "veiculos.ve_data_lancto",
  "contas.ct_banco", "contas.ct_cliente_forn", "conta_corrente.cc_nome_pessoa", "veiculos_custo.vc_id_veic",
  "contas.ct_status_cod", "contas.ct_status_nome", "contas.ct_quitado", "contas.ct_canc",
  "contas.ct_receber_pagar", "conta_corrente.cc_status_cod", "conta_corrente.cc_canc",
  ...inventory.filter(({ itemId }) => itemId.endsWith("_apagado")).map(({ itemId }) => itemId),
];

for (const field of retainedFields) {
  test(`G-01 · T-59/T-60 · ${field} conserva o original e distingue revisão de replay`, async () => {
    const [table, column] = field.split(".") as [string, string];
    const input = m04Input();
    const { rows, manifest } = input.m04Projection;
    for (const name of tables) {
      rows[name] = [];
      manifest[name] = 0;
    }
    manifest[table] = 1;
    const memory = memoryM04Runner(input);
    async function retain(value: number | string, extra: Record<string, unknown> = {}) {
      rows[table] = [{ sourceKey: "origem", row: { ...extra, [column]: value } }];
      await assert.rejects(memory.runner.run(input), /legacy_import_blocking_issues_open/);
      assert.equal(memory.state.batch.rows_held, 1n);
    }
    await retain(1234);
    const first = structuredClone(memory.state);
    await retain(1234);
    assert.deepEqual(memory.state.records, first.records);
    assert.deepEqual(memory.state.maps, first.maps);
    assert.deepEqual(memory.state.issues, first.issues);
    await retain(5678);
    const { records, maps, issues } = memory.state;
    assert.deepEqual(records.map(({ payload }) => (payload as Record<string, unknown>)[column]), ["1234", "5678"]);
    assert.equal(new Set(records.map(({ source_key }) => source_key)).size, 2);
    assert.deepEqual(maps.map(({ target_id }) => target_id), records.map(({ id }) => id));
    const reasons = ["m04_valor_invalido"];
    if (["contas", "conta_corrente", "veiculos", "veiculos_custo", "atendimento_seguradora"].includes(table)) {
      reasons.push("m04_par_incompleto");
    }
    assert.deepEqual(issues.map(({ reason }) => reason), [...reasons, ...reasons]);
    assert.equal(new Set(issues.map(({ source_key_ref }) => source_key_ref)).size, 2);
    if (field === "contas.ct_valor") {
      const original = "  12,345  ";
      const extra = { ct_emissao: 1234, ct_cliente_forn: "  ", ct_status_cod: 5678 };
      await retain(original, extra);
      const { records, maps, issues } = memory.state;
      const payload = records[2]!.payload as Record<string, unknown>;
      assert.deepEqual([payload.ct_valor, payload.ct_emissao, payload.ct_cliente_forn, payload.ct_status_cod],
        [original, "1234", "  ", "5678"]);
      assert.deepEqual(issues.slice(2 * reasons.length).map(({ reason }) => reason), reasons);
      assert.equal(new Set(records.map(({ source_key }) => source_key)).size, 3);
      await retain(original, extra);
      assert.deepEqual(memory.state.records, records);
      assert.deepEqual(memory.state.maps, maps);
      assert.deepEqual(memory.state.issues, issues);
    }
  });
}

test("T-60 · projeção privada valida versões, conserva os valores arquiváveis e descarta campos vedados", () => {
  const input = m04Input();
  const rows = Object.fromEntries(tables.map((table) => {
    const column = inventory.find(({ itemId, usage }) => itemId.startsWith(`${table}.`) && usage !== "sempre_vazia");
    const row = column ? { [column.itemId.split(".")[1]!]: "12" } : {};
    if (table === "bancos") Object.assign(row, { bc_path_impr: "arquivo-sintetico-vedado" });
    if (table === "contas") Object.assign(row, { ct_json: "segredo-sintetico-vedado", ct_valor: "12,34" });
    return [table, [{ sourceKey: "sentinela", row }]] as const;
  }));
  const result = prepareM04Archive(tenantId, input.sourceSystem, input, {
    inventory, rows, manifest: Object.fromEntries(tables.map((table) => [table, 1])),
  }, () => ({}));
  assert.deepEqual(result.units.map(([entry]) => entry!.origin.table), [...tables].sort());
  for (const [entry] of result.units) {
    const { record } = entry!;
    const read = readM04PrivatePayload(inventory, record.sourceTable, record.payloadSchemaVersion, record.payload);
    assert.deepEqual(read, record.payload);
    assert.doesNotMatch(JSON.stringify(read), /sintetico-vedado|bc_path_impr|ct_json/);
    assert.throws(() => readM04PrivatePayload(inventory, record.sourceTable, "conta_corrente@1", record.payload),
      /legacy_m04_private_payload_version_invalid/);
    if (entry!.origin.table === "contas") assert.equal(read.ct_valor, "12,34");
  }
});

test("T-61 · identidade exata distingue origens de mesmo valor e une um par com as duas referências comprovadas", () => {
  const input = m04Input();
  const prepare = (other = input) => prepareM04Archive(tenantId, other.sourceSystem, other, other.m04Projection, ({ origin }) => {
    if (origin.table === "contas") return { pair: { table: "atendimento_seguradora", sourceKey: "0007" } };
    if (origin.sourceKey === "0007") return { pair: { table: "contas", sourceKey: "0007" } };
    return {};
  });
  const prepared = prepare();
  assert.deepEqual(prepared.units.map((unit) => unit.length), [1, 2, 1]);
  assert.equal(new Set(prepared.units.flat().map(({ record }) => record.sourceKey)).size, 4);
  const reordered = m04Input();
  reordered.m04Projection.rows.atendimento_seguradora!.reverse();
  const replay = prepare({ ...reordered, sourceSnapshot: "outro-retrato", transformerVersion: "outra-versao" });
  assert.deepEqual(replay, prepared);
  assert.throws(() => prepareM04Archive(tenantId, input.sourceSystem, input, input.m04Projection, () => null),
    /legacy_m04_source_unproven:atendimento_seguradora/);
  assert.throws(() => prepareM04Archive(tenantId, input.sourceSystem, input, input.m04Projection,
    ({ origin }) => origin.table === "contas" ? { pair: { table: "atendimento_seguradora", sourceKey: "0007" } } : {}),
  /legacy_m04_pair_unproven/);
});

test("T-72a: campo desconhecido de banco vira espera bloqueante sem publicar o valor desconhecido", () => {
  const input = m04Input();
  input.m04Projection.rows.bancos = [{ sourceKey: "banco-sujo", row: {
    bc_id: "banco-sujo", bc_empresa: "2", bc_apagado: "N",
    bc_descricao: "Banco de ensaio", coluna_fora_do_contrato: "conteudo-sintetico-vedado",
  } }];
  input.m04Projection.manifest.bancos = 1;
  const prepared = prepareM04Archive(tenantId, input.sourceSystem, input, {
    ...input.m04Projection, financialAccountsAndParties: true,
  }, () => ({ bankAccount: { institutionSourceKey: "instituicao-sintetica", agency: "0001", accountNumber: "234" } }));
  const entry = prepared.units.flat().find(({ origin }) => origin.table === "bancos");
  assert.ok(entry);
  assert.deepEqual(entry.issues.map(({ issueCode, severity, reason }) => [issueCode, severity, reason]),
    [["UNKNOWN_CODE", "blocking", "m04_campo_desconhecido"]]);
  assert.equal((entry.record.payload as Record<string, unknown>).bc_descricao, "Banco de ensaio");
  assert.doesNotMatch(JSON.stringify(entry), /coluna_fora_do_contrato|conteudo-sintetico-vedado/);
  assert.equal(entry.money, undefined);
  assert.equal(entry.accountParty, undefined);
});

test("T-72a: a unidade grava espera bloqueante de banco e a reapresentação mantém a mesma espera", async () => {
  const input = m04Input();
  const row = { sourceKey: "banco-sujo", row: { bc_id: "banco-sujo", coluna_fora_do_contrato: "valor-sintetico" } };
  for (const table of tables) {
    input.m04Projection.rows[table] = table === "bancos" ? [row] : [];
    input.m04Projection.manifest[table] = table === "bancos" ? 1 : 0;
  }
  const memory = memoryM04Runner(input);
  await assert.rejects(memory.runner.run(input), { message: "legacy_import_blocking_issues_open" });
  assert.equal(memory.state.batch.state, "failed");
  assert.equal(memory.state.batch.rows_held, 1n);
  assert.equal(m04CheckpointOf(memory.state.batch.checkpoint)?.heldExisting, 0);
  assert.equal(memory.state.records.length, 1);
  assert.equal(memory.state.maps.length, 1);
  assert.deepEqual(memory.state.issues.map(({ source_table, issue_code, severity, reason }) =>
    [source_table, issue_code, severity, reason]), [
    ["m04fin__bancos", "UNKNOWN_CODE", "blocking", "m04_campo_desconhecido"],
  ]);
  const stored = structuredClone(memory.state.issues);
  await assert.rejects(memory.runner.run({ ...input, sourceSnapshot: "retrato-seguinte" }),
    { message: "legacy_import_blocking_issues_open" });
  assert.equal(memory.state.batch.state, "failed");
  assert.equal(memory.state.batch.rows_held, 1n);
  assert.equal(m04CheckpointOf(memory.state.batch.checkpoint)?.heldExisting, 1);
  assert.equal(memory.state.records.length, 1);
  assert.deepEqual(memory.state.issues, stored);
});

test("T-72b/d: espera antiga bloqueia retrato sem a linha e a resolução libera o seguinte", async () => {
  const input = m04Input();
  for (const table of tables) {
    input.m04Projection.rows[table] = table === "bancos"
      ? [{ sourceKey: "banco-retido", row: { fora_do_contrato: "sintético" } }] : [];
    input.m04Projection.manifest[table] = input.m04Projection.rows[table]!.length;
  }
  const memory = memoryM04Runner(input);
  const close = { message: "legacy_import_blocking_issues_open" };
  await assert.rejects(memory.runner.run(input), close);
  const withoutRow = { ...input, sourceSnapshot: "sem-a-linha", m04Projection: {
    ...input.m04Projection,
    rows: { ...input.m04Projection.rows, bancos: [] },
    manifest: { ...input.m04Projection.manifest, bancos: 0 },
  } };
  await assert.rejects(memory.runner.run(withoutRow), close);
  assert.equal(memory.state.batch.state, "failed");
  assert.equal(memory.state.batch.rows_held, 0n);
  memory.state.issues[0]!.state = "resolved";
  assert.equal((await memory.runner.run({ ...withoutRow, sourceSnapshot: "resolvida" })).state, "done");
  await assert.rejects(memory.runner.run({ ...input, sourceSnapshot: "suja-novamente" }), close);
  assert.equal(memory.state.issues.filter(({ state }) => state === "open").length, 1);
});
