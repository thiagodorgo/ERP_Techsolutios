import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M02-07B PostgreSQL requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  test("B-LEG-M02-07B PostgreSQL: concorrência e exclusão do último documento convergem por organização", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { RlsPrismaAttachmentRepository } = await import("../src/modules/attachments/attachment-prisma.repository.js");
    const client = createPrismaClient(connectionString);
    const attachments = new RlsPrismaAttachmentRepository(client);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];

    const seed = async (label: string) => {
      const tenant = await client.tenant.create({
        data: { name: `Document requirements ${label} ${suffix}`, slug: `document-requirements-${label}-${suffix}` },
      });
      tenantIds.push(tenant.id);
      return withTenantRls(client, tenant.id, async (tx) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
          VALUES (${tenant.id}::uuid, ${`Profile ${label}`}, 'PUBLIC_AGREEMENT')
          RETURNING id
        `;
        const [process] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes
            (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
          VALUES
            (${tenant.id}::uuid, ${profile.id}::uuid, 'Test authority', true, 'Synthetic fixture', 'ACTIVE_CUSTODY', now())
          RETURNING id
        `;
        const [release] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_releases (tenant_id, process_id, status)
          VALUES (${tenant.id}::uuid, ${process.id}::uuid, 'IN_PROGRESS')
          RETURNING id
        `;
        await tx.$executeRaw`
          INSERT INTO release_requirement_checks (tenant_id, release_id, code, label, required, satisfied)
          VALUES (${tenant.id}::uuid, ${release.id}::uuid, 'OWNERSHIP_PROOF', 'Ownership proof', true, false)
        `;
        return { tenantId: tenant.id, processId: process.id, releaseId: release.id };
      });
    };

    const readCheck = (tenantId: string, releaseId: string) =>
      withTenantRls(client, tenantId, async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ satisfied: boolean; attachment_id: string | null }>>`
          SELECT satisfied, attachment_id
          FROM release_requirement_checks
          WHERE tenant_id = ${tenantId}::uuid
            AND release_id = ${releaseId}::uuid
            AND code = 'OWNERSHIP_PROOF'
        `;
        return row;
      });

    const addCrlv = (tenantId: string, processId: string, ordinal: number) =>
      attachments.createAttachment({
        tenantId,
        entityType: "custody_document",
        entityId: processId,
        fileUrl: `internal://document-${ordinal}`,
        fileName: `document-${ordinal}.pdf`,
        contentType: "application/pdf",
        storageProvider: "local",
        storageKey: `${tenantId}/custody_document/${processId}/document-${ordinal}.pdf`,
        status: "stored",
        metadata: { documentType: "crlv" },
      });

    try {
      const [a, b] = await Promise.all([seed("a"), seed("b")]);
      await addCrlv(b.tenantId, b.processId, 1);
      assert.equal((await readCheck(a.tenantId, a.releaseId)).satisfied, false, "documento de outra organização não interfere");

      const [first, second] = await Promise.all([
        addCrlv(a.tenantId, a.processId, 1),
        addCrlv(a.tenantId, a.processId, 2),
      ]);
      assert.ok(first && second);
      assert.equal((await readCheck(a.tenantId, a.releaseId)).satisfied, true);

      await Promise.all([
        attachments.deleteAttachment(a.tenantId, first.id),
        attachments.deleteAttachment(a.tenantId, second.id),
      ]);
      const afterLastDeletion = await readCheck(a.tenantId, a.releaseId);
      assert.equal(afterLastDeletion.satisfied, false);
      assert.equal(afterLastDeletion.attachment_id, null);
    } finally {
      for (const tenantId of tenantIds) {
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM attachments WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM release_requirement_checks WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM impound_releases WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ${tenantId}::uuid`;
        });
        await client.tenant.deleteMany({ where: { id: tenantId } });
      }
      await client.$disconnect();
    }
  });
}
