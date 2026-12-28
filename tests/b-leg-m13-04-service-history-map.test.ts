import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import {
  payloadSchemaVersion,
  type LegacyArchiveSourceTable,
} from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  composeM03Archive, composeM03CatalogWork, type M03ArchiveInput, type M03ArchiveSource,
} from "../src/modules/legacy-import/importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../src/modules/legacy-import/importers/m03.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import {
  resolveHistoricalServiceMap,
  type HistoricalServiceMapRow,
} from "../src/modules/reports/billing/billing-service-history-map.js";

const origin = { tenant_id: "tenant-test", source_system: "patio_legacy" };
const firstId = "114ef37b-1e5f-4fa4-9b4c-9eb5ee2b74f1";
const secondId = "a347845c-6a41-4b83-b679-e9c4840207e6";

function archive(source_table: LegacyArchiveSourceTable, key: string, payload: Record<string, unknown>) {
  return { source_table, source_key: encodeURIComponent(key), payload_schema_version: payloadSchemaVersion(source_table), payload };
}

function evidence(key: string) {
  const sectorId = "sector/" + key;
  return {
    item: archive("veiculos_itens", "1", {
      vei_empresa: 7, vei_id_planilha_setor: sectorId, vei_item: key, vei_descricao: "Apoio",
    }),
    sectors: [archive("itens_planilha_setor", sectorId, {
      its_id: sectorId, its_empresa: "7", its_item: key, its_apagado: "N",
    })],
    catalogs: [archive("itens_planilha", key, {
      it_id: key, it_empresa: "7", it_descricao: "Apoio", it_apagado: "N",
    })],
  };
}

function mapping(source_key: string, target_id: string): HistoricalServiceMapRow {
  return { ...origin, source_key, target_id, source_table: "itens_planilha", target_model: "ServiceCatalog", relation_type: "1:1" };
}

const key = "A|%2F";
const otherKey = "A|/";
const maps = [mapping(key, firstId), mapping(otherKey, secondId)];

test("T-H1 escritor M03 arquiva a empresa da origem e o UUID gravado resolve", async () => {
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => {
      const [table, column, description, usage] = line.split(";");
      return { itemId: table + "." + column, description, usage };
    });
  const rows = { itens_planilha: [{ it_id: key, it_empresa: "7", it_descricao: "Serviço fonte", it_apagado: "N" }] };
  const manifest = Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
    table, table === "itens_planilha" ? rows.itens_planilha.length : 0,
  ])) as M03ArchiveSource["manifest"];
  const page = composeM03Archive(origin.source_system, { inventory, rows, manifest }, new Map(), new Map(), {});
  const [work] = composeM03CatalogWork(page, new Map([[key, {
    category: "Apoio", serviceType: "outro", pricingMode: "on_estimate", isVehicleService: false,
  }]]));
  assert.ok(work);

  const input: M03ArchiveInput = {
    importBatchId: randomUUID(), sourceSystem: origin.source_system, sourceSnapshot: "synthetic",
    extractorVersion: "test", transformerVersion: "test", dictionaryVersion: "test", scope: "archive",
    page, identity: "m03-archive", expected: null, complete: true,
  };
  const batch = {
    id: input.importBatchId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
    transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
    checkpoint: {}, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
  };
  const archives: Array<Prisma.HistoricalRecordCreateManyInput & { id: string }> = [];
  const writtenMaps: Prisma.LegacyRecordMapCreateManyInput[] = [];
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ locked: 1 }],
    legacyImportBatch: {
      findFirst: async () => batch,
      update: async ({ data }: { data: Partial<typeof batch> }) => Object.assign(batch, data),
    },
    historicalRecord: {
      createManyAndReturn: async ({ data }: { data: Prisma.HistoricalRecordCreateManyInput[] }) => {
        archives.push(...data.map((record) => ({ ...record, id: randomUUID() })));
        return archives;
      },
      findFirstOrThrow: async () => archives[0],
      findUniqueOrThrow: async () => archives[0],
    },
    legacyRecordMap: {
      findFirst: async () => null,
      createMany: async ({ data }: { data: Prisma.LegacyRecordMapCreateManyInput[] }) => writtenMaps.push(...data),
      create: async ({ data }: { data: Prisma.LegacyRecordMapCreateManyInput }) => writtenMaps.push(data),
    },
    serviceCatalog: {
      findUnique: async () => null,
      create: async ({ data }: { data: Prisma.ServiceCatalogCreateInput }) => ({ ...data, id: firstId }),
    },
  };
  const client = { $transaction: (run: (transaction: typeof tx) => Promise<unknown>) => run(tx) } as unknown as PrismaClient;
  const writer = new PrismaLegacyImportRepository(client);
  await writer.projectM03Archive(origin.tenant_id, input);
  await writer.projectM03Work(origin.tenant_id, {
    ...input, row: work, identity: "m03-work", archiveIdentity: input.identity,
  }, { batchId: input.importBatchId, ownerToken: randomUUID(), generation: 1n });

  const [catalog] = archives;
  assert.ok(catalog);
  assert.equal(catalog.payload_schema_version, "itens_planilha@3");
  assert.deepEqual(catalog.payload, rows.itens_planilha[0]);
  assert.equal(catalog.branch_id, null);
  assert.equal(writtenMaps.length, 2);
  const inputEvidence = evidence(key);
  assert.deepEqual(resolveHistoricalServiceMap(origin, {
    ...inputEvidence, catalogs: [catalog],
  }, writtenMaps), { kind: "resolved", serviceId: firstId });
});

test("T-H1-1 homônimos resolvem UUIDs distintos pela chave exata do mapa", () => {
  const unrelated = [
    { ...mapping(key, secondId), target_model: "HistoricalRecord" },
    { ...mapping(key, secondId), tenant_id: "other-tenant" },
    { ...mapping(key, secondId), source_system: "other-source" },
    { ...mapping(key, secondId), source_table: "itens_planilha_setor" },
    { ...mapping(key, secondId), relation_type: "1:N" },
  ];
  assert.deepEqual(resolveHistoricalServiceMap(origin, evidence(key), [...maps, ...unrelated]),
    { kind: "resolved", serviceId: firstId });
  assert.deepEqual(resolveHistoricalServiceMap(origin, evidence(otherKey), maps),
    { kind: "resolved", serviceId: secondId });
});

test("T-H1-2 origem ausente, divergente ou ambígua e mapa ausente ou ambíguo ficam pendentes", () => {
  const input = evidence(key);
  const [sector] = input.sectors;
  const [catalog] = input.catalogs;
  const cases = [
    [{ ...input, item: null }, "item_missing"],
    [{ ...input, sectors: [] }, "sector_missing"],
    [{ ...input, sectors: [sector!, sector!] }, "sector_ambiguous"],
    [{ ...input, catalogs: [] }, "catalog_missing"],
    [{ ...input, catalogs: [catalog!, catalog!] }, "catalog_ambiguous"],
    [{ ...input, sectors: [{ ...sector!, payload: { ...sector!.payload, its_id: "other" } }] }, "sector_mismatch"],
    [{ ...input, sectors: [{ ...sector!, payload: { ...sector!.payload, its_empresa: "8" } }] }, "sector_mismatch"],
    [{ ...input, catalogs: [{ ...catalog!, payload: { ...catalog!.payload, it_empresa: "8" } }] }, "catalog_mismatch"],
    [{ ...input, catalogs: [{ ...catalog!, payload: { ...catalog!.payload, it_empresa: undefined } }] }, "catalog_company_missing"],
    [{ ...input, catalogs: [{
      ...catalog!, payload_schema_version: "itens_planilha@2",
      payload: { ...catalog!.payload, it_empresa: undefined },
    }] }, "catalog_company_missing"],
    [{ ...input, catalogs: [{ ...catalog!, payload_schema_version: "itens_planilha@9" }] }, "catalog_mismatch"],
  ] as const;
  for (const [rows, reason] of cases) {
    assert.deepEqual(resolveHistoricalServiceMap(origin, rows, maps), { kind: "pending_review", reason });
  }
  assert.deepEqual(resolveHistoricalServiceMap(origin, input, [mapping(otherKey, secondId)]),
    { kind: "pending_review", reason: "map_missing" });
  assert.deepEqual(resolveHistoricalServiceMap(origin, input, [...maps, mapping(key, secondId)]),
    { kind: "pending_review", reason: "map_ambiguous" });
});

test("T-H1-2 item do setor precisa concordar com vei_item", () => {
  const input = evidence(key);
  const sector = input.sectors[0]!;
  assert.deepEqual(resolveHistoricalServiceMap(origin, {
    ...input, sectors: [{ ...sector, payload: { ...sector.payload, its_item: otherKey } }],
  }, maps), { kind: "pending_review", reason: "sector_mismatch" });
});
