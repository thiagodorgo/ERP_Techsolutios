import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_M06_TABLES, LEGACY_M06_KEY_COLUMNS, type LegacyM06Table } from "../src/modules/legacy-import/importers/m06.js";
import { archiveLegacyM06 } from "../src/modules/legacy-import/importers/m06.import.js";

const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));
const row = (table: LegacyM06Table, key: string) => ({ ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(field => [field, null])), [LEGACY_M06_KEY_COLUMNS[table]]: key });
const rows = {
  leilao_nome: Array.from({ length: 55 }, (_, i) => ({ ...row("leilao_nome", String(i + 1)), le_data: "2026-01-01" })),
  leilao_veiculos: Array.from({ length: 6 }, (_, i) => ({ ...row("leilao_veiculos", String(i + 1)), lv_id_veic: String(i + 1) })),
  leilao_classificacao: Array.from({ length: 5 }, (_, i) => row("leilao_classificacao", String(i + 1))),
  classificacao_veiculos: Array.from({ length: 5 }, (_, i) => row("classificacao_veiculos", String(i + 1))),
};

test("T-07: ensaio sem escrita e carga descartável repetida", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "Teste -db exige banco descartável");
  const db = createPrismaClient(url);
  const sourceSystem = `m06-rehearsal-${randomUUID()}`;
  let tenantId = "";
  try {
    tenantId = (await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", sourceSystem))[0]!.id;
    const batchId = (await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope) VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id", tenantId))[0]!.id;
    const input = { sourceSystem, importBatchId: batchId, inventory, rows };
    const counts = async () => Promise.all([
      db.historicalRecord.count({ where: { tenant_id: tenantId } }), db.legacyRecordMap.count({ where: { tenant_id: tenantId } }),
      db.legacyImportIssue.count({ where: { tenant_id: tenantId } }), db.auctionEvent.count({ where: { tenant_id: tenantId } }),
      db.auctionLot.count({ where: { tenant_id: tenantId } }), db.auctionAttempt.count({ where: { tenant_id: tenantId } }),
      db.impoundDailySuspension.count({ where: { tenant_id: tenantId } }), db.settlement.count({ where: { tenant_id: tenantId } }),
      db.auctionLotDispatchOutbox.count({ where: { tenant_id: tenantId } }), db.impoundOutboxEvent.count({ where: { tenant_id: tenantId } }),
    ]);
    const before = await counts();
    let simulated = 0;
    await archiveLegacyM06(input, { archive: async () => { simulated++; return true; }, hold: async () => {}, hasMap: async () => false });
    assert.equal(simulated, 71);
    assert.deepEqual(await counts(), before);
    const repo = new PrismaLegacyImportRepository(db);
    const first = await repo.projectM06Archive(tenantId, input);
    const afterFirst = await counts();
    assert.equal(afterFirst[0]! - before[0]!, 71);
    assert.equal(afterFirst[1]! - before[1]!, 71);
    assert.equal(first.archived, afterFirst[0]! - before[0]!);
    assert.ok(afterFirst[2]! > before[2]!);
    assert.deepEqual(afterFirst.slice(3), before.slice(3));
    const second = await repo.projectM06Archive(tenantId, input);
    const afterSecond = await counts();
    const m06SecondRunInserted = afterSecond[0]! - afterFirst[0]!;
    assert.equal(m06SecondRunInserted, 0);
    assert.equal(second.archived, m06SecondRunInserted);
    assert.deepEqual(afterSecond, afterFirst);
  } finally {
    if (tenantId) {
      await db.legacyImportIssue.deleteMany({ where: { tenant_id: tenantId } });
      await db.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
      await db.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
      await db.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    }
    await db.$disconnect();
  }
});
