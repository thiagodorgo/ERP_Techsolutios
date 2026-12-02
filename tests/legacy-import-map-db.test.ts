import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-04 · mapa exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  const db = createPrismaClient(connectionString);
  const tenantIds: string[] = [];
  const batchIds: string[] = [];

  after(async () => {
    await db.legacyRecordMap.deleteMany({ where: { tenant_id: { in: tenantIds } } });
    await db.legacyImportBatch.deleteMany({ where: { id: { in: batchIds } } });
    await db.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await db.$disconnect();
  });

  test("B-LEG-M14-04 M1: unique exato rejeita duplicata, preserva 1:N e separa organizações", async () => {
    const [tenantA, tenantB] = await Promise.all([newTenant("a"), newTenant("b")]);
    const [batchA, batchB] = await Promise.all([newBatch(tenantA), newBatch(tenantB)]);
    const targetA = randomUUID();
    const targetB = randomUUID();
    const data = {
      tenant_id: tenantA,
      source_system: "synthetic_legacy",
      source_table: "status_veiculos",
      source_key: "5",
      source_key_normalized: "5",
      target_model: "HistoricalRecord",
      target_id: targetA,
      relation_type: "1:N",
      import_batch_id: batchA,
    } as const;

    await db.legacyRecordMap.create({ data });
    await assert.rejects(db.legacyRecordMap.create({ data }), (error: unknown) => {
      assert.equal((error as { code?: string }).code, "P2002");
      return true;
    });
    await db.legacyRecordMap.create({ data: { ...data, target_id: targetB } });
    await db.legacyRecordMap.create({ data: { ...data, tenant_id: tenantB, import_batch_id: batchB } });

    assert.equal(await db.legacyRecordMap.count({ where: { tenant_id: tenantA, source_key: "5" } }), 2);
    assert.equal(await db.legacyRecordMap.count({ where: { tenant_id: tenantB, source_key: "5" } }), 1);
  });

  async function newTenant(tag: string): Promise<string> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await db.tenant.create({ data: { name: `Mapa sintético ${tag}-${suffix}`, slug: `legacy-map-${tag}-${suffix}` } });
    tenantIds.push(tenant.id);
    return tenant.id;
  }

  async function newBatch(tenantId: string): Promise<string> {
    const batch = await db.legacyImportBatch.create({
      data: {
        tenant_id: tenantId,
        source_snapshot: "synthetic-snapshot",
        extractor_version: "extractor-v1",
        transformer_version: "transformer-v1",
        dictionary_version: "dictionary-v1",
        scope: "archive",
      },
    });
    batchIds.push(batch.id);
    return batch.id;
  }
}
