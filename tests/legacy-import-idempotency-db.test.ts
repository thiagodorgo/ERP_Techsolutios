import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import {
  compileLegacyDictionary,
  LEGACY_DICTIONARY_EXPECTED_COUNTS,
  LEGACY_DICTIONARY_NAMES,
  persistLegacyDictionaryCatalog,
  type LegacyDictionaryName,
  type LegacyDictionaryRow,
} from "../src/modules/legacy-import/dictionaries/index.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-04 · idempotência exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: h.tenantId } });
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: h.tenantId } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: h.tenantId } });
    await h.admin.tenant.delete({ where: { id: h.tenantId } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M14-04 I1: replay preserva ids/cardinalidade e origem 1:N", async () => {
    const h = await harness();
    const repository = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const batch = await repository.createBatch(h.tenantId, identity);
    const targetIds = [randomUUID(), randomUUID()];
    const first = [];
    for (const targetId of targetIds) {
      first.push(await repository.putRecordMap(h.tenantId, mapInput(batch.id, targetId)));
    }
    const replay = [];
    for (const targetId of targetIds) {
      replay.push(await repository.putRecordMap(h.tenantId, mapInput(batch.id, targetId)));
    }
    assert.deepEqual(replay.map((row) => row.id), first.map((row) => row.id));
    assert.equal((await repository.listRecordMapsBySource(h.tenantId, "synthetic_legacy", "status_veiculos", "5")).length, 2);
    assert.equal(
      (await repository.listRecordMapsByNormalizedSource(h.tenantId, "synthetic_legacy", "status_veiculos", " 0005 ")).length,
      2,
    );
  });

  test("B-LEG-M14-04 I2: checkpoint só retoma com snapshot, versões e escopo idênticos", async () => {
    const h = await harness();
    const repository = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const batch = await repository.createBatch(h.tenantId, identity);
    const resumed = await repository.resumeBatch(h.tenantId, batch.id, {
      ...identity,
      checkpoint: { cursor: "synthetic-10" },
      counters: { rowsRead: 10n, rowsWritten: 8n, rowsHeld: 1n, rowsSkippedStructureOnly: 1n },
      state: "paused",
    });
    assert.deepEqual(resumed.checkpoint, { cursor: "synthetic-10" });
    await assert.rejects(
      repository.resumeBatch(h.tenantId, batch.id, {
        ...identity,
        transformerVersion: "transformer-v2",
        checkpoint: { cursor: "synthetic-11" },
        counters: { rowsRead: 11n, rowsWritten: 9n, rowsHeld: 1n, rowsSkippedStructureOnly: 1n },
        state: "running",
      }),
      /legacy_import_checkpoint_identity_mismatch/,
    );
    await assert.rejects(
      repository.resumeBatch(h.tenantId, batch.id, {
        ...identity,
        dictionaryVersion: "dictionary-v2",
        checkpoint: { cursor: "synthetic-11" },
        counters: { rowsRead: 11n, rowsWritten: 9n, rowsHeld: 1n, rowsSkippedStructureOnly: 1n },
        state: "running",
      }),
      /legacy_import_checkpoint_identity_mismatch/,
    );
    const unchanged = await repository.findBatch(h.tenantId, batch.id);
    assert.deepEqual(unchanged?.checkpoint, { cursor: "synthetic-10" });
  });

  test("B-LEG-M14-04 I3: os 7 dicionários persistem e reexecutam exatamente 128 registros + mapas", async () => {
    const h = await harness();
    const repository = new PrismaLegacyImportRepository(h.role.client as PrismaClient);
    const batch = await repository.createBatch(h.tenantId, identity);
    const dictionaries = LEGACY_DICTIONARY_NAMES.map((name) =>
      compileLegacyDictionary(name, identity.dictionaryVersion, dictionaryRows(name)),
    );
    const writer = {
      persistDictionaryEntry: (entry: Parameters<typeof repository.persistDictionaryEntry>[2]) =>
        repository.persistDictionaryEntry(h.tenantId, batch.id, entry),
    };

    await persistLegacyDictionaryCatalog(dictionaries, writer);
    await persistLegacyDictionaryCatalog(dictionaries, writer);

    assert.equal(
      await h.admin.historicalRecord.count({
        where: { tenant_id: h.tenantId, record_class: "legacy_dictionary", import_batch_id: batch.id },
      }),
      128,
    );
    assert.equal(
      await h.admin.legacyRecordMap.count({ where: { tenant_id: h.tenantId, import_batch_id: batch.id } }),
      128,
    );
    const statusFive = await h.admin.legacyRecordMap.findFirstOrThrow({
      where: { tenant_id: h.tenantId, source_table: "status_veiculos", source_key: "0005" },
    });
    assert.equal(statusFive.source_key, "0005");
    assert.equal(statusFive.source_key_normalized, "5");
    const historical = await h.admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: h.tenantId, id: statusFive.target_id },
    });
    assert.equal((historical.payload as { label?: string }).label, "Em Pátio");
  });

  const identity = {
    sourceSnapshot: "synthetic-snapshot-sha256",
    extractorVersion: "extractor-v1",
    transformerVersion: "transformer-v1",
    dictionaryVersion: "dictionary-v1",
    scope: "archive" as const,
  };

  function dictionaryRows(name: LegacyDictionaryName): readonly LegacyDictionaryRow[] {
    return Array.from({ length: LEGACY_DICTIONARY_EXPECTED_COUNTS[name] }, (_, index) => ({
      sourceCode: name === "status_veiculos" && index === 4 ? "0005" : `synthetic-${index + 1}`,
      label: name === "status_veiculos" && index === 4 ? "Em Pátio" : `Valor sintético ${index + 1}`,
      targetId: randomUUID(),
      inactive: index === 0,
    }));
  }

  function mapInput(importBatchId: string, targetId: string) {
    return {
      sourceSystem: "synthetic_legacy",
      sourceTable: "status_veiculos",
      sourceKey: "5",
      targetModel: "HistoricalRecord",
      targetId,
      relationType: "1:N" as const,
      importBatchId,
    };
  }

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({ data: { name: `Idempotência sintética ${suffix}`, slug: `legacy-idem-${suffix}` } });
    return { admin, role, tenantId: tenant.id };
  }
}
