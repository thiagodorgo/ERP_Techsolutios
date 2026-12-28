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

function catalogFixture() {
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
  const sources = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
  const rows: Record<string, M04SourceRow[]> = Object.fromEntries(sources.map((table) => [table, []]));
  return { inventory, sources, rows };
}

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

  const { inventory, sources, rows } = catalogFixture();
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

test("T-13/T-14/T-16 · classificação por organização e tipo, replay e recusa de conteúdo divergente", async (t) => {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  const other = { tenant_id: randomUUID() };
  const common = randomUUID();
  t.after(async () => {
    try {
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.costCenter.deleteMany({ where: { OR: [where, other] } });
      await admin.financialCategory.deleteMany({ where: { OR: [where, { tenant_id: null, id: common }] } });
      await admin.branch.deleteMany({ where: other });
      await admin.tenant.deleteMany({ where: { id: { in: [tenantId, other.tenant_id] } } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  for (const id of [tenantId, other.tenant_id]) {
    await admin.tenant.create({ data: { id, name: "Classificações M04", slug: `m04-class-${id}` } });
  }
  const branch = await admin.branch.create({ data: { ...other, name: "Filial sintética", code: "M04C", kind: "FILIAL" } });
  const otherCenter = await admin.costCenter.create({ data: { ...other, name: "Oficina" } });
  const local = await admin.financialCategory.create({ data: { ...where, name: "Serviço", kind: "HISTORICO" } });
  const commonName = `Comum ${common}`;
  await admin.financialCategory.create({ data: { id: common, name: commonName, kind: "ORIGEM" } });

  const { inventory, sources, rows } = catalogFixture();
  rows.centro_custo = [
    { sourceKey: "001", row: { cc_id: "001", cc_empresa: "2", cc_descricao: " Oficina ", cc_apagado: "N" } },
    { sourceKey: "002", row: { cc_id: "002", cc_empresa: "2", cc_descricao: "Repetido", cc_apagado: "N" } },
    { sourceKey: "003", row: { cc_id: "003", cc_empresa: "2", cc_descricao: "REPETIDO", cc_apagado: "N" } },
    { sourceKey: "004", row: { cc_id: "004", cc_empresa: "2", cc_descricao: "Inativo", cc_apagado: "S" } },
  ];
  rows.historico = [
    { sourceKey: "001", row: { ht_id: "001", ht_empresa: "2", ht_cod: "8", ht_descricao: "Serviço", ht_apagado: "N" } },
    { sourceKey: "002", row: { ht_id: "002", ht_empresa: "2", ht_cod: "9", ht_descricao: "Cobrança", ht_apagado: "N" } },
    { sourceKey: "003", row: { ht_id: "003", ht_empresa: "2", ht_descricao: "Sem código", ht_apagado: "N" } },
  ];
  rows.origem_conta = [
    { sourceKey: "001", row: { oc_id: "001", oc_empresa: "2", oc_descricao: "Serviço", oc_apagado: "N" } },
    { sourceKey: "002", row: { oc_id: "002", oc_empresa: "1", oc_descricao: commonName, oc_apagado: "N" } },
    { sourceKey: "003", row: { oc_id: "003", oc_empresa: "1", oc_descricao: "Sem padrão", oc_apagado: "N" } },
  ];
  const input = {
    tenantId, sourceSystem: "synthetic-m04-class", sourceSnapshot: "first", actorUserId: randomUUID(),
    extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture",
    scope: "finance", manifest: {}, tables: [], columns: [],
    m04Projection: {
      financialClassifications: true, inventory, rows,
      manifest: Object.fromEntries(sources.map((table) => [table, rows[table]!.length])),
    },
  } satisfies RunLegacyImportInput;
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, () => ({}));
  const runner = new LegacyImportBatchRunner(repository);
  await assert.rejects(runner.run({ ...input, sourceOrganizationMap: { "2": branch.id },
    sourceOrganizationMapVersion: "fixture" }), /legacy_import_branch_outside_tenant/);
  assert.equal(await admin.legacyImportBatch.count({ where }), 0);
  const first = await runner.run(input);
  assert.equal(first.rows_read, 10n);
  assert.equal(first.rows_held, 4n);
  const snapshot = async () => ({
    centers: await admin.costCenter.findMany({ where, orderBy: { id: "asc" } }),
    categories: await admin.financialCategory.findMany({ where, orderBy: { id: "asc" } }),
    maps: await admin.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } }),
    archive: await admin.historicalRecord.findMany({ where, orderBy: { id: "asc" } }),
    issues: await admin.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } }),
  });
  const confirmed = await snapshot();
  assert.equal(confirmed.centers.length, 1);
  assert.notEqual(confirmed.centers[0]?.id, otherCenter.id);
  assert.equal(confirmed.centers[0]?.name, "Oficina");
  assert.equal(confirmed.categories.length, 3);
  assert.equal(confirmed.archive.length, 10);
  assert.equal(confirmed.issues.length, 4);
  const targets = confirmed.maps.filter(({ relation_type }) => relation_type === "1:1");
  assert.equal(targets.length, 5);
  const mapped = (table: string, key: string) =>
    targets.find(({ source_table, source_key }) => source_table === table && source_key === key)?.target_id;
  assert.equal(mapped("centro_custo", "001"), confirmed.centers[0]?.id);
  assert.equal(mapped("historico", "001"), local.id);
  assert.equal(mapped("historico", "002"), confirmed.categories.find(({ name }) => name === "Cobrança")?.id);
  assert.equal(mapped("origem_conta", "001"), confirmed.categories.find(({ kind }) => kind === "ORIGEM")?.id);
  assert.equal(mapped("origem_conta", "002"), common);
  const second = await runner.run({ ...input, sourceSnapshot: "second", actorUserId: randomUUID() });
  assert.notEqual(second.id, first.id);
  assert.equal(m04CheckpointOf(second.checkpoint)?.replayed, 6);
  assert.deepEqual(await snapshot(), confirmed);
  rows.centro_custo[0] = { sourceKey: "001", row: { ...rows.centro_custo[0]!.row, cc_descricao: "Divergente" } };
  await assert.rejects(runner.run({ ...input, sourceSnapshot: "third" }), /legacy_m04_source_conflict/);
  assert.deepEqual(await snapshot(), confirmed);
  assert.deepEqual(await Promise.all([
    admin.financialAccount.count({ where }), admin.financialTitleLaunch.count({ where }),
    admin.financialTitle.count({ where }), admin.financialEntry.count({ where }),
  ]), [0, 0, 0, 0]);
});

test("T-19 · índices integrais dos cadastros, mapa, acervo e espera", async (t) => {
  const admin = createPrismaClient(url);
  t.after(() => admin.$disconnect());
  const expected = {
    cost_centers_tenant_id_name_key: "cost_centers USING btree (tenant_id, name)",
    financial_categories_tenant_kind_name_active_key:
      "financial_categories USING btree (tenant_id, kind, name) WHERE ((is_active = true) AND (tenant_id IS NOT NULL))",
    legacy_record_maps_origin_target_key:
      "legacy_record_maps USING btree (tenant_id, source_system, source_table, source_key, target_model, target_id)",
    historical_records_origin_key: "historical_records USING btree (tenant_id, source_table, source_key)",
    legacy_import_issues_origin_code_key:
      "legacy_import_issues USING btree (tenant_id, import_batch_id, source_table, source_key_ref, issue_code)",
  };
  for (const [name, definition] of Object.entries(expected)) {
    const indexes = await admin.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${name}`;
    assert.deepEqual(indexes.map(({ indexdef }) => indexdef.replace(/\s+/g, " ").trim()),
      [`CREATE UNIQUE INDEX ${name} ON public.${definition}`]);
  }
});
