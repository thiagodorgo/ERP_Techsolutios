import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaPresentationRepository } from "../src/modules/impound/impound.presentation-prisma.repository.js";

test("M05-08a T-A02: contador de vencidas sem aviso considera a declaração histórica", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url);
  const client = createPrismaClient(url);
  const rollback = new Error("rollback fixture");
  try {
    await assert.rejects(client.$transaction(async tx => {
      const tenantId = randomUUID();
      const profile = randomUUID();
      const yard = randomUUID();
      const due = new Date("2026-12-01T15:00:00Z");
      await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenantId}::uuid, 'Teste', ${tenantId})`;
      await tx.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
        VALUES (${profile}::uuid, ${tenantId}::uuid, 'Teste', 'PUBLIC_AGREEMENT')`;
      await tx.$executeRaw`INSERT INTO yards (id, tenant_id, name, address)
        VALUES (${yard}::uuid, ${tenantId}::uuid, 'Teste', 'Teste')`;

      async function seed(index: number, options: { payload?: object; issued?: boolean; outside?: boolean; today?: boolean } = {}) {
        const processId = randomUUID();
        const release = randomUUID();
        const id = randomUUID();
        const dueAt = options.today ? new Date("2026-12-02T03:00:00Z") : new Date(due.getTime() + index * 1000);
        const { payload } = options;
        const notice = options.issued ? randomUUID() : null;
        const key = payload ? id : null;
        const hash = payload ? "b".repeat(64) : null;
        await tx.$executeRaw`INSERT INTO impound_processes
          (id, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
          VALUES (${processId}::uuid, ${tenantId}::uuid, ${profile}::uuid, ${options.outside ? null : yard}::uuid,
            'Teste', false, 'RELEASED_FOR_REPAIR', ${due}, 'TST0A01')`;
        await tx.$executeRaw`INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, repair_deadline)
          VALUES (${release}::uuid, ${tenantId}::uuid, ${processId}::uuid, 'FOR_REPAIR', 'AUTHORIZED', ${dueAt})`;
        if (notice) {
          await tx.$executeRaw`INSERT INTO process_notifications
            (id, tenant_id, process_id, kind, status, due_at, issued_at, channel, recipient_ref, issue_note)
            VALUES (${notice}::uuid, ${tenantId}::uuid, ${processId}::uuid, 'REPAIR_PRESENTATION_OVERDUE',
              'ISSUED', ${dueAt}, ${dueAt}, 'POSTAL', 'Teste', 'Teste')`;
        }
        if (payload) {
          await tx.$executeRaw`INSERT INTO historical_records (tenant_id, source_system, source_table, source_key,
            record_class, period_state, payload, payload_schema_version, integrity_sha256, content_ref)
            VALUES (${tenantId}::uuid, 'legacy-erp', 'veiculos_apresentar', ${key}, 'historical',
              'closed', ${JSON.stringify(payload)}::jsonb, 'veiculos_apresentar@1', ${hash}, ${id})`;
        }
        await tx.$executeRaw`INSERT INTO impound_presentations
          (id, tenant_id, process_id, release_id, due_at, notification_id, origin, legacy_source_key, legacy_payload_hash)
          VALUES (${id}::uuid, ${tenantId}::uuid, ${processId}::uuid, ${release}::uuid, ${dueAt}, ${notice}::uuid,
            ${payload ? "LEGACY_IMPORT" : "MANUAL"}, ${key}, ${hash})`;
        return id;
      }

      const legacy = await seed(0, { payload: { ve_status: " Notificado " } });
      const flag = await seed(1, { payload: { ve_notificado: "\tS " } });
      const issued = await seed(2, { issued: true });
      const pending = await seed(3);
      await seed(4, { outside: true });
      await seed(5, { today: true });
      const repo = new PrismaPresentationRepository(tx);
      const query = {
        tenantId, limit: 10, offset: 0, now: new Date("2026-12-02T15:00:00Z"),
        scope: {
          organizationWide: false, yardIds: new Set([yard]), authorityIds: new Set<string>(),
          branchIds: new Set<string>(), teamIds: new Set<string>(),
        },
      };
      const page = await repo.list({ ...query, limit: 1 });
      const missing = await repo.list({ ...query, overdue: true, notified: false });
      assert.equal(page.summary.overdueWithoutNotice, 1);
      assert.equal(missing.total, page.summary.overdueWithoutNotice);
      assert.deepEqual(missing.items.map(item => item.presentation.id), [pending]);
      const notified = await repo.list({ ...query, notified: true });
      assert.deepEqual(notified.items.map(item => item.presentation.id), [legacy, flag, issued]);
      assert.deepEqual(notified.items.map(item => item.notification?.status), [undefined, undefined, "ISSUED"]);
      assert.ok(notified.items.every(item => item.state === "NOTIFIED" && item.overdue));
      const byState = await repo.list({ ...query, state: "NOTIFIED", limit: 1, offset: 1 });
      assert.equal(byState.total, 3);
      assert.equal(byState.items[0].presentation.id, flag);
      throw rollback;
    }, { timeout: 15000 }), error => error === rollback);
  } finally {
    await client.$disconnect();
  }
});
