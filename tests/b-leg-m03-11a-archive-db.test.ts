import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { M03ArchiveSource } from "../src/modules/legacy-import/importers/m03.import.js";
import type { M03SourceTable } from "../src/modules/legacy-import/importers/m03.js";

const url = process.env.DATABASE_URL;
const client = url ? createPrismaClient(url) : undefined;
const tenants: string[] = [];

after(async () => {
  if (!client) return;
  try {
    for (const tenantId of tenants) {
      const where = { tenant_id: tenantId };
      await client.historicalLink.deleteMany({ where });
      await client.legacyRecordMap.deleteMany({ where });
      await client.legacyImportIssue.deleteMany({ where });
      await client.historicalRecord.deleteMany({ where });
      await client.legacyImportBatch.deleteMany({ where });
      await client.tenant.delete({ where: { id: tenantId } });
    }
  } finally {
    await client.$disconnect();
  }
});

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [table, column, description, usage] = line.split(";");
    return { itemId: table + "." + column, description, usage };
  });
const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }));
const tables = [...new Set(columns.map((column) => column.table))].map((name) => ({
  name, keyColumns: [], rows: [],
}));

function row(table: M03SourceTable, values: Record<string, unknown>) {
  return { ...Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith(table + "."))
    .map(({ itemId }) => [itemId.split(".")[1], null])), ...values };
}

async function setup(rows: M03ArchiveSource["rows"]) {
  const suffix = randomUUID();
  const tenant = await client!.tenant.create({ data: { name: "Acervo sintético M03", slug: "m03-f11a-" + suffix } });
  tenants.push(tenant.id);
  const repository = new PrismaLegacyImportRepository(client!);
  const runner = new LegacyImportBatchRunner(repository);
  const input: RunLegacyImportInput = {
    tenantId: tenant.id, sourceSystem: "patio_legacy", sourceSnapshot: suffix,
    extractorVersion: "extractor-test", transformerVersion: "transformer-test", dictionaryVersion: "dic-test", scope: "archive",
    columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    m03Projection: { inventory, rows },
  };
  return { runner, input, repository, tenantId: tenant.id };
}

test("M03 archive replay preserves one historical row and one source map", { skip: !url }, async () => {
  const h = await setup({ itens_planilha: [row("itens_planilha", { it_id: "1", it_descricao: "Diária sintética" })] });
  const batch = await h.runner.run(h.input);
  const replay = await h.runner.run({ ...h.input, existingBatchId: batch.id });
  assert.equal(replay.rows_read, 1n);
  assert.equal(replay.rows_written, 1n);
  assert.equal(await client!.historicalRecord.count({ where: { tenant_id: h.tenantId, source_table: "itens_planilha" } }), 1);
  assert.equal(await client!.legacyRecordMap.count({ where: { tenant_id: h.tenantId, source_table: "itens_planilha", source_key: "1" } }), 1);
});

test("M03 removes card security codes and retains only masked card numbers across import outputs", { skip: !url }, async () => {
  const pan = ["4111", "1111", "1111", "1111"].join("");
  const h = await setup({ conta_corrente: [row("conta_corrente", {
    cc_id: "2", cc_status_nome: "Pendente", cc_json: JSON.stringify({ card: { number: pan, cvv: 473 } }),
    cc_cart_token: "synthetic-token",
  })] });
  await h.runner.run(h.input);
  const stored = await client!.historicalRecord.findFirstOrThrow({ where: { tenant_id: h.tenantId, source_table: "conta_corrente" } });
  const payload = stored.payload as Record<string, unknown>;
  assert.equal(payload.card_last4, "************1111");
  for (const key of ["cc_json", "cc_cart_num", "cc_cart_token"]) assert.equal(Object.hasOwn(payload, key), false);
  assert.equal(JSON.stringify(payload).includes(pan), false);
  assert.equal(JSON.stringify(payload).includes("473"), false);
  assert.equal(JSON.stringify(payload).includes("synthetic-token"), false);
});

test("M03 holds two malformed amounts and imports the valid row", { skip: !url }, async () => {
  const h = await setup({ conta_corrente: [
    row("conta_corrente", { cc_id: "1", cc_saldo: "1.234,56" }),
    row("conta_corrente", { cc_id: "2", cc_saldo: "1.234" }),
    row("conta_corrente", { cc_id: "3", cc_saldo: "1234.56" }),
  ] });
  await assert.rejects(h.runner.run(h.input), /legacy_import_blocking_issues_open/);
  const scope = { tenant_id: h.tenantId, source_table: "conta_corrente" };
  const issues = await client!.legacyImportIssue.findMany({ where: { ...scope, issue_code: "MONEY_UNEXPLAINED" } });
  assert.equal(new Set(issues.map(({ source_key_ref }) => source_key_ref)).size, 2);
  const records = await client!.historicalRecord.findMany({ where: scope, orderBy: { source_key: "asc" } });
  assert.equal(records.length, 3);
  assert.equal((records[2]!.payload as Record<string, unknown>).cc_saldo, "123456");
  const batch = await client!.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId } });
  assert.equal(batch.rows_read, 3n);
  assert.equal(batch.rows_written, 1n);
  assert.equal(batch.rows_held, 2n);
});

test("M03 holds a safe value from a formerly empty field and continues the batch", { skip: !url }, async () => {
  const h = await setup({ conta_corrente: [
    row("conta_corrente", { cc_id: "1", cc_pix_id: "referencia-sintetica", cc_cart_token: "token-sintetico" }),
    row("conta_corrente", { cc_id: "2", cc_saldo: "12.50" }),
  ] });
  await assert.rejects(h.runner.run(h.input), /legacy_import_blocking_issues_open/);
  const batch = await client!.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId } });
  await assert.rejects(h.runner.run({ ...h.input, existingBatchId: batch.id }), /legacy_import_blocking_issues_open/);
  const records = await client!.historicalRecord.findMany({ where: { tenant_id: h.tenantId }, orderBy: { source_key: "asc" } });
  assert.equal(records.length, 2);
  assert.equal((records[0]!.payload as Record<string, unknown>).cc_pix_id, "referencia-sintetica");
  assert.equal(JSON.stringify(records[0]!.payload).includes("token-sintetico"), false);
  assert.equal(batch.rows_held, 1n);
});

test("M03 archive route error rolls back archive map issue and checkpoint", { skip: !url }, async () => {
  const h = await setup({ conta_corrente: [
    row("conta_corrente", { cc_id: "1", cc_cart_token: "synthetic-token" }),
    row("conta_corrente", { cc_id: "2" }),
  ] });
  const commit = h.repository.projectM03Archive.bind(h.repository);
  h.repository.projectM03Archive = (tenantId, input, lease) => commit(tenantId, {
    ...input,
    page: input.page.map((entry, i) => i === 0 ? entry : ({
      ...entry, record: { ...entry.record, recordMaps: [{ sourceTable: "conta_corrente", sourceKey: "", relationType: "1:1" }] },
    })),
  }, lease);
  await assert.rejects(h.runner.run(h.input), { reason: "source_key_required" });
  const where = { tenant_id: h.tenantId };
  assert.equal(await client!.historicalRecord.count({ where }), 0);
  assert.equal(await client!.legacyRecordMap.count({ where }), 0);
  assert.equal(await client!.legacyImportIssue.count({ where }), 0);
  const batch = await client!.legacyImportBatch.findFirstOrThrow({ where });
  assert.equal("m03" in (batch.checkpoint as Record<string, unknown>), false);
  assert.equal(batch.rows_read, 0n);
});
