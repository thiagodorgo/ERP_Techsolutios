import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, prepareM04Archive, type M04ProveSource, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL ?? "";
assert.ok(url, "M04 origin exige DATABASE_URL do backend-postgres.");

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });
const sources = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];

test("T-61 · de-para exato, revisão imutável, replay de par e retenção de identidade incompatível", async (t) => {
  const admin = createPrismaClient(url);
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  const role = await createEphemeralRole(admin, url);
  t.after(async () => {
    try {
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  await admin.tenant.create({ data: { id: tenantId, name: "Origem sintética M04", slug: `m04-origin-${tenantId}` } });
  const prove: M04ProveSource = ({ origin }) => {
    if (origin.table === "financeiras" && origin.sourceKey === " 007 ") {
      return { pair: { table: "centro_custo", sourceKey: "007" } };
    }
    if (origin.table === "centro_custo") return { pair: { table: "financeiras", sourceKey: " 007 " } };
    return origin.table === "financeiras" && origin.sourceKey === "007" ? {} : null;
  };
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);
  const runner = new LegacyImportBatchRunner(repository);
  function input(sourceSnapshot: string, name: string, partner = "Centro", reverse = false) {
    const rows = Object.fromEntries(sources.map((source): [string, M04SourceRow[]] => [source, []]));
    rows.financeiras = [
      { sourceKey: " 007 ", row: { fn_id: "1", fn_nome: name } },
      { sourceKey: "007", row: { fn_id: "1", fn_nome: "Financeira" } },
    ];
    rows.centro_custo = [{ sourceKey: "007", row: { cc_id: "1", cc_descricao: partner } }];
    if (reverse) rows.financeiras.reverse();
    return {
      tenantId, sourceSystem: "synthetic-m04-origin", sourceSnapshot, extractorVersion: "fixture-v1",
      transformerVersion: reverse ? "fixture-v2" : "fixture-v1", dictionaryVersion: "fixture-v1", scope: "finance",
      columns: [], tables: [], manifest: {},
      m04Projection: { inventory, rows, manifest: Object.fromEntries(sources.map((table) => [table, rows[table]!.length])) },
    } satisfies RunLegacyImportInput;
  }
  const readMaps = () => admin.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } });
  const readRecords = () => admin.historicalRecord.findMany({ where, orderBy: { id: "asc" } });
  const first = await runner.run(input("first", "Financeira"));
  assert.equal(m04CheckpointOf(first.checkpoint)?.applied, 2);
  assert.equal(first.rows_read, 3n);
  const originalMaps = await readMaps();
  const originalRecords = await readRecords();
  assert.equal(originalRecords.length, 3);
  assert.deepEqual(originalMaps.map((map) => map.source_key).sort(), [" 007 ", "007", "007"]);
  assert.ok(originalMaps.every((map) => map.relation_type === "1:N" && map.source_key_normalized === "7"));
  assert.equal(m04CheckpointOf((await runner.run(input("replay", "Financeira", "Centro", true))).checkpoint)?.replayed, 2);
  assert.deepEqual(await readMaps(), originalMaps);
  assert.deepEqual(await readRecords(), originalRecords);

  const changed = await runner.run(input("changed", "Financeira revisada"));
  assert.equal(m04CheckpointOf(changed.checkpoint)?.applied, 1);
  assert.equal(m04CheckpointOf(changed.checkpoint)?.replayed, 1);
  const revisions = await readRecords();
  assert.equal(revisions.length, 4);
  for (const original of originalRecords) assert.deepEqual(revisions.find(({ id }) => id === original.id), original);
  const revisedMaps = await readMaps();
  assert.equal(revisedMaps.filter(({ source_key }) => source_key === " 007 ").length, 2);

  const conflict = input("conflict", "Conflito", "Centro revisado");
  const prepared = prepareM04Archive(tenantId, conflict.sourceSystem, conflict, conflict.m04Projection, prove);
  const candidate = prepared.units.find((unit) => unit.length === 2)!.find(({ origin }) => origin.table === "financeiras")!.record;
  const reserved = await admin.historicalRecord.create({ data: {
    ...where, source_system: conflict.sourceSystem, source_table: candidate.sourceTable, source_key: candidate.sourceKey,
    record_class: "historical", period_state: "historical", payload_schema_version: candidate.payloadSchemaVersion,
    integrity_sha256: candidate.integritySha256, payload: { fn_nome: "Outra imagem" },
  } });
  const retained = await runner.run(conflict);
  assert.equal(m04CheckpointOf(retained.checkpoint)?.retained, 1);
  assert.equal(retained.rows_held, 2n);
  assert.deepEqual(await readMaps(), revisedMaps);
  assert.deepEqual((await readRecords()).filter(({ id }) => id !== reserved.id), revisions);
  assert.deepEqual(await admin.historicalRecord.findUnique({ where: { id: reserved.id } }), reserved);
  const holds = await admin.legacyImportIssue.findMany({ where: { ...where, import_batch_id: retained.id } });
  assert.deepEqual(holds.map(({ reason }) => reason), ["m04_chave_reservada", "m04_chave_reservada"]);
  assert.equal(await admin.financialTitle.count({ where }), 0);
  assert.equal(await admin.financialEntry.count({ where }), 0);

  const batchCount = await admin.legacyImportBatch.count({ where });
  const unproven = input("unproven", "Financeira");
  unproven.m04Projection.rows.financeiras![1] = { sourceKey: "sem-prova", row: { fn_id: "1" } };
  await assert.rejects(runner.run(unproven), /legacy_m04_source_unproven:financeiras/);
  assert.equal(await admin.legacyImportBatch.count({ where }), batchCount);
});
