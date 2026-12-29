import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { LEGACY_M06_KEY_COLUMNS, LEGACY_M06_TABLES, type LegacyM06Table } from "../src/modules/legacy-import/importers/m06.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import type { LegacyReconciliationReport } from "../src/modules/legacy-import/reconciliation.types.js";

const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields
  .map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));

function rows(table: LegacyM06Table, count: number, fields: (index: number) => Record<string, string | null> = () => ({})) {
  const empty = Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(field => [field, null]));
  return Array.from({ length: count }, (_, index) => ({
    ...empty, [LEGACY_M06_KEY_COLUMNS[table]]: String(index + 1), ...fields(index),
  }));
}

test("T-08 · inventário de eventos, lotes e classificações fecha nos totais persistidos do M06", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é necessária no backend-postgres");
  const db = createPrismaClient(url);
  let tenantId: string | undefined;
  try {
    const label = `m06-t08-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: label, slug: label } });
    tenantId = tenant.id;
    const where = { tenant_id: tenant.id };
    const branch = await db.branch.create({ data: { ...where, code: "A", name: "Filial A" } });
    const m06Rows = {
      leilao_nome: rows("leilao_nome", 55, index => ({
        le_empresa: "A", le_nome: "Leilão sintético",
        le_data: index === 54 ? null : "2026-01-02", le_apagado: index === 53 ? "S" : "N",
      })),
      leilao_veiculos: rows("leilao_veiculos", 6, index => ({ lv_id_veic: String(index + 1), lv_id_leilao: "1" })),
      leilao_classificacao: rows("leilao_classificacao", 5),
      classificacao_veiculos: rows("classificacao_veiculos", 5),
    };
    const sourceTables = Array.from({ length: 27 }, (_, index) => `fixture_${index}`);
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(db));
    const batch = await runner.run({
      tenantId: tenant.id, sourceSystem: "patio_legacy", scope: "archive", sourceSnapshot: "sintetico",
      actorUserId: randomUUID(), extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1",
      sourceOrganizationMapVersion: "v1", sourceOrganizationMap: { A: branch.id },
      tables: sourceTables.map(name => ({ name, keyColumns: ["id"], rows: [] })),
      columns: sourceTables.map(table => ({ table, column: "id", itemId: `${table}.id`,
        description: "", usage: "", destination: "historical_record" })),
      manifest: Object.fromEntries(sourceTables.map(table => [table, 0])),
      m06Projection: { inventory, rows: m06Rows },
    });
    assert.equal(batch.state, "done");
    const reports = await new PrismaLegacyReconciliationRepository(db).list(tenant.id, batch.id);
    const counts = reports.find(report => report.report_version === "legacy_reconciliation@1" && report.dimension === "counts");
    assert.ok(counts);
    assert.equal(counts.status, "ready");
    const persisted = counts.result as {
      data: LegacyReconciliationReport["counts"]; blockers: unknown[];
    };
    assert.deepEqual(persisted.blockers, []);
    assert.equal(persisted.data.tables.length, 20);
    assert.equal(persisted.data.closedTables, 20);
    assert.equal(persisted.data.missingKeys, 0);
    assert.equal(persisted.data.unexpectedKeys, 0);

    // PLANO/M06 §3.2, R1 §E-6 e R2-E-R1-3. Totais esperados independentes do relatório e da carga.
    const sourceTotals = { leilao_nome: 55, leilao_veiculos: 6, leilao_classificacao: 5, classificacao_veiculos: 5 };
    for (const [table, expected] of Object.entries(sourceTotals)) {
      const slices = persisted.data.tables.filter(slice => slice.sourceTable.startsWith(`m06:${table}:`));
      assert.equal(slices.length, 4, table);
      assert.equal(slices.reduce((sum, slice) => sum + slice.sourceCount, 0), expected, table);
      assert.equal(slices.reduce((sum, slice) => sum + slice.preservedCount + slice.heldCount, 0), expected, table);
    }
    assert.deepEqual(Object.fromEntries(persisted.data.tables.filter(slice => slice.sourceCount > 0)
      .map(slice => [slice.sourceTable, [slice.preservedCount, slice.heldCount]])), {
      "m06:leilao_nome:trabalho": [53, 0],
      "m06:leilao_nome:historico": [1, 0],
      "m06:leilao_nome:espera": [0, 1],
      "m06:leilao_veiculos:espera": [0, 6],
      "m06:leilao_classificacao:acervo": [5, 0],
      "m06:classificacao_veiculos:acervo": [5, 0],
    });

    await withTenantRls(db, tenant.id, async tx => {
      assert.equal(await tx.auctionEvent.count({ where }), 53);
      assert.equal(await tx.auctionLot.count({ where }), 0);
      for (const [source_table, expected] of Object.entries(sourceTotals)) {
        assert.equal(await tx.historicalRecord.count({ where: { ...where, source_table, import_batch_id: batch.id } }), expected);
      }
      assert.equal(await tx.legacyImportIssue.count({ where: { ...where, issue_code: "AUC_EVENT_SEM_DATA" } }), 1);
      assert.equal(await tx.legacyImportIssue.count({ where: { ...where, issue_code: "AUC_LOTE_SEM_PROCESSO" } }), 6);
    });
  } finally {
    try {
      if (tenantId) {
        await withTenantRls(db, tenantId, async tx => {
          const where = { tenant_id: tenantId };
          await tx.legacyReconciliationResult.deleteMany({ where });
          await tx.legacyImportIssue.deleteMany({ where });
          await tx.legacyRecordMap.deleteMany({ where });
          await tx.historicalRecord.deleteMany({ where });
          await tx.auctionEvent.deleteMany({ where });
          await tx.legacyImportBatch.deleteMany({ where });
          await tx.branch.deleteMany({ where });
          await tx.tenant.delete({ where: { id: tenantId } });
        });
      }
    } finally {
      await db.$disconnect();
    }
  }
});
