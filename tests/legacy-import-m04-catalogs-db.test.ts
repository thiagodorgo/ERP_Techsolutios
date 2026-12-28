import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL ?? "";
assert.ok(url, "M04 catalogs exige DATABASE_URL do backend-postgres.");

test("T-10/T-11 · financeiras por fn_id com conflitos locais, globais e no pacote; replay sem dinheiro", async (t) => {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  const globalId = randomUUID();
  t.after(async () => {
    try {
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.financialInstitution.deleteMany({ where: { OR: [where, { id: globalId, tenant_id: null }] } });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  await admin.tenant.create({ data: { id: tenantId, name: "Catálogo sintético M04", slug: `m04-catalog-${tenantId}` } });
  const localName = `Instituição local ${tenantId}`;
  const globalName = `Instituição global ${globalId}`;
  await admin.financialInstitution.create({ data: { ...where, name: localName } });
  await admin.financialInstitution.create({ data: { id: globalId, name: globalName } });

  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
  const sources = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
  const rows: Record<string, M04SourceRow[]> = Object.fromEntries(sources.map((table) => [table, []]));
  rows.financeiras = [
    { sourceKey: "001", row: { fn_id: "001", fn_nome: " Financeira sintética " } },
    { sourceKey: "002", row: { fn_id: "002", fn_nome: "Nome repetido" } },
    { sourceKey: "1", row: { fn_id: 1, fn_nome: "Outra instituição" } },
    { sourceKey: "003", row: { fn_id: "003" } },
    { sourceKey: "004", row: { fn_id: "004", fn_nome: " NOME REPETIDO " } },
    { sourceKey: "005", row: { fn_id: "005", fn_nome: localName.toUpperCase() } },
    { sourceKey: "006", row: { fn_id: "006", fn_nome: globalName.toUpperCase() } },
    { sourceKey: "007", row: { fn_id: "008", fn_nome: "Instituição sem chave confirmada" } },
  ];
  const firstOperator = randomUUID();
  const secondOperator = randomUUID();
  const input = {
    tenantId, sourceSystem: "synthetic-m04-catalog", sourceSnapshot: "first", actorUserId: firstOperator,
    extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture",
    scope: "finance", manifest: {}, tables: [], columns: [],
    m04Projection: {
      financialInstitutions: true, inventory, rows,
      manifest: Object.fromEntries(sources.map((table) => [table, rows[table]!.length])),
    },
  } satisfies RunLegacyImportInput;
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, () => ({}));
  const runner = new LegacyImportBatchRunner(repository);
  const first = await runner.run(input);
  assert.equal(first.state, "done");
  assert.equal(first.rows_read, 8n);
  assert.equal(first.rows_written, 2n);
  assert.equal(first.rows_held, 6n);

  const readCatalog = () => admin.financialInstitution.findMany({ where, orderBy: { id: "asc" } });
  const readMaps = () => admin.legacyRecordMap.findMany({ where, orderBy: { source_key: "asc" } });
  const readIssues = () => admin.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } });
  const catalog = await readCatalog();
  const allMaps = await readMaps();
  const issues = await readIssues();
  assert.equal(catalog.length, 3);
  assert.equal(allMaps.length, 10);
  assert.equal(issues.length, 6);
  const targetMaps = allMaps.filter(({ target_model }) => target_model === "FinancialInstitution");
  assert.deepEqual(targetMaps.map(({ source_table, source_key, source_key_normalized, relation_type, target_id }) => [
    source_table, source_key, source_key_normalized, relation_type, catalog.find(({ id }) => id === target_id)?.name,
  ]), [
    ["financeiras", "001", "1", "1:1", "Financeira sintética"],
    ["financeiras", "1", "1", "1:1", "Outra instituição"],
  ]);
  const archive = await admin.historicalRecord.findMany({ where });
  const reasons = { "002": "conflito_de_cadastro", "003": "par_incompleto", "004": "conflito_de_cadastro",
    "005": "conflito_de_cadastro", "006": "conflito_de_cadastro", "007": "par_incompleto" };
  for (const [key, reason] of Object.entries(reasons)) {
    const evidence = allMaps.find(({ target_model, source_key }) => target_model === "HistoricalRecord" && source_key === key);
    const record = archive.find(({ id }) => id === evidence?.target_id);
    assert.ok(record);
    assert.equal((record.payload as { fn_id: string }).fn_id, key === "007" ? "008" : key);
    const ref = legacyIssueKeyRef(input.sourceSystem, "m04fin__financeiras", record.source_key);
    assert.deepEqual(issues.filter(({ source_key_ref }) => source_key_ref === ref).map(({ source_table, reason: value }) =>
      [source_table, value]), [["m04fin__financeiras", `m04_${reason}`]]);
  }

  const second = await runner.run({ ...input, sourceSnapshot: "second", actorUserId: secondOperator });
  assert.notEqual(second.id, first.id);
  assert.equal(first.created_by, firstOperator);
  assert.equal(second.created_by, secondOperator);
  assert.equal(m04CheckpointOf(second.checkpoint)?.replayed, 2);
  assert.equal(second.rows_held, 6n);
  assert.deepEqual(await readCatalog(), catalog);
  assert.deepEqual(await readMaps(), allMaps);
  assert.deepEqual(await readIssues(), issues);
  assert.deepEqual(await Promise.all([
    admin.financialAccount.count({ where }), admin.financialTitleLaunch.count({ where }),
    admin.financialTitle.count({ where }), admin.financialEntry.count({ where }),
  ]), [0, 0, 0, 0]);
});
