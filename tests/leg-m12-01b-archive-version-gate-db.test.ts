import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// Conserto do PR #1023 (B-LEG-M12-01b): o portão de versão antiga do acervo (B-GRV-LEGADO-LEITOR-PROJECOES CA-04)
// tem de ser chamado PELOS CAMINHOS DE ESCRITA do repositório, não só existir. O T-04 (grv-legado-leitor-versao-db)
// chama o portão direto e ficou verde com as chamadas apagadas; aqui a prova passa pelo commitTable e pelo arquivamento
// M09, sob papel sem bypass, e confere que nada foi gravado.
//
// O arquivamento M05 também chama o portão (como na main), mas as tabelas do M05 (patios, patio_split,
// itens_planilha_setor_split, pessoas) não estão no conjunto com portão: por construção, nenhum teste de comportamento
// fica vermelho sem aquela chamada. Isso está declarado no diário do conserto.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("leg-m12-01b portão de versão pelo repositório exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o teste -db.",
  });
} else {
  const seedStale = async (admin: ReturnType<typeof createPrismaClient>, tenantId: string, table: string, version: string) => {
    await admin.historicalRecord.create({ data: {
      tenant_id: tenantId, source_system: "patio_legacy", source_table: table, source_key: "old-1",
      record_class: "historical", period_state: "closed", payload: { id: "old-1" }, payload_schema_version: version,
    } });
  };

  test("leg-m12-01b commitTable: atendimento@2 sobre acervo atendimento@1 é recusado e nada grava", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const sfx = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({ data: { name: `Portao commit ${sfx}`, slug: `portao-commit-${sfx}` } });
    try {
      await seedStale(admin, tenant.id, "atendimento", "atendimento@1");
      const batch = await admin.legacyImportBatch.create({ data: {
        tenant_id: tenant.id, source_snapshot: `snap-${sfx}`, extractor_version: "1", transformer_version: "1",
        dictionary_version: "1", scope: "archive",
      } });
      const repo = new PrismaLegacyImportRepository(role.client);
      await assert.rejects(
        repo.commitTable(tenant.id, {
          batchId: batch.id, sourceSnapshot: `snap-${sfx}`, extractorVersion: "1", transformerVersion: "1",
          dictionaryVersion: "1", scope: "archive", table: "atendimento", nextTableIndex: 1,
          records: [{
            sourceSystem: "patio_legacy", sourceTable: "atendimento", sourceKey: "new-2", recordClass: "historical",
            periodState: "closed", branchId: null, businessDate: null, payload: { at_id: "new-2" },
            payloadSchemaVersion: "atendimento@2", integritySha256: "a".repeat(64), attachments: [], recordMaps: [],
          }],
          issues: [], counters: { rowsRead: 1n, rowsWritten: 1n, rowsHeld: 0n, rowsSkippedStructureOnly: 0n },
        } as never),
        /legacy_archive_payload_version_stale:atendimento/,
      );
      const versions = await admin.historicalRecord.findMany({
        where: { tenant_id: tenant.id }, select: { payload_schema_version: true },
      });
      assert.deepEqual(versions.map((v) => v.payload_schema_version), ["atendimento@1"]);
    } finally {
      await admin.historicalRecord.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.tenant.delete({ where: { id: tenant.id } });
      await role.drop();
      await admin.$disconnect();
    }
  });

  test("leg-m12-01b arquivamento M09: motoristas@2 sobre acervo motoristas@1 é recusado e nada grava", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const sfx = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({ data: { name: `Portao m09 ${sfx}`, slug: `portao-m09-${sfx}` } });
    try {
      await seedStale(admin, tenant.id, "motoristas", "motoristas@1");
      const batch = await admin.legacyImportBatch.create({ data: {
        tenant_id: tenant.id, source_snapshot: `snap-${sfx}`, extractor_version: "1", transformer_version: "1",
        dictionary_version: "1", scope: "archive",
      } });
      const inventory = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m09.csv"), "utf8")
        .replace(/\r\n/g, "\n").trim().split("\n").slice(1)
        .map((line) => {
          const columns = line.split(";");
          return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
        });
      const repo = new PrismaLegacyImportRepository(role.client);
      await assert.rejects(
        repo.projectM09Foundation!(tenant.id, {
          sourceSystem: "patio_legacy", importBatchId: batch.id, inventory,
          motoristaRows: [{ mt_id: 7, mt_empresa: null, mt_auto_socorro: null, mt_apagado: "N", mt_placa: "" }],
        }),
        /legacy_archive_payload_version_stale:motoristas/,
      );
      const versions = await admin.historicalRecord.findMany({
        where: { tenant_id: tenant.id }, select: { payload_schema_version: true },
      });
      assert.deepEqual(versions.map((v) => v.payload_schema_version), ["motoristas@1"]);
      assert.equal(await admin.towDriver.count({ where: { tenant_id: tenant.id } }), 0);
      assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenant.id } }), 0);
    } finally {
      await admin.legacyImportIssue.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.legacyRecordMap.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.historicalRecord.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.tenant.delete({ where: { id: tenant.id } });
      await role.drop();
      await admin.$disconnect();
    }
  });
}
