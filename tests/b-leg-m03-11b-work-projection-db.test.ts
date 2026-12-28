import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { M03ArchiveSource, M03CatalogCriteria, M03WorkCheckpoint } from "../src/modules/legacy-import/importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../src/modules/legacy-import/importers/m03.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const client = url ? createPrismaClient(url) : undefined;
const tenants: string[] = [];
let role: Promise<EphemeralRole> | undefined;

after(async () => {
  if (!client) return;
  try {
    for (const tenantId of tenants) {
      const where = { tenant_id: tenantId };
      await client.legacyImportTenantLease.deleteMany({ where });
      await client.legacyRecordMap.deleteMany({ where });
      await client.legacyImportIssue.deleteMany({ where });
      await client.historicalRecord.deleteMany({ where });
      await client.legacyImportBatch.deleteMany({ where });
      await client.serviceCatalog.deleteMany({ where });
      await client.tenant.delete({ where: { id: tenantId } });
    }
  } finally {
    try { if (role) await (await role).drop(); } finally { await client.$disconnect(); }
  }
});

const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }));
const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [table, column, description, usage] = line.split(";");
    return { itemId: table + "." + column, description, usage };
  });
const sourceSystem = "patio_legacy";
const approved = {
  category: "Apoio", serviceType: "outro", pricingMode: "on_estimate", isVehicleService: false,
} satisfies M03CatalogCriteria;

function item(it_id: string, it_descricao: string, it_apagado: string | null = "N") {
  return { it_id, it_descricao, it_apagado };
}

async function setup(rows: readonly ReturnType<typeof item>[], catalogCriteria: ReadonlyMap<string, M03CatalogCriteria>) {
  const suffix = randomUUID();
  const admin = client!;
  const tenant = await admin.tenant.create({ data: { name: "Catálogo sintético M03", slug: "m03-f11b-" + suffix } });
  tenants.push(tenant.id);
  const appClient = (await (role ??= createEphemeralRole(admin, url!))).client;
  const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
    name,
    keyColumns: name === "itens_planilha" ? ["it_id"] : [],
    rows: name === "itens_planilha" ? rows.map(({ it_id }) => ({
      it_id, it_franquia: "0.90", it_cobranca_max: "12.34",
    })) : [],
  }));
  const input: RunLegacyImportInput = {
    tenantId: tenant.id, sourceSystem, sourceSnapshot: suffix,
    extractorVersion: "extractor-test", transformerVersion: "transformer-test", dictionaryVersion: "dic-test", scope: "archive",
    columns, tables, manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
    m03Projection: {
      inventory, rows: { itens_planilha: rows }, catalogCriteria,
      manifest: Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
        table, table === "itens_planilha" ? rows.length : 0,
      ])) as M03ArchiveSource["manifest"],
    },
  };
  const where = { tenant_id: tenant.id };
  return { admin, appClient, input, where, runner: new LegacyImportBatchRunner(new PrismaLegacyImportRepository(appClient)) };
}

function workCheckpoint(checkpoint: unknown): M03WorkCheckpoint {
  return (checkpoint as { m03Work: M03WorkCheckpoint }).m03Work;
}

test("T-11B-04 replay reuses the exact map, preserves terms and never deduces price", { skip: !url }, async () => {
  const h = await setup([item("00|7", "  Apoio  "), item("008", "Excluído", "S")], new Map([["00|7", approved]]));
  const first = await h.runner.run(h.input);
  const sameBatch = await h.runner.run({ ...h.input, existingBatchId: first.id });
  assert.equal(sameBatch.rows_written, 2n);
  assert.deepEqual(workCheckpoint(sameBatch.checkpoint), workCheckpoint(first.checkpoint));

  const newBatch = await h.runner.run(h.input);
  assert.equal(workCheckpoint(newBatch.checkpoint).reused, 1);
  const maps = await h.admin.legacyRecordMap.findMany({ where: { ...h.where, target_model: "ServiceCatalog" } });
  assert.deepEqual(maps.map(({ source_key, relation_type }) => [source_key, relation_type]), [["00|7", "1:1"]]);
  const catalog = await h.admin.serviceCatalog.findMany({ where: h.where });
  assert.deepEqual(catalog.map((service) => [
    service.id, service.name, service.category, service.service_type, service.pricing_mode, service.is_vehicle_service,
    service.base_price, service.free_allowance?.toString(), service.quantity_cap?.toString(),
  ]), [[maps[0]!.target_id, "Apoio", "Apoio", "outro", "on_estimate", false, null, "0.9", "12.34"]]);
  assert.equal(await h.admin.historicalRecord.count({ where: h.where }), 2);
});

test("F11b retains incomplete criteria, existing names and every duplicate in the source", { skip: !url }, async () => {
  const h = await setup([
    item("001", "Sem categoria"), item("002", "Já existe"), item("003", " Repetido "), item("004", "Repetido"),
    item("005", "Sem preço fixo"),
  ], new Map([
    ["001", { ...approved, category: undefined }],
    ["002", approved], ["003", approved], ["004", approved], ["005", { ...approved, pricingMode: "fixed" }],
  ]));
  const existing = await h.admin.serviceCatalog.create({
    data: {
      ...h.where, name: "Já existe", category: "Apoio", service_type: "outro",
      pricing_mode: "on_estimate", is_vehicle_service: false,
    },
  });
  const batch = await h.runner.run(h.input);
  assert.equal(workCheckpoint(batch.checkpoint).held, 5);
  assert.deepEqual(await h.admin.serviceCatalog.findMany({ where: h.where, select: { id: true } }), [{ id: existing.id }]);
  assert.equal(await h.admin.legacyRecordMap.count({ where: { ...h.where, target_model: "ServiceCatalog" } }), 0);
  const issues = await h.admin.legacyImportIssue.findMany({ where: h.where });
  assert.equal(issues.length, 5);
  const byKey = new Map(issues.map((issue) => [issue.source_key_ref, issue]));
  for (const [key, field] of [["001", "category"], ["005", "base_price"]] as const) {
    const issue = byKey.get(legacyIssueKeyRef(sourceSystem, "itens_planilha", key));
    assert.ok(issue);
    assert.equal(issue.issue_code, "hold_missing_criteria");
    assert.ok(issue.reason.includes(field));
  }
  for (const key of ["002", "003", "004"]) {
    const issue = byKey.get(legacyIssueKeyRef(sourceSystem, "itens_planilha", key));
    assert.ok(issue);
    assert.equal(issue.issue_code, "UNKNOWN_CODE");
    assert.match(issue.reason, /Nome de serviço repetido/);
  }
});

test("T-11B-TX rolls back destination, map and cursor while retaining the confirmed archive and prior unit", { skip: !url }, async () => {
  const h = await setup([item("007", "Primeiro"), item("008", "Segundo")], new Map([["007", approved], ["008", approved]]));
  const faultBetweenDestinationAndMap = new Error("falha sintética antes do mapa");
  const faultAfterCursor = new Error("falha sintética após a escrita do cursor");
  let stage: "map" | "cursor" = "map";
  const faulty = h.appClient.$extends({
    query: {
      legacyRecordMap: {
        create({ args, query }) {
          if (stage === "map" && args.data.target_model === "ServiceCatalog" && args.data.source_key === "008") {
            throw faultBetweenDestinationAndMap;
          }
          return query(args);
        },
      },
      legacyImportBatch: {
        async update({ args, query }) {
          const saved = await query(args);
          const next = (args.data.checkpoint as { m03Work?: M03WorkCheckpoint } | undefined)?.m03Work;
          if (stage === "cursor" && next?.lastKey === "008") throw faultAfterCursor;
          return saved;
        },
      },
    },
  });
  const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(faulty as unknown as PrismaClient));
  const readBatch = () => h.admin.legacyImportBatch.findFirstOrThrow({ where: h.where });
  async function assertRolledBack(batch: Awaited<ReturnType<typeof readBatch>>) {
    assert.equal(batch.state, "failed");
    assert.equal(workCheckpoint(batch.checkpoint).lastKey, "007");
    assert.equal(workCheckpoint(batch.checkpoint).complete, false);
    assert.equal((batch.checkpoint as { m03: { complete: boolean } }).m03.complete, true);
    assert.equal(await h.admin.historicalRecord.count({ where: h.where }), 2);
    assert.deepEqual(await h.admin.serviceCatalog.findMany({ where: h.where, select: { name: true } }), [{ name: "Primeiro" }]);
    assert.deepEqual(await h.admin.legacyRecordMap.findMany({
      where: { ...h.where, target_model: "ServiceCatalog" }, select: { source_key: true },
    }), [{ source_key: "007" }]);
  }

  await assert.rejects(runner.run(h.input), { message: faultBetweenDestinationAndMap.message });
  const failed = await readBatch();
  await assertRolledBack(failed);
  stage = "cursor";
  const retry = { ...h.input, existingBatchId: failed.id };
  await assert.rejects(runner.run(retry), { message: faultAfterCursor.message });
  await assertRolledBack(await readBatch());

  const completed = await h.runner.run(retry);
  assert.deepEqual(workCheckpoint(completed.checkpoint), {
    identity: workCheckpoint(failed.checkpoint).identity, lastKey: "008", created: 2, reused: 0, held: 0, complete: true,
  });
  assert.equal(await h.admin.serviceCatalog.count({ where: h.where }), 2);
  assert.equal(await h.admin.legacyRecordMap.count({ where: { ...h.where, target_model: "ServiceCatalog" } }), 2);
});
