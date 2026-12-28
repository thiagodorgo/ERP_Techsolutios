import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { CommitLegacyImportTableInput, LegacyImportLeaseIdentity } from "../src/modules/legacy-import/legacy-import.types.js";

const databaseUrl = process.env.DATABASE_URL;
const skip = !databaseUrl && "Executado no backend-postgres do CI.";
const identity = {
  sourceSystem: "legado-sintético",
  sourceSnapshot: "snapshot-aprovado",
  sourceOrganizationMapVersion: "de-para-aprovado-v1",
  extractorVersion: "v1",
  transformerVersion: "v1",
  dictionaryVersion: "v1",
  scope: "archive",
} as const;

class ObservedRepository extends PrismaLegacyImportRepository {
  readonly commits: string[] = [];
  failOnTable?: string;

  override async commitTable(tenantId: string, input: CommitLegacyImportTableInput, lease?: LegacyImportLeaseIdentity) {
    if (input.table === this.failOnTable) throw new Error("interrupção de teste");
    const result = await super.commitTable(tenantId, input, lease);
    this.commits.push(input.table);
    return result;
  }
}

async function fixture(t: TestContext) {
  const db = createPrismaClient(databaseUrl!);
  let tenantId: string | undefined;
  t.after(async () => {
    try {
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await db.historicalRecord.deleteMany({ where });
        await db.legacyImportIssue.deleteMany({ where });
        await db.legacyImportBatch.deleteMany({ where });
        await db.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      await db.$disconnect();
    }
  });
  const tenant = await db.tenant.create({ data: { name: "Lote sintético", slug: "recorte-" + randomUUID() } });
  tenantId = tenant.id;
  const where = { tenant_id: tenant.id };
  const repository = new ObservedRepository(db);
  return { db, where, repository, runner: new LegacyImportBatchRunner(repository) };
}

test("T-15/T-41 DB: retoma o mesmo lote por pátio sem arquivo ou espera da origem excluída", { skip }, async (t) => {
  const { db, where, runner, repository } = await fixture(t);
  const tables = [
    { name: "patios", keyColumns: ["pa_id"], businessDateColumn: "pa_data", rows: [
      { pa_id: 7, pa_data: "2026-01-01" }, { pa_id: 8, pa_data: "impossível" },
    ] },
    { name: "veiculos", keyColumns: ["ve_id"], rows: [
      { ve_id: 101, ve_patio: 7 }, { ve_id: 202, ve_patio: 8 },
    ] },
    { name: "veiculos_itens", keyColumns: ["vei_id"], rows: [
      { vei_id: 31, vei_id_veic: 101 }, { vei_id: 32, vei_id_veic: 202 },
    ] },
    { name: "config", keyColumns: ["co_id"], rows: [{ co_id: 1 }] },
  ];
  const input: RunLegacyImportInput = {
    ...identity,
    tenantId: where.tenant_id,
    targetYardLegacyId: "7",
    columns: tables.flatMap(({ name, rows }) => Object.keys(rows[0]).map((column) => ({
      itemId: name + "." + column, table: name, column, destination: "historical_record" as const, description: "", usage: "",
    }))),
    tables,
    manifest: { patios: 2, veiculos: 2, veiculos_itens: 2, config: 1 },
  };
  await assert.rejects(runner.run({ ...input, manifest: { ...input.manifest, config: 2 } }, undefined, { tables: ["patios"] }), {
    message: "legacy_table_count:config:1:2",
  });
  assert.equal(await db.legacyImportBatch.count({ where }), 0);

  const selection = ["patios", "veiculos_itens"];
  repository.failOnTable = "veiculos_itens";
  await assert.rejects(runner.run(input, undefined, { tables: selection }), /interrupção de teste/);
  const interrupted = await db.legacyImportBatch.findFirstOrThrow({ where });
  assert.equal(interrupted.state, "failed");
  assert.equal(interrupted.rows_read, 1n);
  assert.equal(interrupted.target_yard_legacy_id, "7");
  assert.equal(interrupted.source_snapshot, identity.sourceSnapshot);
  assert.equal(interrupted.source_organization_map_version, identity.sourceOrganizationMapVersion);
  assert.deepEqual(interrupted.checkpoint, {
    nextTableIndex: 1, lastTable: "patios",
    yardSelection: {
      sourceSystem: identity.sourceSystem,
      organizationMapDigest: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
      tables: selection,
    },
  });
  const archived = await db.historicalRecord.findMany({
    where, orderBy: { source_table: "asc" }, select: { id: true, source_table: true, source_key: true, import_batch_id: true },
  });
  assert.equal(archived.length, 1);
  assert.equal(archived[0].source_key, "7");

  const resume = { ...input, existingBatchId: interrupted.id };
  await assert.rejects(runner.run(resume, undefined, { tables: ["veiculos_itens", "patios"] }), {
    message: "legacy_import_checkpoint_identity_mismatch:tables",
  });
  assert.deepEqual(await db.legacyImportBatch.findFirstOrThrow({ where }), interrupted);

  repository.failOnTable = undefined;
  const done = await runner.run(resume);
  assert.equal(done.id, interrupted.id);
  assert.equal(done.state, "done");
  assert.equal(done.rows_read, 2n);
  assert.equal(done.rows_written, 2n);
  assert.equal(done.rows_held, 0n);
  assert.deepEqual(done.checkpoint, {
    ...interrupted.checkpoint as object, nextTableIndex: 2, lastTable: "veiculos_itens", complete: true,
    countsByType: [
      { sourceTable: "patios", sourceCount: 1, enteredCount: 1, holdCount: 0 },
      { sourceTable: "veiculos_itens", sourceCount: 1, enteredCount: 1, holdCount: 0 },
    ],
  });
  assert.deepEqual(repository.commits, selection);
  assert.equal(await db.legacyImportBatch.count({ where }), 1);
  const finalRecords = await db.historicalRecord.findMany({
    where, orderBy: { source_table: "asc" }, select: { id: true, source_table: true, source_key: true, import_batch_id: true },
  });
  assert.deepEqual(finalRecords.map(({ source_table, source_key, import_batch_id }) =>
    [source_table, source_key, import_batch_id]), [["patios", "7", done.id], ["veiculos_itens", "31", done.id]]);
  assert.equal(finalRecords[0].id, archived[0].id);
  assert.equal(await db.legacyImportIssue.count({ where }), 0);
});

test("Regressão DB: o modo integral exige e processa os 27 nomes do inventário M14", { skip }, async (t) => {
  const { db, where, runner, repository } = await fixture(t);
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , , description, , usage] = line.split(";");
      return { itemId, description, usage };
    });
  const columns = compileLegacyColumnPlan(inventory);
  const names = [...new Set(columns.map(({ table }) => table))].sort();
  assert.equal(names.length, 27);
  const tables = names.map((name) => ({ name, keyColumns: [], rows: [] }));
  const manifest = Object.fromEntries(names.map((name) => [name, 0]));
  const input = { ...identity, tenantId: where.tenant_id, columns, tables, manifest };
  await assert.rejects(runner.run({ ...input, tables: tables.slice(0, -1) }), /legacy_manifest_tables:missing=webhook:extra=/);
  await assert.rejects(runner.run({ ...input, manifest: { ...manifest, webhook: 1 } }), /legacy_table_count:webhook:0:1/);
  assert.equal(await db.legacyImportBatch.count({ where }), 0);
  const result = await runner.run(input);
  assert.equal(result.state, "done");
  assert.deepEqual(repository.commits, names);
  assert.deepEqual(result.checkpoint, { nextTableIndex: 27, lastTable: "webhook", complete: true });
});
