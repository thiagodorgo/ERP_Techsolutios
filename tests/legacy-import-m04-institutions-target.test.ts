import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { m04CheckpointOf, prepareM04Archive } from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";

const tenantId = "00000000-0000-4000-8000-000000000001";
const sourceSystem = "synthetic-m04";
const identity = {
  sourceSnapshot: "one", extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture",
};
const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });

type Row = Record<string, unknown>;
type Query = { where: Row };
type Write = { data: Row };

function memoryExecutor() {
  const institutions: Row[] = [
    { tenant_id: tenantId, name: "Catálogo Local" },
    { tenant_id: null, name: "Catálogo Global" },
  ];
  const records: Row[] = [];
  const maps: Row[] = [];
  const issues: Row[] = [];
  let batch: Row;
  const matching = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => row[key] === value);
  const create = (store: Row[], prefix: string) => async ({ data }: Write) => {
    const item = { ...data, id: `${prefix}-${store.length}`, created_at: new Date(0), updated_at: new Date(0) };
    store.push(item);
    return item;
  };
  const prove = () => ({});
  const client = {
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      return work({
        $executeRaw: async () => 0,
        $queryRaw: async () => [{ locked: 1 }],
        legacyImportBatch: {
          findFirst: async () => batch,
          update: async ({ data }: Write) => (batch = { ...batch, ...data }),
        },
        historicalRecord: {
          create: create(records, "archive"),
          findUnique: async ({ where }: Query) => {
            const key = where.tenant_id_source_table_source_key as Row;
            const item = records.find((record) => matching(record, key));
            return item ? { ...item, links: [] } : null;
          },
        },
        legacyRecordMap: {
          create: create(maps, "map"),
          findMany: async ({ where }: Query) => maps.filter((item) => matching(item, where)),
          findUnique: async ({ where }: Query) => maps.find((item) =>
            matching(item, where.tenant_id_source_system_source_table_source_key_target_model_target_id as Row)) ?? null,
        },
        legacyImportIssue: {
          create: create(issues, "issue"),
          findFirst: async ({ where }: Query) => issues.find((item) =>
            item.source_key_ref === where.source_key_ref && item.issue_code === where.issue_code) ?? null,
        },
        financialInstitution: {
          create: create(institutions, "institution"),
          findFirst: async ({ where }: Query) => institutions.find((item) => where.OR
            ? (item.name as string).toLowerCase() === (where.name as { equals: string }).equals.toLowerCase()
              && (where.OR as Row[]).some((scope) => matching(item, scope))
            : matching(item, where)) ?? null,
        },
      });
    },
  };
  const repository = new PrismaLegacyImportRepository(client as unknown as PrismaClient,
    undefined, undefined, undefined, undefined, undefined, prove);
  repository.findBatch = async () => batch as unknown as Awaited<ReturnType<typeof repository.findBatch>>;

  async function run(importBatchId: string, financialInstitutions?: true) {
    const rows = {
      financeiras: [
        { sourceKey: "001", row: { fn_id: "001", fn_nome: " Aurora " } },
        { sourceKey: "002", row: { fn_id: "002", fn_nome: "Horizonte" } },
        { sourceKey: "003", row: { fn_id: "003", fn_nome: " " } },
        { sourceKey: "004", row: { fn_id: "004", fn_nome: "HORIZONTE" } },
        { sourceKey: "005", row: { fn_id: "005", fn_nome: "CATÁLOGO LOCAL" } },
        { sourceKey: "006", row: { fn_id: "006", fn_nome: "CATÁLOGO GLOBAL" } },
      ],
    };
    const projection = { inventory, rows, manifest: { financeiras: rows.financeiras.length }, financialInstitutions };
    const prepared = prepareM04Archive(tenantId, sourceSystem, identity, projection, prove);
    batch = {
      id: importBatchId, tenant_id: tenantId, source_snapshot: identity.sourceSnapshot,
      extractor_version: identity.extractorVersion, transformer_version: identity.transformerVersion,
      dictionary_version: identity.dictionaryVersion, source_organization_map_version: null,
      target_yard_legacy_id: null, scope: "finance", checkpoint: { m04: prepared.initial },
      rows_read: 0n, rows_written: 0n, rows_held: 0n,
    };
    return repository.projectM04Archive(tenantId, {
      ...identity, ...projection, prepared, sourceSystem, importBatchId, scope: "finance",
    }, { batchId: importBatchId, ownerToken: "owner", generation: 1n });
  }
  return { institutions, records, maps, issues, run };
}

test("T-10/T-11 · executor M04 cria por fn_id, guarda esperas e reusa o mapa em outro lote", async () => {
  const memory = memoryExecutor();
  const first = await memory.run("first", true);
  assert.equal(first.rows_held, 5n);
  assert.equal(first.rows_written, 1n);
  assert.equal(m04CheckpointOf(first.checkpoint)?.nextUnitIndex, 6);
  assert.deepEqual(memory.institutions.slice(2).map(({ tenant_id, name }) => [tenant_id, name]), [[tenantId, "Aurora"]]);
  const targets = memory.maps.filter(({ target_model }) => target_model === "FinancialInstitution");
  assert.deepEqual(targets.map(({ source_table, source_key, relation_type, target_id }) =>
    [source_table, source_key, relation_type, target_id]), [["financeiras", "001", "1:1", memory.institutions[2]?.id]]);
  const legacyMap = new Map(memory.maps.filter(({ target_model }) => target_model === "HistoricalRecord")
    .map(({ target_id, source_key }) => [target_id, source_key]));
  assert.deepEqual(memory.issues.map(({ source_table, reason }) => [source_table, reason]), [
    ["m04fin__financeiras", "m04_conflito_de_cadastro"],
    ["m04fin__financeiras", "m04_par_incompleto"],
    ["m04fin__financeiras", "m04_conflito_de_cadastro"],
    ["m04fin__financeiras", "m04_conflito_de_cadastro"],
    ["m04fin__financeiras", "m04_conflito_de_cadastro"],
  ]);
  assert.deepEqual(memory.records.map(({ id, payload }) => [legacyMap.get(id), (payload as Row).fn_id]),
    ["001", "002", "003", "004", "005", "006"].map((key) => [key, key]));
  assert.deepEqual(memory.issues.map(({ source_key_ref }) => source_key_ref),
    memory.records.slice(1).map(({ source_key }) => legacyIssueKeyRef(sourceSystem, "m04fin__financeiras", String(source_key))));
  const before = structuredClone([memory.institutions, memory.maps, memory.issues, memory.records]);
  const replay = await memory.run("second", true);
  assert.equal(replay.rows_held, 5n);
  assert.equal(m04CheckpointOf(replay.checkpoint)?.replayed, 1);
  assert.deepEqual([memory.institutions, memory.maps, memory.issues, memory.records], before);
});

test("M04 A conserva o cursor e só arquiva sem habilitação de cadastro", async () => {
  const memory = memoryExecutor();
  const archived = await memory.run("archive");
  assert.equal(archived.rows_written, 6n);
  assert.equal(memory.institutions.length, 2);
  assert.equal(memory.maps.length, 6);
  assert.equal(memory.issues.length, 0);
});
