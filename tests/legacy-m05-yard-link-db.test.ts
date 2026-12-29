import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { normalizeLegacySourceKey } from "../src/modules/legacy-import/dictionaries/dictionary.js";
import { LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES, type LegacyM05Table } from "../src/modules/legacy-import/importers/m05.js";
import { createPrismaM08PeopleTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { compileLegacyM08ArchivePlan } from "../src/modules/legacy-import/importers/m08.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-08A-M05-02 exige DATABASE_URL do backend-postgres.");

let admin: PrismaClient;
let role: EphemeralRole;
const tenants: string[] = [];

before(async () => {
  admin = createPrismaClient(connectionString);
  role = await createEphemeralRole(admin, connectionString);
});

after(async () => {
  if (!admin) return;
  const where = { tenant_id: { in: tenants } };
  await admin.legacyImportTenantLease.deleteMany({ where });
  await admin.legacyImportIssue.deleteMany({ where });
  await admin.historicalLink.deleteMany({ where });
  await admin.legacyRecordMap.deleteMany({ where });
  await admin.historicalRecord.deleteMany({ where });
  await admin.legacyImportBatch.deleteMany({ where });
  await admin.yard.deleteMany({ where });
  await admin.user.deleteMany({ where });
  await admin.branch.deleteMany({ where: { tenant_id: { in: tenants } } });
  await admin.tenant.deleteMany({ where: { id: { in: tenants } } });
  await role?.drop();
  await admin.$disconnect();
});

const columns = compileLegacyColumnPlan(
  readFileSync("docs/migracao-legado/inventario-esquema-m14.csv", "utf8").trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }),
);
const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
  name, keyColumns: [columns.find(({ table }) => table === name)!.column], rows: [],
}));
const inventory = LEGACY_M05_TABLES.flatMap((table) => {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
  return [...schema.payloadFields, ...schema.redactedFields].map((column) => ({
    itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "",
  }));
});
const row = (table: LegacyM05Table, key: string, fields: Record<string, unknown> = {}) => ({
  ...Object.fromEntries([
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
  ].map((field) => [field, null])),
  [LEGACY_M05_KEY_COLUMNS[table]]: key,
  ...fields,
});

test("T-08A-M05-02: reparo de lote concluído grava só o vínculo e o checkpoint dedicado", async () => {
  const fx = await fixture();
  const batch = await fx.runner.run({
    ...fx.input,
    m05Projection: { inventory, rows: { patio_split: [row("patio_split", "81", { ps_patio: "71", ps_perc: "100" })] } },
  });
  assert.equal(batch.state, "done");
  const originals = await fx.records();
  const issues = await admin.legacyImportIssue.findMany({ where: { import_batch_id: batch.id }, orderBy: { id: "asc" } });
  assert.equal(originals.length, 1);
  assert.deepEqual(await fx.links(), []);
  const yardId = await fx.addYard();
  await fx.addMap("71", yardId);
  const repair = { tenantId: fx.tenantId, batchId: batch.id, sourceSystem: fx.sourceSystem, source: "patio_split" } as const;

  let wroteLink = false;
  const interrupted = role.client.$extends({
    query: {
      historicalLink: {
        async upsert({ args, query }) {
          const link = await query(args);
          wroteLink = true;
          return link;
        },
      },
      legacyImportBatch: {
        async update({ args, query }) {
          const checkpoint = args.data.checkpoint;
          if (checkpoint && typeof checkpoint === "object" && "m05YardLinkRepair" in checkpoint) {
            assert.ok(wroteLink);
            throw new Error("falha antes do checkpoint de reparo");
          }
          return query(args);
        },
      },
    },
  });
  const interruptedRunner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(interrupted as unknown as PrismaClient));
  await assert.rejects(interruptedRunner.repairM05YardLinks(repair), /falha antes do checkpoint de reparo/);
  assert.deepEqual(await fx.links(), []);
  assert.deepEqual((await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } })).checkpoint, batch.checkpoint);

  const result = { scanned: 1, unresolved: 0 };
  assert.deepEqual(await fx.runner.repairM05YardLinks(repair), result);
  const links = await fx.links();
  assert.deepEqual(links.map((link) => [link.historical_record_id, link.target_entity_id, link.import_batch_id]), [[originals[0]!.id, yardId, batch.id]]);
  const afterRepair = await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } });
  assert.deepEqual(afterRepair.checkpoint, {
    ...(batch.checkpoint as Record<string, unknown>),
    m05YardLinkRepair: { [fx.sourceSystem]: { patio_split: result } },
  });
  assert.deepEqual(await fx.runner.repairM05YardLinks(repair), result);
  assert.deepEqual(await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } }), afterRepair);
  assert.deepEqual(await fx.links(), links);
  assert.deepEqual(await fx.records(), originals);
  assert.deepEqual(await admin.legacyImportIssue.findMany({ where: { import_batch_id: batch.id }, orderBy: { id: "asc" } }), issues);
  assert.equal(await admin.payoutRule.count({ where: { tenant_id: fx.tenantId } }), 0);
});

async function fixture() {
  const suffix = randomUUID();
  const { id: tenantId } = await admin.tenant.create({ data: { name: "M05 vínculo sintético", slug: `m05-vinculo-${suffix}` } });
  tenants.push(tenantId);
  const sourceSystem = "patio_legacy";
  const input: RunLegacyImportInput = {
    tenantId, sourceSystem, sourceSnapshot: "m05-yard-link", scope: "archive",
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1",
    columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    sourceOrganizationMapVersion: "synthetic-v1", sourceOrganizationMap: {},
  };
  const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
  const runner = new LegacyImportBatchRunner(repository);
  const mapBatch = await admin.legacyImportBatch.create({ data: {
    tenant_id: tenantId, source_snapshot: "synthetic-yard-map",
    extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
  } });
  async function addYard() {
    return (await admin.yard.create({ data: {
      tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio sintético", address: "Endereço sintético",
    } })).id;
  }
  async function addMap(sourceKey: string, yardId: string, system = sourceSystem) {
    await admin.legacyRecordMap.create({ data: {
      tenant_id: tenantId, source_system: system, source_table: "patios", source_key: sourceKey,
      source_key_normalized: normalizeLegacySourceKey(sourceKey), target_model: "Yard", target_id: yardId,
      relation_type: "1:1", import_batch_id: mapBatch.id,
    } });
  }
  const records = () => admin.historicalRecord.findMany({ where: { tenant_id: tenantId }, orderBy: { source_key: "asc" } });
  const links = () => admin.historicalLink.findMany({ where: { tenant_id: tenantId }, orderBy: { historical_record_id: "asc" } });
  return { input, runner, tenantId, sourceSystem, mapBatch, addYard, addMap, records, links };
}

test("T-08A-M05-02: import vincula as fontes diretas, preserva o original M08 e completa o lote M05 no replay", async () => {
  const fx = await fixture();
  const yardId = await fx.addYard();
  const otherYardId = await fx.addYard();
  await fx.addMap("71", yardId);
  await fx.addMap("071", otherYardId);
  await fx.addMap("72", otherYardId, "other-synthetic-system");
  await fx.addMap("73", yardId);
  await fx.addMap("73", otherYardId);
  await fx.addMap("74", yardId);
  await fx.addMap("76", yardId);

  const oldPatio = row("patios", "71", { pa_apagado: "S" });
  const otherOriginPatio = row("patios", "76", { pa_apagado: "S" });
  const actor = await admin.user.create({ data: {
    tenant_id: fx.tenantId, name: "Operador sintético", email: `m05-${randomUUID()}@example.test`,
  } });
  const m08 = await createPrismaM08PeopleTarget(role.client as PrismaClient, {
    actor: { tenantId: fx.tenantId, userId: actor.id }, importBatchId: fx.mapBatch.id,
    accessScopeReader: { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } },
  });
  const m08Columns = compileLegacyM08ArchivePlan("patios");
  await m08.runTable("patios", { yardId }, async (target) => {
    for (const [sourceSystem, sourceRow] of [[fx.sourceSystem, oldPatio], ["other-origin", otherOriginPatio]] as const) {
      const { record } = transformLegacyRow({
        sourceSystem, table: "patios", keyColumns: ["pa_id"], columns: m08Columns,
      }, sourceRow);
      await target.archive(record);
    }
  });
  const [older, otherOrigin] = await fx.records();
  assert.ok(older);
  assert.ok(otherOrigin);
  assert.equal(older.import_batch_id, fx.mapBatch.id);
  assert.deepEqual(await fx.links(), []);
  const input = {
    ...fx.input,
    m05Projection: {
      inventory,
      rows: {
        patios: [oldPatio, otherOriginPatio],
        patio_split: [
          row("patio_split", "81", { ps_patio: "71", ps_perc: "100" }),
          row("patio_split", "82", { ps_patio: "72", ps_perc: "100" }),
          row("patio_split", "86", { ps_patio: "74", ps_perc: "100" }),
        ],
        itens_planilha_setor_split: [
          row("itens_planilha_setor_split", "83", { ips_patio: "71", ips_perc: "100" }),
          row("itens_planilha_setor_split", "84", { ips_patio: "73", ips_perc: "100" }),
        ],
        pessoas: [row("pessoas", "85")],
      },
    },
  };
  const batch = await fx.runner.run(input);
  assert.equal(batch.state, "done");
  const originals = await fx.records();
  assert.equal(originals.length, 8);
  assert.deepEqual(originals.find(({ id }) => id === older.id), older);
  assert.deepEqual(originals.find(({ id }) => id === otherOrigin.id), otherOrigin);
  const linkedIds = (keys: string[]) => originals.filter(({ source_key }) => keys.includes(source_key)).map(({ id }) => id).sort();
  const checkLinks = async (keys: string[]) => {
    const links = await fx.links();
    assert.deepEqual(links.map(({ historical_record_id }) => historical_record_id), linkedIds(keys));
    for (const link of links) {
      assert.equal(link.target_entity_id, yardId);
      assert.equal(link.target_entity_type, "Yard");
      assert.equal(link.relation, "record_yard");
      assert.equal(link.match_confidence, "exact");
      assert.equal(link.import_batch_id, batch.id);
    }
    return links;
  };
  await checkLinks(["71", "81", "83", "86"]);
  const held = await admin.legacyImportIssue.findMany({
    where: { tenant_id: fx.tenantId, import_batch_id: batch.id, reason: "Correspondência de pátio ausente." },
  });
  assert.deepEqual(new Set(held.map(({ source_key_ref }) => source_key_ref)), new Set([
    legacyIssueKeyRef(fx.sourceSystem, "patios", "76"),
    legacyIssueKeyRef(fx.sourceSystem, "patio_split", "82"),
    legacyIssueKeyRef(fx.sourceSystem, "itens_planilha_setor_split", "84"),
  ]));

  await fx.addMap("72", yardId);
  await admin.legacyRecordMap.updateMany({
    where: { tenant_id: fx.tenantId, source_system: fx.sourceSystem, source_table: "patios", source_key: "74", target_model: "Yard" },
    data: { target_id: otherYardId },
  });
  const replay = await fx.runner.run({ ...input, existingBatchId: batch.id });
  assert.equal(replay.id, batch.id);
  assert.deepEqual(replay.checkpoint, {
    complete: true, lastTable: "fotos", nextTableIndex: 27,
    m05PayoutSummary: {
      version: 1, rowsRead: 8, rowsArchived: 8, draftsCreated: 0,
      issuesByCode: { M05_E01: 0, M05_E02: 0, M05_E03: 0, M05_E04: 4, M05_E05: 0, M05_E06: 0 },
    },
    issueSummary: {
      openBlocking: 0,
      reasons: [
        { code: "M05_E04", count: 4, reason: "Correspondência de pátio ausente.", severity: "review" },
        { code: "M05_E04", count: 1, reason: "Correspondência de pessoa ausente.", severity: "review" },
      ],
    },
  });
  assert.equal(await admin.legacyImportIssue.count({
    where: {
      tenant_id: fx.tenantId, import_batch_id: batch.id, issue_code: "M05_E04",
      source_key_ref: legacyIssueKeyRef(fx.sourceSystem, "patio_split", "86"), reason: "Correspondência de pátio ausente.",
    },
  }), 1);
  const linked = await checkLinks(["71", "81", "82", "83", "86"]);
  await fx.runner.run({ ...input, existingBatchId: batch.id });
  assert.deepEqual(await fx.links(), linked);
  assert.deepEqual(await fx.records(), originals);
  assert.equal(await admin.payoutRule.count({ where: { tenant_id: fx.tenantId } }), 0);
});

test("T-08A-M05-02 / M-08A-M05-02: falha antes do checkpoint preserva o original e reverte vínculo e novos registros", async () => {
  const fx = await fixture();
  const m05Projection = { inventory, rows: { patio_split: [row("patio_split", "81", { ps_patio: "71", ps_perc: "100" })] } };
  await fx.runner.run({ ...fx.input, m05Projection });
  const originals = await fx.records();
  assert.equal(originals.length, 1);
  assert.deepEqual(await fx.links(), []);
  const yardId = await fx.addYard();
  await fx.addMap("71", yardId);
  const continuation = { ...fx.input, sourceSnapshot: "m05-yard-link-before-projection" };
  const batch = await fx.runner.run(continuation);
  const input: RunLegacyImportInput = {
    ...continuation, existingBatchId: batch.id,
    m05Projection: { inventory, rows: { patio_split: [...m05Projection.rows.patio_split, row("patio_split", "82")] } },
  };
  let writtenLinks = 0;
  const failing = role.client.$extends({
    query: {
      historicalLink: {
        async upsert({ args, query }) {
          const link = await query(args);
          writtenLinks += 1;
          return link;
        },
      },
      legacyImportBatch: {
        async updateMany({ args, query }) {
          const checkpoint = args.data.checkpoint;
          if (checkpoint && typeof checkpoint === "object" && "m05PayoutSummary" in checkpoint) {
            assert.equal(writtenLinks, 1, "o vínculo já foi escrito antes de avançar o checkpoint");
            throw new Error("falha sintética antes do checkpoint M05");
          }
          return query(args);
        },
      },
    },
  });
  await assert.rejects(
    new LegacyImportBatchRunner(new PrismaLegacyImportRepository(failing as unknown as PrismaClient)).run(input),
    /falha sintética antes do checkpoint M05/,
  );
  assert.deepEqual(await fx.links(), []);
  assert.deepEqual(await fx.records(), originals);
  assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: fx.tenantId, source_table: "patio_split", import_batch_id: batch.id } }), 0);
  const failed = await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } });
  assert.equal(failed.state, "failed");
  assert.deepEqual(failed.checkpoint, batch.checkpoint);
  assert.equal((await fx.runner.run(input)).state, "done");
  assert.equal((await fx.links()).length, 1);
});
