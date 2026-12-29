import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { LegacyImportBatch, PrismaClient } from "@prisma/client";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { archiveLegacyM06, type M06ArchiveInput } from "../src/modules/legacy-import/importers/m06.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LEGACY_M06_KEY_COLUMNS, type LegacyM06Table } from "../src/modules/legacy-import/importers/m06.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { projectLegacyM05Presentations } from "../src/modules/legacy-import/importers/m05.presentations.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import type { LegacyHistoricalRecordInput, LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";

const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").split(/\r?\n/).map(line => line.split(";"))
  .filter(([t, , m]) => m === "M06" && ["leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos"].includes(t!))
  .map(([t, c]) => ({ itemId: `${t}.${c}`, description: "", usage: "" }));

test("M06 preserva linha com data impossível e envia à espera", async () => {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const row = Object.fromEntries(inventory.filter(x => x.itemId.startsWith("leilao_nome.")).map(x => [x.itemId.split(".")[1]!, null]));
  Object.assign(row, { le_id: "1", le_empresa: "sem-mapa", le_data: "2026-02-30" });
  await archiveLegacyM06({ sourceSystem: "synthetic", importBatchId: "batch", inventory, rows: { leilao_nome: [row] } }, {
    archive: async record => { records.push(record); return true; }, hold: async issue => { issues.push(issue); }, hasMap: async () => false,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0]!.payload.le_data, "2026-02-30");
  assert.ok(records[0]!.recordMaps.some(map => map.sourceTable === "leilao_nome" && map.sourceKey === "1"));
  assert.ok(issues.some(issue => issue.issueCode === "AUC_EVENT_SEM_DATA"));
  assert.ok(issues.some(issue => issue.issueCode === "AUC_EVENT_SEM_ORGANIZACAO"));
});


test("T-03 · projetor rejeita filial inválida no mapa sem linha correspondente", async (t) => {
  const row = (table: LegacyM06Table, key: string) => ({
    ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(field => [field, null])),
    [LEGACY_M06_KEY_COLUMNS[table]]: key,
  });
  const rows = {
    leilao_nome: Array.from({ length: 55 }, (_, i) => ({
      ...row("leilao_nome", String(i + 1)), le_data: i === 0 ? "2026-02-30" : "2026-01-01",
    })),
    leilao_veiculos: Array.from({ length: 6 }, (_, i) => ({
      ...row("leilao_veiculos", String(i + 1)), lv_id_veic: String(i + 1),
    })),
    leilao_classificacao: Array.from({ length: 5 }, (_, i) => row("leilao_classificacao", String(i + 1))),
    classificacao_veiculos: Array.from({ length: 5 }, (_, i) => row("classificacao_veiculos", String(i + 1))),
  };
  const records = new Map<string, { id: string; source_system: string; branch_id: string | null; integrity_sha256: string }>();
  let writes = 0;
  type RecordKey = { source_table: string; source_key: string };
  const recordKey = (key: RecordKey) => JSON.stringify([key.source_table, key.source_key]);
  const tx = {
    $executeRaw: async () => 0,
    legacyImportBatch: { findFirst: async () => ({ id: "batch" }) },
    branch: { findFirst: async () => null },
    historicalRecord: {
      findFirst: async ({ where }: { where: RecordKey }) => records.get(recordKey(where)),
      findUnique: async ({ where }: { where: { tenant_id_source_table_source_key: RecordKey } }) =>
        records.get(recordKey(where.tenant_id_source_table_source_key)),
      upsert: async ({ create }: { create: RecordKey & { source_system: string; branch_id: string | null; integrity_sha256: string } }) => {
        writes += 1;
        const key = recordKey(create);
        const record = records.get(key) ?? { ...create, id: key };
        records.set(key, record);
        return record;
      },
    },
    legacyRecordMap: { findFirst: async () => null, upsert: async () => { writes += 1; } },
    legacyImportIssue: { upsert: async () => { writes += 1; } },
  };
  const repo = new PrismaLegacyImportRepository({
    $transaction: async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient);
  const input = {
    sourceSystem: "synthetic", importBatchId: "batch", inventory, rows,
    vehicleItems: [{ vei_id: "10", vei_id_veic: "1", vei_travado: "2020-01-02" }],
  };
  assert.equal((await repo.projectM06Archive("tenant", input)).archived, 71);
  assert.equal(records.size, 71);
  const savedWrites = writes;
  const rejectsUnusedCode = async (invalidInput: M06ArchiveInput) => {
    await assert.rejects(repo.projectM06Archive("tenant", invalidInput).then(({ archived, held }) => {
      t.diagnostic(JSON.stringify({ archived, held, records: records.size }));
    }), /legacy_import_branch_outside_tenant/);
    assert.equal(writes, savedWrites);
  };
  await rejectsUnusedCode({ ...input, sourceOrganizationMap: { foreign: "outside" } });
  await rejectsUnusedCode({ ...input, sourceOrganizationMap: { "": "outside" } });
  await rejectsUnusedCode({
    ...input,
    sourceOrganizationMap: { used: "outside", unused: "outside" },
    rows: { leilao_nome: [{ ...rows.leilao_nome[0], le_empresa: "used" }] },
  });
});


test("T-04 · evento com de-para fora da organização fica na espera com o motivo específico", async () => {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const projected: string[] = [];
  const row = Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.leilao_nome.payloadFields.map(field => [field, null]));
  const input = {
    sourceSystem: "synthetic", importBatchId: "batch", inventory,
    sourceOrganizationMap: { A: "filial-fora" },
    rows: { leilao_nome: [{ ...row, le_id: "1", le_empresa: "A", le_nome: "Leilão", le_data: "2026-01-02", le_apagado: "N" }] },
  };
  const target = {
    branchesOutsideTenant: new Set(["filial-fora"]),
    archive: async (record: LegacyHistoricalRecordInput) => { records.push(record); return true; },
    hold: async (issue: LegacyImportIssueDraft) => { issues.push(issue); },
    hasMap: async () => false,
    projectEvent: async ({ sourceKey }: { sourceKey: string }) => { projected.push(sourceKey); },
  };
  const result = await archiveLegacyM06(input, target);
  assert.deepEqual(issues.map(issue => issue.issueCode), ["AUC_LEILAO_DE_OUTRA_ORGANIZACAO"]);
  assert.deepEqual(records, []);
  assert.deepEqual(projected, []);
  assert.equal(result.reconciliation.tables.find(table => table.sourceTable === "m06:leilao_nome:espera")?.heldKeys.length, 1);
});

test("M06 repete sem criar outro histórico e não descarta lotes sem correspondência", async () => {
  const stored = new Map<string, LegacyHistoricalRecordInput>();
  const pending = new Map<string, LegacyImportIssueDraft>();
  const target = {
    archive: async (record: LegacyHistoricalRecordInput) => {
      const key = `${record.sourceTable}:${record.sourceKey}`;
      const created = !stored.has(key);
      stored.set(key, record);
      return created;
    },
    hold: async (issue: LegacyImportIssueDraft) => { pending.set(`${issue.sourceTable}:${issue.sourceKeyRef}:${issue.issueCode}`, issue); },
    hasMap: async () => false,
  };
  const row = Object.fromEntries(inventory.filter(x => x.itemId.startsWith("leilao_veiculos.")).map(x => [x.itemId.split(".")[1]!, null]));
  Object.assign(row, { lv_id: "6", lv_id_leilao: "404", lv_id_veic: "999" });
  const input = { sourceSystem: "synthetic", importBatchId: "batch", inventory, rows: { leilao_veiculos: [row] } };
  assert.equal((await archiveLegacyM06(input, target)).archived, 1);
  assert.equal((await archiveLegacyM06(input, target)).archived, 0);
  assert.equal(stored.size, 1);
  assert.ok([...pending.values()].some(item => item.issueCode === "AUC_LOTE_SEM_EVENTO"));
  assert.ok([...pending.values()].some(item => item.issueCode === "AUC_LOTE_SEM_PROCESSO"));
});

test("M06 fotografa itens por veículo e envia item órfão à espera", async () => {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const lot = Object.fromEntries(inventory.filter(x => x.itemId.startsWith("leilao_veiculos.")).map(x => [x.itemId.split(".")[1]!, null]));
  Object.assign(lot, { lv_id: "6", lv_id_leilao: "1", lv_id_veic: "42" });
  await archiveLegacyM06({ sourceSystem: "synthetic", importBatchId: "batch", inventory,
    rows: { leilao_veiculos: [lot] }, vehicleItems: [{ vei_id: "10", vei_id_veic: "42", vei_travado: "2020-01-02" }, { vei_id: "11", vei_id_veic: "99", vei_travado: "sim" }] }, {
    archive: async record => { records.push(record); return true; }, hold: async issue => { issues.push(issue); }, hasMap: async () => true,
  });
  assert.equal(records.length, 1);
  assert.deepEqual(records[0]!.payload.veiculos_itens, [{ vei_id: "10", vei_travado: "2020-01-02" }]);
  assert.ok(issues.some(issue => issue.sourceTable === "veiculos_itens" && issue.issueCode === "AUC_LOTE_SEM_PROCESSO"));
});

test("M06 publica as quatro classes por fonte e mantém o retrato no replay", async () => {
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const batchId = "00000000-0000-4000-8000-000000000002";
  const branchId = "00000000-0000-4000-8000-000000000003";
  const actorUserId = "00000000-0000-4000-8000-000000000004";
  const columns = compileLegacyColumnPlan(readFileSync("docs/migracao-legado/inventario-esquema-m14.csv", "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , , description, , usage] = line.split(";");
      return { itemId: itemId!, description: description!, usage: usage! };
    }));
  const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
    name, keyColumns: [columns.find(({ table }) => table === name)!.column], rows: [],
  }));
  const row = (table: string, fields: Record<string, unknown>) => ({
    ...Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith(`${table}.`))
      .map(({ itemId }) => [itemId.split(".")[1], null])),
    ...fields,
  });
  const event = (id: string, date: string | null, deleted = "N") => row("leilao_nome", {
    le_id: id, le_empresa: "1", le_nome: "NOME-SINTETICO-PRIVADO", le_data: date, le_apagado: deleted,
  });
  const input = {
    tenantId, actorUserId, sourceSystem: "synthetic", sourceSnapshot: "fixture", extractorVersion: "v1",
    transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive", columns, tables,
    manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    sourceOrganizationMapVersion: "fixture-v1", sourceOrganizationMap: { "1": branchId },
    m06Projection: {
      inventory,
      rows: {
        leilao_nome: [event("ID-ATIVO", "2026-01-02"), event("ID-HISTORICO", "2026-01-02", "S"), event("ID-SEM-DATA", null)],
        leilao_classificacao: [row("leilao_classificacao", { lc_id: "ID-CLASSIFICACAO" })],
        leilao_veiculos: [row("leilao_veiculos", { lv_id: "ID-LOTE", lv_id_veic: "ID-VEICULO" })],
      },
      vehicleItems: [
        { vei_id: "ID-ITEM", vei_id_veic: "ID-VEICULO", vei_travado: "2020-01-02" },
        { vei_id: "ID-ORFAO", vei_id_veic: "ID-AUSENTE", vei_travado: null },
      ],
    },
  } satisfies RunLegacyImportInput;

  const results = new InMemoryLegacyReconciliationRepository();
  const reconciliation = new LegacyReconciliationService(results);
  const records = new Set<string>();
  let archived = 0;
  let batch: LegacyImportBatch = {
    id: batchId, tenant_id: tenantId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
    transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
    source_organization_map_version: input.sourceOrganizationMapVersion, state: "planned", checkpoint: null,
    target_yard_legacy_id: null, dry_run: false,
    rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
    started_at: null, finished_at: null, operator_id: null, created_by: null, updated_by: null,
    created_at: new Date(), updated_at: new Date(),
  };
  const repository = {
    m06Reconciliation: reconciliation,
    createBatch: async () => batch,
    findBatch: async () => batch,
    listTenantBranches: async () => [{ id: branchId, kind: "FILIAL", status: "active" }],
    readLegacyImportBranchBinding: async () => null,
    countOpenBlockingIssues: async () => 0,
    commitTable: async () => ({ batch, records: [] }),
    resumeBatch: async (_tenant, _batchId, { checkpoint, state }) => {
      batch = { ...batch, checkpoint: checkpoint as LegacyImportBatch["checkpoint"], state };
      return batch;
    },
    projectM05Presentations: async (tenant, projection) => {
      const counters = await projectLegacyM05Presentations({
        ...projection,
        records: projection.sourceRecords.map(({ sourceKey, integritySha256 }) => ({
          id: sourceKey, sourceKey, payloadHash: integritySha256, payload: presentation,
        })),
      }, {
        findExistingProjection: async () => null,
        resolveCandidates: async () => [],
        persist: async () => { throw new Error("a apresentação histórica não gera obrigação"); },
        hold: async issue => { throw new Error(issue.issueCode); },
      });
      await reconciliation.generate(tenant, null, {
        batchId: projection.importBatchId, tables: counters.tables, money: [], fiscal: [], media: [], parity: [],
      });
      return counters;
    },
    projectM06Archive: async (_tenant, projection) => {
      const result = await archiveLegacyM06(projection, {
        archive: async ({ sourceKey }) => {
          const created = !records.has(sourceKey);
          records.add(sourceKey);
          return created;
        },
        projectEvent: async () => {},
        hold: async () => {},
        hasMap: async () => false,
      });
      archived = result.archived;
      return result;
    },
  } satisfies Partial<LegacyImportRepository>;
  const runner = new LegacyImportBatchRunner(repository as LegacyImportRepository);
  assert.equal(records.size, 0);
  assert.deepEqual(await results.list(tenantId, batchId), []);
  assert.equal((await runner.run(input)).state, "done");
  assert.equal(archived, 5);
  const saved = await results.list(tenantId, batchId);
  assert.equal(saved.length, 5);
  const counts = saved.find(({ dimension }) => dimension === "counts")!;
  assert.equal(counts.generated_by, actorUserId);
  assert.equal(counts.status, "ready");
  const result = counts.result as { data: {
    tables: { sourceTable: string; sourceCount: number; preservedCount: number; heldCount: number; closed: boolean }[];
    closedTables: number; missingKeys: number; unexpectedKeys: number;
  }; blockers: unknown[] };
  assert.equal(result.data.tables.length, 20);
  assert.equal(result.data.closedTables, 20);
  assert.equal(result.data.missingKeys, 0);
  assert.equal(result.data.unexpectedKeys, 0);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(Object.fromEntries(result.data.tables.filter(({ sourceCount }) => sourceCount > 0)
    .map(({ sourceTable, sourceCount, preservedCount, heldCount }) => [sourceTable, [sourceCount, preservedCount, heldCount]])), {
    "m06:leilao_nome:trabalho": [1, 1, 0],
    "m06:leilao_nome:historico": [1, 1, 0],
    "m06:leilao_nome:espera": [1, 0, 1],
    "m06:leilao_classificacao:acervo": [1, 1, 0],
    "m06:leilao_veiculos:espera": [1, 0, 1],
    "m06:veiculos_itens:acervo": [1, 1, 0],
    "m06:veiculos_itens:espera": [1, 0, 1],
  });
  assert.doesNotMatch(JSON.stringify(saved.map(({ result }) => result)), /ID-|NOME-SINTETICO-PRIVADO|2020-01-02|sourceKeys|heldKeys|payload/);

  assert.equal((await runner.run({ ...input, existingBatchId: batchId })).state, "done");
  assert.equal(archived, 0);
  assert.deepEqual(await results.list(tenantId, batchId), saved);

  const presentationTable = "veiculos_apresentar";
  const fields = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[presentationTable].payloadFields;
  const presentation = { ...Object.fromEntries(fields.map(field => [field, null])), ve_id: "1", ve_apagado: "S" };
  const replacedTable = tables.at(-1)!.name;
  const combinedTables = [...tables.slice(0, -1), { name: presentationTable, keyColumns: ["ve_id"], rows: [presentation] }];
  const combinedBatchId = "00000000-0000-4000-8000-000000000005";
  batch = { ...batch, id: combinedBatchId, state: "planned", checkpoint: null };
  assert.equal((await runner.run({
    ...input,
    columns: [...columns.filter(({ table }) => table !== replacedTable), ...fields.map(column => ({
      itemId: `${presentationTable}.${column}`, description: "", usage: "", table: presentationTable, column, destination: "historical_record" as const,
    }))],
    tables: combinedTables,
    manifest: Object.fromEntries(combinedTables.map(({ name, rows }) => [name, rows.length])),
    m05PresentationsProjection: {},
  })).state, "done");
  const combinedReports = await results.list(tenantId, combinedBatchId);
  assert.equal(combinedReports.length, 10);
  assert.deepEqual(combinedReports.filter(({ dimension }) => dimension === "counts").map(({ report_version, result }) => [
    report_version,
    (result as typeof counts.result & { data: { tables: { sourceCount: number }[] } }).data.tables.reduce((sum, row) => sum + row.sourceCount, 0),
  ]), [["legacy_reconciliation@1", 1], ["legacy_reconciliation_m06@1", 7]]);
  assert.deepEqual(await results.list(tenantId, batchId), saved);
});
