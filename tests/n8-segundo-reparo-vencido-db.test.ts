import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const url = process.env.DATABASE_URL;
if (!url) {
  test("varredura com segundo reparo exige banco migrado", { skip: "DATABASE_URL ausente" });
} else {
  test("varredura real grava saúde quando somente a segunda obrigação está vencida", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const { prisma } = await import("../src/database/prisma.js");
    const { sweepTenant } = await import("./helpers/sweep-tenant.js");
    const { runImpoundNotifyDueScan } = await import("../src/modules/impound/impound.notifications.sweep.service.js");
    const { readNotificationSweep, resetNotificationSweepStatus } = await import("../src/modules/impound/impound.notifications.runtime.js");
    const tenant = randomUUID(), profile = randomUUID(), processId = randomUUID();
    const first = randomUUID(), second = randomUUID(), release1 = randomUUID(), release2 = randomUUID();
    const now = new Date("2026-12-20T12:00:00Z");
    try {
      await prisma.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", tenant, `n8-${tenant}`);
      await prisma.$executeRawUnsafe("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope, owner_notif_days, notice_edict_day) VALUES ($1::uuid, $2::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 10, 30)", profile, tenant);
      await prisma.$executeRawUnsafe("INSERT INTO impound_processes (id, tenant_id, profile_id, vehicle_plate, origin_authority, vehicle_unidentified, status, entered_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'TST8N01', 'Autoridade', false, 'RELEASED_FOR_REPAIR', $4::timestamptz)", processId, tenant, profile, new Date("2026-12-19T00:00:00Z"));
      await prisma.$executeRawUnsafe("INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, repair_deadline) VALUES ($1::uuid, $3::uuid, $4::uuid, 'FOR_REPAIR', 'RETURNED', '2026-12-01'), ($2::uuid, $3::uuid, $4::uuid, 'FOR_REPAIR', 'AUTHORIZED', '2026-12-02')", release1, release2, tenant, processId);
      await prisma.$executeRawUnsafe("INSERT INTO impound_presentations (id, tenant_id, process_id, release_id, due_at) VALUES ($1::uuid, $3::uuid, $4::uuid, $5::uuid, '2026-12-01'), ($2::uuid, $3::uuid, $4::uuid, $6::uuid, '2026-12-02')", first, second, tenant, processId, release1, release2);
      await runImpoundNotifyDueScan(now);
      const marks = await prisma.$queryRawUnsafe<Array<{ id: string; presentation_id: string }>>("SELECT n.id::text, p.id::text AS presentation_id FROM process_notifications n JOIN impound_presentations p ON p.notification_id = n.id WHERE n.tenant_id = $1::uuid AND n.process_id = $2::uuid AND n.kind = 'REPAIR_PRESENTATION_OVERDUE'", tenant, processId);
      assert.equal(marks.length, 1);
      assert.equal(marks[0].presentation_id, first);
      await prisma.$executeRawUnsafe("UPDATE impound_presentations SET due_at = $3::timestamptz WHERE tenant_id = $1::uuid AND id = $2::uuid", tenant, first, new Date("2027-01-01T00:00:00Z"));
      resetNotificationSweepStatus();
      await runImpoundNotifyDueScan(now);
      assert.ok(readNotificationSweep(tenant), "a saúde foi registrada apesar do conflito esperado");
      resetNotificationSweepStatus();
      await runImpoundNotifyDueScan(now);
      assert.ok(readNotificationSweep(tenant), "a repetição também registra saúde");
      const count = await prisma.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM process_notifications WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'REPAIR_PRESENTATION_OVERDUE'", tenant, processId);
      assert.equal(count[0].n, 1);
    } finally {
      await prisma.$transaction(async tx => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL); await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"); await sweepTenant(tx as never, tenant, []); }, { timeout: 120_000 });
      await prisma.$disconnect();
    }
  });
}
