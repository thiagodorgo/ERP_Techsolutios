import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { LegacyM10ParityService } from "../src/modules/legacy-import/reconciliation-m10-parity.service.js";
import { createLegacyReconciliationRouter } from "../src/modules/legacy-import/reconciliation.routes.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LEGACY_IMPORT_STATES } from "../src/modules/legacy-import/legacy-import.types.js";
import { PrismaLegacyM10ParityRepository } from "../src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

test("05a Postgres: lote, lease, cardinalidade, rollback e replay", async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "O job backend-postgres fornece DATABASE_URL");
  const admin = createPrismaClient(connection);
  const role = await createEphemeralRole(admin, connection);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const actorId = randomUUID();
  const batchId = randomUUID();
  const targetId = randomUUID();
  const sourceKey = "chave-da-fixture";
  const sourceSystem = "legacy";
  const sourceTable = "reboques";
  const repository = new PrismaLegacyM10ParityRepository(role.client);
  const run = (repo = repository) => repo.generate(tenantId, batchId, actorId);
  const rows = () => admin.legacyReconciliationResult.findMany({
    where: { tenant_id: tenantId, import_batch_id: batchId }, orderBy: [{ report_version: "asc" }, { dimension: "asc" }],
  });
  const digest = async () => {
    const [result] = await admin.$queryRaw<{ digest: string | null }[]>`
      SELECT md5(string_agg(dimension||'|'||report_version||'|'||status||'|'||result::text||'|'||
        integrity_sha256||'|'||coalesce(generated_by::text,'')||'|'||updated_at::text,
        E'\n' ORDER BY report_version, dimension)) AS digest
      FROM legacy_reconciliation_results
      WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
    `;
    return result?.digest;
  };

  async function generateThroughHttp(failing: PrismaLegacyM10ParityRepository) {
    const app = express();
    app.use(createLegacyReconciliationRouter(undefined, async () => new LegacyM10ParityService(failing)));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/legacy-import/batches/${batchId}/reconciliation/m10`, {
        method: "POST",
        headers: {
          "x-tenant-id": tenantId, "x-user-id": actorId, "x-role": "tenant_admin",
          "x-permissions": "legacy_import:write,legacy_import:read_reconciliation",
        },
      });
      assert.equal(response.status, 500);
      assert.equal((await response.json()).error.reason, "reconciliation_generation_failed");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }
  const putMap = (id: string) => admin.legacyRecordMap.create({ data: {
    tenant_id: tenantId, import_batch_id: batchId, source_system: sourceSystem, source_table: sourceTable,
    source_key: sourceKey, source_key_normalized: sourceKey, target_model: "ProviderVehicle", target_id: id,
    relation_type: "1:1",
  } });


  function pause(when: "after:batch" | "after:lease") {
    const arrived = deferred();
    const resume = deferred();
    const repository = new PrismaLegacyM10ParityRepository(role.client, async (step) => {
      if (step !== when) return;
      arrived.resolve();
      await resume.promise;
    });
    return { arrived: arrived.promise, release: resume.resolve, repository };
  }

  async function importerWaiting() {
    const [observed] = await admin.$queryRaw<Array<{ waiting: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE usename = ${role.roleName} AND wait_event_type = 'Lock'
      ) AS waiting
    `;
    return observed?.waiting === true;
  }

  async function commitBeforeWaiter<T>(
    step: "after:lease", compete: () => Promise<T>, observation: { waiting(): Promise<boolean> },
  ) {
    const gate = pause(step);
    const first = settle(run(gate.repository));
    let waiter: ReturnType<typeof settle<T>> | undefined;
    let finishedEarly = false;
    try {
      await Promise.race([gate.arrived, first.then(() => assert.fail("a primeira geração terminou antes da barreira"))]);
      waiter = settle(compete()).then((result) => {
        finishedEarly = true;
        return result;
      });
      const deadline = Date.now() + 3000;
      let observed = false;
      while (!observed && !finishedEarly && Date.now() < deadline) observed = await observation.waiting();
      assert.equal(observed, true, "a operação concorrente deve esperar no PostgreSQL");
    } finally {
      gate.release();
      await Promise.all([first, waiter]);
    }
    const firstResult = await first;
    assert.ok("value" in firstResult);
    assert.ok(waiter);
    return { first: firstResult.value, second: await waiter };
  }
  try {
    await admin.tenant.create({ data: { id: tenantId, slug: `m10-05a-${tenantId}`, name: "Organização sintética 05a" } });
    await admin.legacyImportBatch.create({ data: {
      id: batchId, tenant_id: tenantId, source_snapshot: "synthetic", extractor_version: "fixture",
      transformer_version: "fixture", dictionary_version: "fixture", scope: "archive", state: "done",
    } });
    await t.test("N8: lote vazio persiste blocked e conteúdo nothing_compared", async () => {
      const report = await run();
      assert.deepEqual(report.status, { map_integrity: "nothing_compared", field_parity: "nothing_compared" });
      assert.equal(report.overallStatus, "nothing_compared");
      const persisted = await rows();
      assert.equal(persisted.length, 2);
      for (const row of persisted) {
        assert.equal(row.status, "blocked");
        assert.equal((row.result as { status: string }).status, "nothing_compared");
      }
      const reader = new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(role.client), {
        listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
      });
      const actor = { tenantId, userId: actorId, roles: [], explicitPermissions: true,
        permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const };
      const read = await reader.get(actor, batchId, "m10_parity@1");
      assert.equal(read.status, report.overallStatus);
      assert.deepEqual(read.dimensionStatuses, report.status);
      await admin.legacyReconciliationResult.deleteMany({ where: { tenant_id: tenantId, import_batch_id: batchId } });
    });
    const archived = await admin.historicalRecord.create({ data: {
      tenant_id: tenantId, import_batch_id: batchId, source_system: sourceSystem, source_table: sourceTable,
      source_key: sourceKey, record_class: "work", period_state: "historical", payload_schema_version: "reboques@1",
      payload: { rb_id: sourceKey, rb_placa: "ABC-1D23", rb_tipo: "Plataforma Hidráulica",
        rb_apagado: "N", rb_empresa: null, rb_auto_socorro: null },
    } });
    const target = await admin.providerVehicle.create({ data: {
      id: targetId, tenant_id: tenantId, plate: "ABC1D23", kind: "PLATAFORMA_HIDRAULICA",
    } });
    const mapping = await putMap(target.id);
    await admin.legacyReconciliationResult.create({ data: {
      tenant_id: tenantId, import_batch_id: batchId, report_version: "legacy_reconciliation@1",
      dimension: "counts", status: "ready", result: {}, integrity_sha256: "0".repeat(64),
    } });

    await t.test("T-R-06: lote indisponível fora da organização autenticada", async () => {
      await admin.tenant.create({ data: {
        id: otherTenantId, slug: `m10-05a-${otherTenantId}`, name: "Outra organização sintética 05a",
      } });
      const before = await digest();
      await assert.rejects(repository.generate(otherTenantId, batchId, actorId), {
        statusCode: 404, reason: "legacy_import_batch_not_found",
      });
      assert.equal(await digest(), before);
      const reports = new PrismaLegacyReconciliationRepository(role.client);
      assert.deepEqual(await reports.list(otherTenantId, batchId), []);
    });

    await t.test("T-R-04: nenhum estado anterior ao done produz relatório", async () => {
      const before = await digest();
      for (const state of LEGACY_IMPORT_STATES.filter((value) => value !== "done")) {
        await admin.legacyImportBatch.update({ where: { id: batchId }, data: { state } });
        await assert.rejects(run(), { statusCode: 409, reason: "batch_not_done" });
        assert.equal(await digest(), before);
      }
      await admin.legacyImportBatch.update({ where: { id: batchId }, data: { state: "done" } });
    });

    await t.test("T-R-05: lease viva recusa e lease vencida é preservada", async () => {
      const token = randomUUID();
      const before = await digest();
      const lease = await admin.legacyImportTenantLease.create({ data: {
        tenant_id: tenantId, import_batch_id: batchId, owner_token: token, generation: 1n,
        acquired_at: new Date(0), heartbeat_at: new Date(1), expires_at: new Date("2100-01-01"),
      } });
      try {
        await assert.rejects(run(), { statusCode: 409, reason: "legacy_import_load_in_progress" });
        assert.equal(await digest(), before);
        await admin.legacyImportTenantLease.update({ where: { tenant_id: tenantId }, data: { expires_at: new Date(2) } });
        await run();
        const after = await admin.legacyImportTenantLease.findUniqueOrThrow({ where: { tenant_id: tenantId } });
        assert.equal(after.owner_token, lease.owner_token);
        assert.equal(after.expires_at.getTime(), 2);
      } finally {
        await admin.legacyImportTenantLease.delete({ where: { tenant_id: tenantId } });
      }
    });
    await admin.legacyReconciliationResult.deleteMany({ where: { tenant_id: tenantId, report_version: "m10_parity@1" } });

    await t.test("T-R-07: falha após o primeiro upsert preserva a versão antiga", async () => {
      const before = await digest();
      const failing = new PrismaLegacyM10ParityRepository(role.client, async (step) => {
        if (step === "upsert:map_integrity") throw new Error("fixture");
      });
      await generateThroughHttp(failing);
      assert.equal(await digest(), before);
      assert.deepEqual((await rows()).map((row) => row.report_version), ["legacy_reconciliation@1"]);
      assert.equal(await admin.legacyImportTenantLease.count({ where: { tenant_id: tenantId } }), 0);
    });


    await t.test("T-R-20: sentinela passa nos CHECKs e rollback desfaz o INSERT", async () => {
      const token = randomUUID();
      const rollback = new Error("rollback da fixture");
      await assert.rejects(withTenantRls(role.client, tenantId, async (tx) => {
        const inserted = await tx.$queryRaw<{ inserted: number }[]>`
          INSERT INTO legacy_import_tenant_leases
            (tenant_id, import_batch_id, owner_token, generation, acquired_at, heartbeat_at, expires_at, updated_at)
          SELECT ${tenantId}::uuid, ${batchId}::uuid, ${token}::uuid, 1, t - make_interval(secs => 1), t - make_interval(secs => 1), t, t
          FROM (SELECT clock_timestamp() AS t) n
          ON CONFLICT (tenant_id) DO NOTHING
          RETURNING 1 AS inserted
        `;
        assert.deepEqual(inserted, [{ inserted: 1 }]);
        throw rollback;
      }), (error) => error === rollback);
      assert.equal(await admin.legacyImportTenantLease.count({ where: { tenant_id: tenantId, owner_token: token } }), 0);
    });

    await t.test("T-R-13: versões coexistentes são lidas separadamente do PostgreSQL", async () => {
      await admin.legacyReconciliationResult.createMany({ data: ["money", "fiscal", "media", "parity"].map((dimension) => ({
        tenant_id: tenantId, import_batch_id: batchId, report_version: "legacy_reconciliation@1",
        dimension, status: "ready", result: {}, integrity_sha256: "0".repeat(64),
      })) });
      await run();
      const service = new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(role.client), {
        listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
      });
      const actor = {
        tenantId, userId: actorId, roles: [], explicitPermissions: true,
        permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const,
      };
      assert.equal((await service.get(actor, batchId)).version, "legacy_reconciliation@1");
      assert.equal((await service.get(actor, batchId, "m10_parity@1")).version, "m10_parity@1");
      await assert.rejects(service.get(actor, batchId, "outside-allowlist"), { reason: "invalid_report_version" });
      await admin.legacyReconciliationResult.updateMany({
        where: { tenant_id: tenantId, report_version: "m10_parity@1", dimension: "field_parity" },
        data: { integrity_sha256: "b".repeat(64) },
      });
      await assert.rejects(service.get(actor, batchId, "m10_parity@1"), { reason: "reconciliation_integrity_mismatch" });
      await run();
    });
    await t.test("T-R-01/T-R-10: duas dimensões, hash igual e sentinela removida", async () => {
      const first = await run();
      const repeated = await run();
      assert.deepEqual(first.status, { map_integrity: "ok", field_parity: "ok" });
      assert.equal(repeated.integritySha256, first.integritySha256);
      const latest = (await rows()).filter((row) => row.report_version === "m10_parity@1");
      assert.deepEqual(latest.map((row) => row.dimension), ["field_parity", "map_integrity"]);
      assert.ok(latest.every((row) => row.integrity_sha256 === first.integritySha256 && row.generated_by === actorId));
      assert.equal(await admin.legacyImportTenantLease.count({ where: { tenant_id: tenantId } }), 0);
    });

    await t.test("T-R-08/T-R-02: falha após o último upsert preserva o snapshot e a nova geração vê a diferença", async () => {
      const before = await digest();
      await admin.providerVehicle.update({ where: { id: targetId }, data: { plate: "ZZZ9Z99" } });
      const failing = new PrismaLegacyM10ParityRepository(role.client, async (step) => {
        if (step === "upsert:field_parity") throw new Error("fixture");
      });
      await generateThroughHttp(failing);
      assert.equal(await digest(), before);
      const next = await run();
      assert.equal(next.status.field_parity, "blocked");
      const fields = (await rows()).find((row) => row.dimension === "field_parity")?.result as {
        differences: Array<{ historicalRecordId: string; targetId: string; state: string }>;
      };
      assert.ok(fields.differences.some((entry) =>
        entry.historicalRecordId === archived.id && entry.targetId === targetId && entry.state === "different"));
    });

    await t.test("T-R-03: cardinalidade incorreta ou alvo inexistente bloqueia", async () => {
      const bad = await putMap(randomUUID());
      for (const [state, removeId] of [
        ["map_duplicate", mapping.id], ["target_missing", bad.id], ["map_missing", null],
      ] as const) {
        assert.equal((await run()).status.map_integrity, "blocked");
        const report = (await rows()).find((row) => row.dimension === "map_integrity")?.result as {
          differences: Array<{ historicalRecordId: string; state: string }>;
        };
        assert.ok(report.differences.some((entry) => entry.historicalRecordId === archived.id && entry.state === state));
        if (removeId) await admin.legacyRecordMap.delete({ where: { id: removeId } });
      }
    });

    await t.test("T-R-09/T-R-19: gerações simultâneas mantêm duas dimensões e recusam o segundo snapshot", async () => {
      for (const previous of [true, false]) {
        for (let repetition = 0; repetition < 10; repetition++) {
          if (previous) await run();
          else await admin.legacyReconciliationResult.deleteMany({ where: { tenant_id: tenantId, report_version: "m10_parity@1" } });
          const { first, second } = await commitBeforeWaiter("after:lease", run, {
            async waiting() {
              const [observed] = await admin.$queryRaw<Array<{ waiting: boolean }>>`
                SELECT EXISTS (
                  SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
                  WHERE NOT l.granted AND l.locktype = 'advisory' AND a.usename = ${role.roleName}
                ) AS waiting
              `;
              return observed?.waiting === true;
            },
          });
          assert.equal(first.reportVersion, "m10_parity@1");
          assert.ok("error" in second);
          assert.match(String((second.error as { reason?: string }).reason), /^reconciliation_concurrent$/);
          assert.equal((second.error as { statusCode?: number }).statusCode, 409);
          assert.equal((await rows()).filter((row) => row.report_version === "m10_parity@1").length, 2);
        }
      }
    });

    const loader = new PrismaLegacyImportRepository(role.client);
    const other = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "loader-fixture", extractor_version: "fixture",
      transformer_version: "fixture", dictionary_version: "fixture", scope: "archive", state: "planned",
    } });
    const acquireOther = () => loader.acquireLeaseForBatch(tenantId, other.id);

    await t.test("T-R-16: carga real aguarda a reconciliação quando a organização estava sem lease", async () => {
      for (let repetition = 0; repetition < 10; repetition++) {
        const { first, second } = await commitBeforeWaiter("after:lease", acquireOther, { waiting: importerWaiting });
        assert.equal(first.reportVersion, "m10_parity@1");
        assert.ok("value" in second);
        const lease = await admin.legacyImportTenantLease.findUniqueOrThrow({ where: { tenant_id: tenantId } });
        assert.equal(lease.import_batch_id, other.id);
        assert.equal(lease.owner_token, second.value.ownerToken);
        await admin.legacyImportTenantLease.delete({ where: { tenant_id: tenantId } });
      }
    });

    await t.test("T-R-17: retomada aguarda lease vencida; lote diferente roda após a sentinela", async () => {
      await admin.legacyImportTenantLease.create({ data: {
        tenant_id: tenantId, import_batch_id: batchId, owner_token: randomUUID(), generation: 1n,
        acquired_at: new Date(0), heartbeat_at: new Date(1), expires_at: new Date(2),
      } });
      const resumed = await commitBeforeWaiter("after:lease", () => loader.acquireLeaseForBatch(tenantId, batchId), { waiting: importerWaiting });
      assert.ok("value" in resumed.second);
      assert.equal(resumed.second.value.generation, 2n);
      await admin.legacyImportTenantLease.delete({ where: { tenant_id: tenantId } });
      await admin.legacyImportBatch.update({ where: { id: batchId }, data: { state: "done" } });
      await run();
      assert.equal(await admin.legacyImportTenantLease.count({ where: { tenant_id: tenantId } }), 0);
      await acquireOther();
      assert.equal((await admin.legacyImportTenantLease.findUniqueOrThrow({ where: { tenant_id: tenantId } })).import_batch_id, other.id);
      await admin.legacyImportTenantLease.delete({ where: { tenant_id: tenantId } });
    });

    await t.test("T-R-18: lease comprometida após o snapshot impede a gravação", async () => {
      const before = await digest();
      const gate = pause("after:batch");
      const reconciliation = settle(run(gate.repository));
      try {
        await Promise.race([gate.arrived, reconciliation.then(() => assert.fail("a reconciliação terminou antes da barreira"))]);
        await acquireOther();
      } finally {
        gate.release();
      }
      const result = await reconciliation;
      assert.ok("error" in result);
      const failure = result.error as { statusCode: number; reason: string };
      assert.equal(failure.statusCode, 409);
      assert.ok(["reconciliation_concurrent", "legacy_import_load_in_progress"].includes(failure.reason));
      t.diagnostic(failure.reason);
      assert.equal(await digest(), before);
      await admin.legacyImportTenantLease.delete({ where: { tenant_id: tenantId } });
    });
  } finally {
    await admin.legacyReconciliationResult.deleteMany({ where: { tenant_id: tenantId } });
    await admin.legacyImportTenantLease.deleteMany({ where: { tenant_id: tenantId } });
    await admin.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
    await admin.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
    await admin.providerVehicle.deleteMany({ where: { tenant_id: tenantId } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } });
    await role.drop();
    await admin.$disconnect();
  }
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function settle<T>(promise: Promise<T>): Promise<{ value: T } | { error: unknown }> {
  return promise.then((value) => ({ value }), (error: unknown) => ({ error }));
}
