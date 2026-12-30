import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261204100000_add_portal_repair_photo_actions";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const PREVIOUS_ACTIONS = [
  "CHALLENGE_ISSUED", "LOOKUP", "DOSSIER_VIEWED", "RELEASE_REQUESTED", "LOGIN", "REMOVAL_REQUESTED",
  "RELEASE_DECIDED", "PHOTO_VIEWED", "CUSTODY_DOCUMENT_UPLOADED", "CUSTODY_DOCUMENT_LISTED", "CUSTODY_DOCUMENT_DOWNLOADED",
] as const;
const REPAIR_ACTIONS = ["REPAIR_PHOTO_LISTED", "REPAIR_PHOTO_UPLOADED", "REPAIR_PHOTO_DOWNLOADED"] as const;

// B-LEG-M02-08 (A-02 do PR #722, decisão do dono de 04/12) — drill da migração que alarga o CHECK de
// portal_access_logs.action com as 3 ações das fotos de reparo. O guard de transação exige este nome citado num drill.
test("B-LEG-M02-08 drill: migração é transacional e só alarga a allowlist de ações", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(executable.filter((line) => /^(BEGIN|COMMIT|START TRANSACTION|END|ROLLBACK)\b/i.test(line.trim())).length, 2);
  const body = executable.join("\n");
  for (const action of [...PREVIOUS_ACTIONS, ...REPAIR_ACTIONS]) assert.match(body, new RegExp(`'${action}'`));
  assert.doesNotMatch(body, /(?:DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|ALTER COLUMN)/i);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M02-08 drill DB requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  test("B-LEG-M02-08 drill DB: o serviço grava as 3 ações no Postgres, com process_id só no AUTHORIZED", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { AuthorityRepairPhotoService } = await import("../src/modules/authority/authority-repair-photo.service.js");
    const { PrismaPortalAccessLogRepository, AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, signAuthoritySession } =
      await import("../src/modules/portal-shared/index.js");
    const client = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let tenantId: string | undefined;
    try {
      const checks = await client.$queryRawUnsafe<Array<{ definition: string }>>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='portal_access_logs_action_chk'`,
      );
      assert.equal(checks.length, 1);
      for (const action of [...PREVIOUS_ACTIONS, ...REPAIR_ACTIONS]) assert.match(checks[0].definition, new RegExp(`'${action}'`));

      const tenant = await client.tenant.create({ data: { name: `Repair photo log ${suffix}`, slug: `repair-photo-log-${suffix}` } });
      tenantId = tenant.id;
      const seededTenant = tenant.id;
      const processId = await withTenantRls(client, seededTenant, async (tx) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
          VALUES (${seededTenant}::uuid, 'Perfil reparo', 'PUBLIC_AGREEMENT') RETURNING id
        `;
        const [catalog] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO service_catalog (tenant_id, name, service_type, custody_profile_id)
          VALUES (${seededTenant}::uuid, 'Remoção reparo', 'reboque', ${profile.id}::uuid) RETURNING id
        `;
        const [workOrder] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO work_orders (tenant_id, code, title, status, completed_at, service_catalog_id)
          VALUES (${seededTenant}::uuid, ${`WO-${suffix}`}, 'Remoção', 'completed', now(), ${catalog.id}::uuid) RETURNING id
        `;
        const [process] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes
            (tenant_id, profile_id, service_order_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
          VALUES
            (${seededTenant}::uuid, ${profile.id}::uuid, ${workOrder.id}::uuid, 'Autoridade de teste', false, 'ACTIVE_CUSTODY', now(), 'TST0A00')
          RETURNING id
        `;
        return process.id;
      });

      const credentialId = "00000000-0000-4000-8000-0000000000c1";
      const presentationId = "00000000-0000-4000-8000-0000000000c2";
      const releaseId = "00000000-0000-4000-8000-0000000000c3";
      const sessionSecret = "authority-repair-photo-actions-db-session";
      const photoId = "00000000-0000-4000-8000-0000000000c4";
      const service = new AuthorityRepairPhotoService({
        currentProcessAccess: async () => true,
        tenantId: seededTenant,
        credentials: { findById: async (candidateTenant, candidate) => candidateTenant === seededTenant && candidate === credentialId ? { status: "ACTIVE", canUploadPhotos: true } : undefined },
        approvals: { findLinkedRelease: async () => ({ releaseId, alreadyApproved: true }) },
        presentations: { findById: async () => ({ releaseId }) } as never,
        // A foto vem do serviço de pátio; aqui só a trilha I10 é medida, contra o CHECK real do Postgres.
        impound: {
          listRepairPhotos: async () => [{ id: photoId, position: "PHOTO_01", status: "stored", createdAt: new Date() }],
          addInspectionPhoto: async () => ({ id: photoId, position: "PHOTO_01", createdAt: new Date() }),
          getInspectionPhotoDownload: async () => ({ body: Buffer.from("x"), fileName: "f.jpg", mimeType: "image/jpeg" }),
        } as never,
        accessLog: new PrismaPortalAccessLogRepository(client),
        antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
        logSecret: "authority-repair-photo-actions-db-log",
        sessionSecret,
        minLatencyMs: 0,
      });
      const authorization = `Bearer ${await signAuthoritySession({ credentialId }, { secret: sessionSecret })}`;
      const base = { processId, presentationId, ip: "192.0.2.30" };
      const upload = { position: "PHOTO_01", file: { buffer: Buffer.from("x"), originalName: "f.jpg", mimeType: "image/jpeg", sizeBytes: 1 } };

      assert.equal((await service.list({ ...base })).kind, "session_invalid");
      assert.equal((await service.upload({ ...base, loadUpload: async () => upload })).kind, "session_invalid");
      assert.equal((await service.download({ ...base, opaqueRef: "0".repeat(64) })).kind, "session_invalid");
      const listed = await service.list({ ...base, authorization });
      assert.equal(listed.kind, "ok");
      assert.equal((await service.upload({ ...base, authorization, loadUpload: async () => upload })).kind, "created");
      const opaqueRef = listed.kind === "ok" ? listed.photos[0].opaqueRef : "";
      assert.equal((await service.download({ ...base, authorization, opaqueRef })).kind, "download");

      const rows = await withTenantRls(client, seededTenant, (tx) => tx.$queryRaw<Array<{ action: string; outcome: string; process_id: string | null }>>`
        SELECT action, outcome, process_id::text AS process_id FROM portal_access_logs
        WHERE tenant_id = ${seededTenant}::uuid ORDER BY occurred_at, created_at
      `);
      for (const action of REPAIR_ACTIONS) {
        const own = rows.filter((row) => row.action === action);
        assert.deepEqual(own.map((row) => [row.outcome, row.process_id]), [["SESSION_INVALID", null], ["AUTHORIZED", processId]], action);
      }
    } finally {
      if (tenantId) {
        const cleanup = tenantId;
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM portal_access_logs WHERE tenant_id = ${cleanup}::uuid`;
          await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ${cleanup}::uuid`;
          await tx.$executeRaw`DELETE FROM work_orders WHERE tenant_id = ${cleanup}::uuid`;
          await tx.$executeRaw`DELETE FROM service_catalog WHERE tenant_id = ${cleanup}::uuid`;
          await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ${cleanup}::uuid`;
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ${cleanup}::uuid`;
        });
        await client.tenant.deleteMany({ where: { id: cleanup } });
      }
      await client.$disconnect();
    }
  });
}
