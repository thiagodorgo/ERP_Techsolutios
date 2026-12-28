import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

test("referencia historica: lote e chave no banco", { skip: !process.env.DATABASE_URL }, async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const rollback = new Error("rollback de fixture");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({ data: { name: "Sintetico", slug: `referencia-${randomUUID()}` } });
      await setTenantRlsContext(tx, tenant.id);
      const batch = await tx.legacyImportBatch.create({ data: { tenant_id: tenant.id, source_snapshot: "sintetico", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive" } });
      const second = await tx.legacyImportBatch.create({ data: { tenant_id: tenant.id, source_snapshot: "segundo", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive" } });
      const record = await tx.historicalRecord.create({ data: { tenant_id: tenant.id, import_batch_id: batch.id, source_system: "synthetic", source_table: "veiculos", source_key: "a", record_class: "historical", period_state: "open", payload: {}, payload_schema_version: "veiculos@2" } });
      for (const key of ["a", "sem-correspondencia"]) await tx.legacyImportIssue.create({ data: { tenant_id: tenant.id, import_batch_id: batch.id, source_table: "veiculos", source_key_ref: legacyIssueKeyRef("synthetic", "veiculos", key), issue_code: "DATE_IMPOSSIBLE", severity: "review", reason: "sintetico" } });
      await tx.legacyImportIssue.create({ data: { tenant_id: tenant.id, import_batch_id: second.id, source_table: "veiculos", source_key_ref: legacyIssueKeyRef("synthetic", "veiculos", "a"), issue_code: "DATE_IMPOSSIBLE", severity: "review", reason: "sintetico" } });
      const repo = new PrismaLegacyImportIssueRepository({ $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never);
      const items = await repo.list(tenant.id, { batchId: batch.id });
      assert.deepEqual(new Set(items.map((item) => item.archiveRecordId)), new Set([record.id, null]));
      const secondItems = await repo.list(tenant.id, { batchId: second.id });
      assert.deepEqual(secondItems.map((item) => item.archiveRecordId), [null]);
      throw rollback;
    }), (error) => error === rollback);
  } finally { await db.$disconnect(); }
});
