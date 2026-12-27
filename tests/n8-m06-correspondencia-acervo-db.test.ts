import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_M06_TABLES, LEGACY_M06_KEY_COLUMNS, type LegacyM06Table } from "../src/modules/legacy-import/importers/m06.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));
const row = (table: LegacyM06Table, key: string) => ({ ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(field => [field, null])), [LEGACY_M06_KEY_COLUMNS[table]]: key });

test("M06 respeita organização e origem no acervo, preserva exigência de mapa e replay", async () => {
  assert.ok(process.env.DATABASE_URL);
  const admin = createPrismaClient(process.env.DATABASE_URL);
  const name = `n8-${randomUUID()}`;
  const tenants = await Promise.all([0, 1].map(i => admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `${name}-${i}`)));
  const [tenant, other] = tenants.map(rows => rows[0]!.id);
  const batch = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope) VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id", tenant))[0]!.id;
  const otherBatch = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope) VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id", other))[0]!.id;
  const role = await createEphemeralRole(admin, process.env.DATABASE_URL);
  const repo = new PrismaLegacyImportRepository(role.client);
  try {
    const base = { sourceSystem: name, inventory };
    await repo.projectM06Archive(other!, { ...base, importBatchId: otherBatch, rows: { leilao_nome: [row("leilao_nome", "foreign")] } });
    await repo.projectM06Archive(tenant!, { ...base, sourceSystem: `${name}-outra-origem`, importBatchId: batch, rows: { leilao_nome: [row("leilao_nome", "other-source")] } });
    await admin.$executeRawUnsafe("INSERT INTO historical_records (tenant_id, source_system, source_table, source_key, record_class, period_state, payload, payload_schema_version) SELECT tenant_id, $2, 'veiculos', 'vehicle', record_class, period_state, payload, payload_schema_version FROM historical_records WHERE tenant_id = $1::uuid AND source_table = 'leilao_nome' AND source_key = 'other-source'", tenant, name);
    const input = { ...base, importBatchId: batch, rows: {
      leilao_classificacao: [row("leilao_classificacao", "class")],
      leilao_nome: [{ ...row("leilao_nome", "event"), le_classificacao: "class" }],
      leilao_veiculos: [
        { ...row("leilao_veiculos", "1"), lv_id_leilao: "event", lv_id_veic: "vehicle" },
        { ...row("leilao_veiculos", "2"), lv_id_leilao: "foreign", lv_id_veic: "vehicle" },
        { ...row("leilao_veiculos", "3"), lv_id_leilao: "missing", lv_id_veic: "vehicle" },
        { ...row("leilao_veiculos", "4"), lv_id_leilao: "other-source", lv_id_veic: "vehicle" },
      ],
    } };
    assert.equal((await repo.projectM06Archive(tenant!, input)).archived, 6);
    const issues = await admin.legacyImportIssue.findMany({ where: { tenant_id: tenant }, select: { issue_code: true } });
    assert.equal(issues.filter(i => i.issue_code === "AUC_CLASSIFICACAO_SEM_MAPA").length, 0);
    assert.equal(issues.filter(i => i.issue_code === "AUC_LOTE_SEM_EVENTO").length, 3);
    assert.equal(issues.filter(i => i.issue_code === "AUC_LOTE_SEM_PROCESSO").length, 4);
    assert.equal((await repo.projectM06Archive(tenant!, input)).archived, 0);
    assert.equal(await admin.legacyImportIssue.count({ where: { tenant_id: tenant } }), issues.length);
  } finally {
    for (const id of [tenant!, other!]) {
      await admin.legacyImportIssue.deleteMany({ where: { tenant_id: id } });
      await admin.legacyRecordMap.deleteMany({ where: { tenant_id: id } });
      await admin.historicalRecord.deleteMany({ where: { tenant_id: id } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: id } });
      await admin.tenant.deleteMany({ where: { id } });
    }
    await role.drop();
    await admin.$disconnect();
  }
});
