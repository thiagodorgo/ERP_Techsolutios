import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { M09ReadinessRepository } from "../src/modules/legacy-import/m09-readiness.repository.js";
import { persistedM09SampleChains, readPersistedM09Readiness } from "../src/modules/legacy-import/m09-persisted-readiness.js";
import { m09PersistedFixture } from "./helpers/m09-persisted-evidence.js";

test("T-M09-PERSIST-DB retrato do lote e cadeia persistida no PostgreSQL da virada", async () => {
  assert.ok(process.env.DATABASE_URL, "O GitHub fornece PostgreSQL descartável migrado");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("synthetic_test_rollback");
  try {
    await assert.rejects(client.$transaction(async (tx) => {
      const tenantId = randomUUID();
      const batchId = randomUUID();
      const identity = { batch_ref: batchId, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
        approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2" };
      const fixture = m09PersistedFixture(tenantId, batchId, identity);
      fixture.snapshot.originals[0]!.id = randomUUID();
      fixture.snapshot.processes[0]!.id = randomUUID();
      for (const map of fixture.snapshot.maps) {
        map.id = randomUUID();
        map.targetId = map.targetModel === "HistoricalRecord" ? fixture.snapshot.originals[0]!.id : fixture.snapshot.processes[0]!.id;
      }
      await tx.tenant.create({ data: { id: tenantId, name: "Retrato sintético M09", slug: `m09-snapshot-${tenantId}` } });
      await setTenantRlsContext(tx, tenantId);
      const makeBatch = (id: string) => tx.legacyImportBatch.create({ data: {
        id, tenant_id: tenantId, source_snapshot: identity.snapshot_sha256, scope: "archive", state: "done",
        extractor_version: "extractor@1", transformer_version: "v2", dictionary_version: "dictionary@1",
        source_organization_map_version: "mapping@1",
      } });
      await makeBatch(batchId);
      const otherBatchId = randomUUID();
      await makeBatch(otherBatchId);
      const service = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária sintética" } });
      const profile = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id,
      } });
      const processId = fixture.snapshot.processes[0]!.id;
      const process = await tx.impoundProcess.create({ data: {
        id: processId, tenant_id: tenantId, profile_id: profile.id, origin_authority: "Autoridade sintética",
        vehicle_unidentified: true, unidentified_reason: "Em identificação", status: "LOTTED",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS", regime_daily_service_catalog_id: service.id, regime_release_requirements: [],
      } });
      const original = fixture.snapshot.originals[0]!;
      await tx.historicalRecord.create({ data: {
        id: original.id, tenant_id: tenantId, source_system: original.sourceSystem, source_table: original.sourceTable,
        source_key: original.sourceKey, integrity_sha256: original.integritySha256, payload: { ve_id: "1" },
        record_class: "historical", period_state: "open", payload_schema_version: "veiculos@2", import_batch_id: batchId,
      } });
      for (const map of fixture.snapshot.maps) {
        await tx.legacyRecordMap.create({ data: {
          id: map.id, tenant_id: tenantId, source_system: map.sourceSystem,
          source_table: map.targetModel === "HistoricalRecord" ? "veiculos.ve_id" : map.sourceTable,
          source_key: map.sourceKey, source_key_normalized: map.sourceKey, target_model: map.targetModel,
          target_id: map.targetId, relation_type: "1:1", import_batch_id: batchId,
        } });
      }
      let reads = 0;
      const executor = { $queryRaw: (async (...args: Parameters<typeof tx.$queryRaw>) => {
        reads++;
        return tx.$queryRaw(...args);
      }) as typeof tx.$queryRaw };
      const repository = new M09ReadinessRepository();
      const stored = await repository.readSnapshot(executor, tenantId, batchId);
      assert.equal(reads, 1, "uma instrução lê todos os elos no mesmo retrato MVCC");
      assert.ok(stored);
      assert.equal(stored.batch.id, batchId);
      assert.deepEqual(stored.originals.map(({ id }) => id), [original.id]);
      assert.deepEqual(stored.processes, [{ id: process.id }]);
      assert.equal(stored.maps.length, 2);
      const samples = persistedM09SampleChains(stored);
      assert.equal(samples.length, 1);
      const input = { ...fixture.input, sampleChains: samples };
      assert.equal((await readPersistedM09Readiness(tx, tenantId, batchId, identity, input))?.status, "ready");
      const empty = await repository.readSnapshot(tx, tenantId, otherBatchId);
      assert.ok(empty);
      assert.deepEqual([empty.originals, empty.maps, empty.processes], [[], [], []], "não mistura lotes da organização");
      assert.equal(await repository.readSnapshot(tx, tenantId, randomUUID()), undefined);
      await tx.legacyRecordMap.updateMany({ where: { tenant_id: tenantId, import_batch_id: batchId,
        target_model: "ImpoundProcess" }, data: { import_batch_id: otherBatchId } });
      const blocked = await readPersistedM09Readiness(tx, tenantId, batchId, identity, input);
      assert.equal(blocked?.status, "blocked", "mapa que mudou de lote não sustenta o recibo anterior");
      assert.ok(blocked.blockerCodes.includes("sample_chains_invalid"));
      assert.deepEqual(await tx.impoundProcess.findMany({ where: { tenant_id: tenantId, id: processId }, select: { id: true } }),
        [{ id: processId }], "a leitura recusada não altera o processo");
      throw rollback;
    }, { isolationLevel: "ReadCommitted", timeout: 60_000 }), (error) => error === rollback);
  } finally {
    await client.$disconnect();
  }
});
