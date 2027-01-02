import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { payloadSchemaVersion } from "../src/modules/legacy-archive/legacy-archive.types.js";
import type { CommitLegacyImportTableInput, LegacyHistoricalRecordInput } from "../src/modules/legacy-import/legacy-import.types.js";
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
    await h.admin.historicalAttachment.deleteMany({ where: { tenant_id: h.tenantId } });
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

  test("T-07A-04: dicionário divergente falha antes da escrita da tabela", async () => {
    const h = await harness();
    const { repository, input } = await tableCommitFixture(h, "origem-identidade-divergente");
    const before = await tableCommitState(h, input.batchId);
    assert.deepEqual(before.batch.checkpoint, { nextTableIndex: 1, lastTable: "status_veiculos" });
    assert.equal(before.records.length, 1);
    assert.equal(before.maps.length, 1);

    await assert.rejects(
      repository.commitTable(h.tenantId, { ...input, dictionaryVersion: "dictionary-v2" }),
      { code: "legacy_import_checkpoint_identity_mismatch", reason: "snapshot_or_version_or_scope_changed" },
    );

    assert.deepEqual(await tableCommitState(h, input.batchId), before);
  });

  test("T-07A-05: identidade completa e igual permite commit e retomada", async () => {
    const h = await harness();
    const { repository, input } = await tableCommitFixture(h, "origem-identidade-igual");
    const before = await tableCommitState(h, input.batchId);
    const committed = await repository.commitTable(h.tenantId, input);
    const checkpoint = { nextTableIndex: 2, lastTable: "motoristas" };
    const written = await tableCommitState(h, input.batchId);

    assert.equal(committed.records.length, 1);
    const [record] = committed.records;
    assert.deepEqual(written.batch, committed.batch);
    assert.deepEqual(written.batch.checkpoint, checkpoint);
    assert.equal(written.batch.rows_read, 2n);
    assert.equal(written.batch.rows_written, 2n);
    assert.equal(written.batch.dictionary_version, identity.dictionaryVersion);
    assert.deepEqual(written.records.filter((row) => row.source_table !== input.table), before.records);
    assert.deepEqual(written.records.filter((row) => row.source_table === input.table), [record]);
    assert.deepEqual(record.payload, input.records[0]?.payload);
    assert.deepEqual(written.maps.filter((map) => map.target_id !== record.id), before.maps);
    assert.deepEqual(
      written.maps.filter((map) => map.target_id === record.id).map((map) => ({
        targetModel: map.target_model,
        sourceTable: map.source_table,
        sourceKey: map.source_key,
      })),
      [{ targetModel: "HistoricalRecord", sourceTable: "motoristas.mt_id", sourceKey: record.source_key }],
    );
    assert.deepEqual(written.drivers, before.drivers);

    const paused = await repository.resumeBatch(h.tenantId, input.batchId, {
      ...identity, checkpoint, counters: input.counters, state: "paused",
    });
    assert.equal(paused.state, "paused");
    assert.deepEqual(await tableCommitState(h, input.batchId), { ...written, batch: paused });

    const resumed = await repository.resumeBatch(h.tenantId, input.batchId, {
      ...identity, checkpoint, counters: input.counters, state: "running",
    });
    assert.deepEqual(await tableCommitState(h, input.batchId), { ...written, batch: resumed });

    const replay = await repository.commitTable(h.tenantId, input);
    assert.deepEqual(replay.records.map((row) => row.id), [record.id]);
    assert.deepEqual(await tableCommitState(h, input.batchId), { ...written, batch: replay.batch });

    const completed = await repository.resumeBatch(h.tenantId, input.batchId, {
      ...identity, checkpoint, counters: input.counters, state: "done", finishedAt: new Date(),
    });
    assert.equal(completed.state, "done");
    assert.deepEqual(completed.checkpoint, checkpoint);
    assert.deepEqual(await tableCommitState(h, input.batchId), { ...written, batch: completed });
  });

  test("T-P12-03: commitTable de duvidas preserva anexo pendente e replay mantém a mesma origem", async () => {
    const h = await harness();
    const repository = new PrismaLegacyImportRepository(h.role.client);
    const batch = await repository.createBatch(h.tenantId, identity);
    const sourceKey = "origem-duvida-idempotencia";
    const input: CommitLegacyImportTableInput = {
      ...identity,
      batchId: batch.id,
      table: "duvidas",
      nextTableIndex: 1,
      records: [{
        sourceSystem: "synthetic_legacy",
        sourceTable: "duvidas",
        sourceKey,
        recordClass: "historical",
        periodState: "closed",
        businessDate: null,
        payload: { dv_id: sourceKey, dv_assunto: "Dúvida sintética" },
        payloadSchemaVersion: payloadSchemaVersion("duvidas"),
        integritySha256: "b".repeat(64),
        attachments: [{ sourceColumn: "dv_obs", kind: "legacy_base64", status: "pending_ingestion" }],
        recordMaps: [],
      }],
      issues: [],
      counters: { rowsRead: 1n, rowsWritten: 1n, rowsHeld: 0n, rowsSkippedStructureOnly: 0n },
    };
    const committed = await repository.commitTable(h.tenantId, input);
    assert.equal(committed.records.length, 1);
    const record = committed.records[0]!;
    const where = { tenant_id: h.tenantId, historical_record_id: record.id };
    const first = await h.admin.historicalAttachment.findMany({ where });
    assert.equal(first.length, 1);
    assert.equal(first[0]!.source_system, "synthetic_legacy");
    assert.equal(first[0]!.source_key, sourceKey);
    assert.equal(first[0]!.piece_role, "message_body");
    assert.equal(first[0]!.source_table, "duvidas");
    assert.equal(first[0]!.source_column, "dv_obs");
    assert.equal(first[0]!.kind, "legacy_base64");
    assert.equal(first[0]!.status, "pending_ingestion");
    assert.equal(first[0]!.import_batch_id, batch.id);
    assert.equal(first[0]!.storage_key, null);
    assert.equal(first[0]!.checksum_sha256, null);
    assert.ok(record.payload && typeof record.payload === "object" && !Array.isArray(record.payload));
    assert.equal("dv_obs" in record.payload, false, "o conteúdo não entra no JSON do acervo");

    const replay = await repository.commitTable(h.tenantId, input);
    assert.deepEqual(replay.records.map(({ id }) => id), [record.id]);
    assert.deepEqual(await h.admin.historicalAttachment.findMany({ where }), first);
    const savedBatch = await h.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } });
    assert.equal(savedBatch.rows_written, 1n, "replay não duplica o contador");
  });

  test("07a: projeção M03 mantém seu erro de versão do dicionário", async () => {
    const h = await harness();
    const { repository, input } = await tableCommitFixture(h, "origem-dicionario-m03");
    const before = await tableCommitState(h, input.batchId);

    await assert.rejects(repository.projectM03Archive(h.tenantId, {
      ...identity,
      dictionaryVersion: "dictionary-v2",
      importBatchId: input.batchId,
      sourceSystem: "synthetic_legacy",
      expected: null,
      page: [],
      identity: "synthetic-m03",
      complete: true,
    }), { message: "legacy_m03_dictionary_mismatch" });

    assert.deepEqual(await tableCommitState(h, input.batchId), before);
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
        where: { tenant_id: h.tenantId, record_class: "historical", import_batch_id: batch.id },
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

  async function tableCommitFixture(h: Harness, sourceKey: string) {
    const repository = new PrismaLegacyImportRepository(h.role.client);
    const batch = await repository.createBatch(h.tenantId, identity);
    const record = (table: "status_veiculos" | "motoristas", keyColumn: string): LegacyHistoricalRecordInput => ({
      sourceSystem: "synthetic_legacy",
      sourceTable: table,
      sourceKey,
      recordClass: "historical",
      periodState: "closed",
      businessDate: null,
      payload: { [keyColumn]: sourceKey },
      payloadSchemaVersion: table === "motoristas" ? payloadSchemaVersion(table) : "status_veiculos@1",
      integritySha256: "a".repeat(64),
      attachments: [],
      recordMaps: [{ sourceTable: `${table}.${keyColumn}`, sourceKey, relationType: "1:1" }],
    });
    const first = await repository.commitTable(h.tenantId, {
      ...identity,
      batchId: batch.id,
      table: "status_veiculos",
      nextTableIndex: 1,
      records: [record("status_veiculos", "sv_id")],
      issues: [],
      counters: { rowsRead: 1n, rowsWritten: 1n, rowsHeld: 0n, rowsSkippedStructureOnly: 0n },
    });
    const input: CommitLegacyImportTableInput = {
      ...identity,
      batchId: first.batch.id,
      table: "motoristas",
      nextTableIndex: 2,
      records: [record("motoristas", "mt_id")],
      issues: [],
      counters: { rowsRead: 2n, rowsWritten: 2n, rowsHeld: 0n, rowsSkippedStructureOnly: 0n },
    };
    return { repository, input };
  }

  async function tableCommitState(h: Harness, batchId: string) {
    const where = { tenant_id: h.tenantId, import_batch_id: batchId };
    return {
      batch: await h.admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId, id: batchId } }),
      records: await h.admin.historicalRecord.findMany({ where, orderBy: { id: "asc" } }),
      maps: await h.admin.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } }),
      drivers: await h.admin.towDriver.findMany({ where: { tenant_id: h.tenantId }, orderBy: { id: "asc" } }),
    };
  }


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
