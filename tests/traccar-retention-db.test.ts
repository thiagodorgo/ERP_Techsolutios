import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { runTrackingRetentionBatch } from "../src/modules/field-location/tracking-retention.js";

// Run only in the disposable database window after migrate deploy.
test("T-DB-01 retenção: prazo, lote, organização, telemetria e manifesto atômico", {
  skip: !process.env.DATABASE_URL,
}, async (t) => {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  const tenants: string[] = [];
  async function fixture() {
    const tenant = randomUUID(), user = randomUUID(), vehicle = randomUUID(), binding = randomUUID();
    const slug = `retention-${tenant}`;
    await db.$executeRaw`INSERT INTO tenants(id, name, slug) VALUES (${tenant}::uuid, ${slug}, ${slug})`;
    tenants.push(tenant);
    await db.$executeRaw`INSERT INTO users(id, tenant_id, name, email)
      VALUES (${user}::uuid, ${tenant}::uuid, 'Retention fixture', ${`${user}@example.test`})`;
    await db.$executeRaw`INSERT INTO vehicles(id, tenant_id, plate, model)
      VALUES (${vehicle}::uuid, ${tenant}::uuid, ${`R${vehicle.slice(0, 7)}`}, 'Fixture')`;
    await db.$executeRaw`INSERT INTO vehicle_tracking_bindings(id, tenant_id, vehicle_id, instance_key, external_device_key)
      VALUES (${binding}::uuid, ${tenant}::uuid, ${vehicle}::uuid, ${tenant}, ${binding})`;
    async function position(age: number, telemetry = false, receivedAge = age) {
      const location = randomUUID(), receipt = randomUUID();
      await db.$executeRaw`INSERT INTO field_operator_locations
        (id, tenant_id, operator_user_id, source, latitude, longitude, recorded_at, received_at, metadata)
        VALUES (${location}::uuid, ${tenant}::uuid, ${user}::uuid, 'traccar', 0, 0,
          CURRENT_TIMESTAMP - ${age} * INTERVAL '1 day',
          CURRENT_TIMESTAMP - ${receivedAge} * INTERVAL '1 day', '{}'::jsonb)`;
      await db.$executeRaw`INSERT INTO traccar_ingress_receipts
        (id, tenant_id, instance_key, message_kind, external_event_key, payload_digest,
         binding_id, vehicle_id, location_id, traccar_device_id, fix_time, received_at)
        VALUES (${receipt}::uuid, ${tenant}::uuid, ${tenant}, 'position', ${receipt}, ${'a'.repeat(64)},
          ${binding}::uuid, ${vehicle}::uuid, ${location}::uuid, ${binding},
          CURRENT_TIMESTAMP - ${age} * INTERVAL '1 day',
          CURRENT_TIMESTAMP - ${receivedAge} * INTERVAL '1 day')`;
      if (telemetry) await db.$executeRaw`INSERT INTO vehicle_telemetry_events
        (tenant_id, vehicle_id, binding_id, receipt_id, kind, source, ignition, occurred_at)
        VALUES (${tenant}::uuid, ${vehicle}::uuid, ${binding}::uuid, ${receipt}::uuid,
          'sample', 'forward', false, CURRENT_TIMESTAMP - ${age} * INTERVAL '1 day')`;
      return { location, receipt };
    }
    async function event(telemetry: boolean) {
      const receipt = randomUUID();
      await db.$executeRaw`INSERT INTO traccar_ingress_receipts
        (id, tenant_id, instance_key, message_kind, external_event_key, payload_digest,
         binding_id, vehicle_id, traccar_device_id, fix_time, received_at)
        VALUES (${receipt}::uuid, ${tenant}::uuid, ${tenant}, 'event', ${receipt}, ${'b'.repeat(64)},
          ${binding}::uuid, ${vehicle}::uuid, ${binding},
          CURRENT_TIMESTAMP - INTERVAL '100 days', CURRENT_TIMESTAMP - INTERVAL '100 days')`;
      if (telemetry) await db.$executeRaw`INSERT INTO vehicle_telemetry_events
        (tenant_id, vehicle_id, binding_id, receipt_id, kind, source, occurred_at)
        VALUES (${tenant}::uuid, ${vehicle}::uuid, ${binding}::uuid, ${receipt}::uuid,
          'device_online', 'forward', CURRENT_TIMESTAMP - INTERVAL '100 days')`;
      return receipt;
    }
    return { tenant, user, position, event };
  }
  async function count(table: "traccar_ingress_receipts" | "field_operator_locations" | "tracking_retention_runs" | "vehicle_telemetry_events", tenant: string) {
    const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1::uuid`, tenant);
    return Number(rows[0]!.n);
  }
  try {
    const a = await fixture(), b = await fixture();
    const old1 = await a.position(100), old2 = await a.position(101);
    const kept = await a.position(120, true);
    await a.position(89);
    await a.position(120, false, 0); // delayed receipt is not immediately erased
    await b.position(150);

    assert.deepEqual(await runTrackingRetentionBatch(db, { tenantId: a.tenant }), { status: "disabled" });
    assert.equal(await count("traccar_ingress_receipts", a.tenant), 5);
    assert.equal(await count("tracking_retention_runs", a.tenant), 0);

    const first = await runTrackingRetentionBatch(db, { tenantId: a.tenant, enabled: true, batchSize: 1 });
    assert.equal(first.status, "completed");
    if (first.status !== "completed") throw new Error("enabled run did not complete");
    assert.equal(first.deletedReceipts, 1);
    assert.equal(first.deletedPositions, 1);
    assert.equal(first.retainedReceipts, 1);
    assert.equal(first.retainedPositions, 1);
    assert.equal(await count("traccar_ingress_receipts", b.tenant), 1);
    assert.equal(await count("field_operator_locations", b.tenant), 1);
    const second = await runTrackingRetentionBatch(db, { tenantId: a.tenant, enabled: true, batchSize: 1 });
    assert.equal(second.status, "completed");
    const third = await runTrackingRetentionBatch(db, { tenantId: a.tenant, enabled: true, batchSize: 1 });
    assert.equal(third.status, "completed");
    if (third.status === "completed") {
      assert.equal(third.deletedReceipts, 0);
      assert.equal(third.deletedPositions, 0);
    }
    assert.equal(await count("traccar_ingress_receipts", a.tenant), 3);
    assert.equal(await count("field_operator_locations", a.tenant), 3);
    assert.equal(await count("vehicle_telemetry_events", a.tenant), 1);
    const linked = await db.$queryRaw<Array<{ receipt_id: string; location_id: string }>>`
      SELECT e.receipt_id, r.location_id FROM vehicle_telemetry_events e
      JOIN traccar_ingress_receipts r ON r.tenant_id = e.tenant_id AND r.id = e.receipt_id
      WHERE e.tenant_id = ${a.tenant}::uuid`;
    assert.deepEqual(linked, [{ receipt_id: kept.receipt, location_id: kept.location }]);
    const manifests = await db.$queryRaw<Array<{ deleted_receipt_ids: string[]; deleted_position_ids: string[] }>>`
      SELECT deleted_receipt_ids, deleted_position_ids FROM tracking_retention_runs WHERE tenant_id = ${a.tenant}::uuid`;
    assert.deepEqual(manifests.flatMap(row => row.deleted_receipt_ids).sort(), [old1.receipt, old2.receipt].sort());
    assert.deepEqual(manifests.flatMap(row => row.deleted_position_ids).sort(), [old1.location, old2.location].sort());

    await t.test("T-DB-02 manifesto recusa prazo, lote e contagens inválidos no banco", async () => {
      const invalid = [
        { days: 89, batch: 1, ids: [], retained: 0 },
        { days: 90, batch: 0, ids: [], retained: 0 },
        { days: 90, batch: 501, ids: [], retained: 0 },
        { days: 90, batch: 1, ids: [old1.receipt, old2.receipt], retained: 0 },
        { days: 90, batch: 1, ids: [], retained: -1 },
      ];
      for (const value of invalid) {
        await assert.rejects(db.$executeRaw`INSERT INTO tracking_retention_runs
          (tenant_id, cutoff_at, retention_days, batch_size, deleted_receipt_ids, retained_receipts)
          VALUES (${a.tenant}::uuid, CURRENT_TIMESTAMP - INTERVAL '2160 hours',
            ${value.days}, ${value.batch}, ${value.ids}::uuid[], ${value.retained}::bigint)`);
      }
      await assert.rejects(db.$executeRaw`INSERT INTO tracking_retention_runs
        (tenant_id, cutoff_at, batch_size) VALUES
        (${a.tenant}::uuid, CURRENT_TIMESTAMP - INTERVAL '24 hours', 1)`);
    });

    // Real PostgreSQL transaction, injected audit failure: both DELETEs must roll back.
    const failing = new Proxy(db, { get(target, key) {
      if (key !== "$transaction") return Reflect.get(target, key, target);
      return (work: (tx: unknown) => Promise<unknown>, options: object) => target.$transaction(async tx => {
        const proxy = new Proxy(tx, { get(inner, method) {
          if (method !== "$queryRaw") return Reflect.get(inner, method, inner);
          return (strings: TemplateStringsArray, ...values: unknown[]) => {
            if (strings.join("").includes("INSERT INTO tracking_retention_runs")) throw new Error("audit unavailable");
            return inner.$queryRaw(strings, ...values);
          };
        } });
        return work(proxy);
      }, options);
    } });
    await assert.rejects(runTrackingRetentionBatch(failing, { tenantId: b.tenant, enabled: true }), /audit unavailable/);
    assert.equal(await count("traccar_ingress_receipts", b.tenant), 1);
    assert.equal(await count("field_operator_locations", b.tenant), 1);
    assert.equal(await count("tracking_retention_runs", b.tenant), 0);

    await a.event(false);
    await a.event(true);
    const events = await runTrackingRetentionBatch(db, { tenantId: a.tenant, enabled: true });
    assert.equal(events.status, "completed");
    if (events.status === "completed") {
      assert.equal(events.deletedReceipts, 1);
      assert.equal(events.deletedPositions, 0);
      assert.equal(events.retainedReceipts, 2);
      assert.equal(events.retainedPositions, 1);
    }
    assert.equal(await count("vehicle_telemetry_events", a.tenant), 2);

    // All timestamps share the database transaction clock: no sleep or timing tolerance.
    await db.$transaction(async tx => {
      const exact = randomUUID(), before = randomUUID();
      for (const [id, offset] of [[exact, 0], [before, 1]] as const) {
        await tx.$executeRaw`INSERT INTO field_operator_locations
          (id, tenant_id, operator_user_id, source, latitude, longitude, recorded_at, received_at, metadata)
          VALUES (${id}::uuid, ${a.tenant}::uuid, ${a.user}::uuid, 'mobile', 0, 0,
            CURRENT_TIMESTAMP - INTERVAL '2160 hours' - ${offset} * INTERVAL '1 microsecond',
            CURRENT_TIMESTAMP - INTERVAL '2160 hours' - ${offset} * INTERVAL '1 microsecond', '{}'::jsonb)`;
      }
      const inTransaction = { $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
      const result = await runTrackingRetentionBatch(inTransaction, { tenantId: a.tenant, enabled: true });
      assert.equal(result.status, "completed");
      if (result.status === "completed") assert.equal(result.deletedPositions, 1);
      const remaining = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM field_operator_locations WHERE tenant_id = ${a.tenant}::uuid
        AND id IN (${exact}::uuid, ${before}::uuid)`;
      assert.deepEqual(remaining, [{ id: exact }]);
    });
  } finally {
    for (const tenant of tenants) {
      // Only the synthetic organizations created by this test; no filesystem cleanup.
      for (const table of ["tracking_retention_runs", "vehicle_telemetry_events", "traccar_ingress_receipts", "field_operator_locations", "vehicle_tracking_bindings", "vehicles", "users"]) {
        await db.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenant);
      }
      await db.$executeRaw`DELETE FROM tenants WHERE id = ${tenant}::uuid`;
    }
    await db.$disconnect();
  }
});
