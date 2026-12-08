import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("T-41 requires DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  const [{ createPgAdapter }, { PrismaClient }, { ChargeController }] = await Promise.all([
    import("../src/database/pg-connection.js"), import("@prisma/client"), import("../src/modules/charging/charge.controller.js"),
  ]);
  const admin = new PrismaClient({ adapter: createPgAdapter(connectionString) });

  test("T-41/A-33: controller registra charging.comment.created sem texto, valor ou tenant externo", async () => {
    const slug = `m0303d-audit-${randomUUID().slice(0, 8)}`;
    const tenant = await admin.tenant.create({ data: { name: slug, slug } });
    try {
      const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Auditor", email: `${slug}@example.com` } });
      const profile = await admin.jurisdictionProfile.create({ data: {
        tenant_id: tenant.id, name: slug, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5,
        notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
      } });
      const process = await admin.impoundProcess.create({ data: {
        tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade", status: "IN_REMOVAL",
        vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      const sentinel = `comment-private-${randomUUID()}`;
      const moneySentinel = `91377.${randomUUID().slice(0, 2)}`;
      const request = {
        params: { processId: process.id },
        body: { body: sentinel, alert: true, amount: moneySentinel, tenant_id: randomUUID() },
        tenantContext: { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: ["charging:create"] },
        header: () => undefined,
        ip: "127.0.0.1",
      } as unknown as Request;
      const controller = new ChargeController(async () => { throw new Error("charge service not used"); });
      const result = await controller.createComment(request);
      assert.equal(result.status, 201);
      assert.equal(result.data.body, sentinel);
      const audits = await admin.auditLog.findMany({ where: { tenant_id: tenant.id, action: "charging.comment.created" } });
      assert.equal(audits.length, 1);
      const metadata = audits[0]!.metadata as Record<string, unknown>;
      assert.equal(metadata.hasChargeId, false);
      assert.equal(metadata.alert, true);
      assert.equal(JSON.stringify(audits).includes(sentinel), false);
      assert.equal(JSON.stringify(audits).includes(moneySentinel), false);
      assert.equal(JSON.stringify(audits).includes(String(request.body.tenant_id)), false);
    } finally {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const table of ["process_charge_comments", "audit_logs", "impound_processes", "jurisdiction_profiles", "users"]) {
          await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenant.id);
        }
        await tx.$executeRaw`DELETE FROM tenants WHERE id = ${tenant.id}::uuid`;
      });
      await admin.$disconnect();
    }
  });
}
