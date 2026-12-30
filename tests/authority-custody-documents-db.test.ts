import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("authority custody documents requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  test("B-LEG-M02-07A PostgreSQL: sessão ativa + proveniência; outra credencial e outras duas organizações não leem", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
    const { PrismaAuthorityCustodyDocumentScopeRepository } = await import("../src/modules/authority/authority-custody-document.repository.js");
    const { createAuthorityCurrentProcessAccess } = await import("../src/modules/authority/authority-portal-read-context.js");
    const { PrismaAuthorityPortalQueueRepository } = await import("../src/modules/authority/authority-portal-queue.repository.js");
    const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
    const { AuthorityCustodyDocumentService } = await import("../src/modules/authority/authority-custody-document.service.js");
    const { RlsPrismaAttachmentRepository } = await import("../src/modules/attachments/attachment-prisma.repository.js");
    const { PrismaPortalAccessLogRepository, AntiAbuse, signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
    const client = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenants: string[] = [];

    const seedTenant = async (label: string) => {
      const tenant = await client.tenant.create({ data: { name: `Authority docs ${label} ${suffix}`, slug: `authority-docs-${label}-${suffix}` } });
      tenants.push(tenant.id);
      return withTenantRls(client, tenant.id, async (tx) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
          VALUES (${tenant.id}::uuid, ${`Perfil ${label}`}, 'PUBLIC_AGREEMENT') RETURNING id
        `;
        const [catalog] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO service_catalog (tenant_id, name, service_type, custody_profile_id)
          VALUES (${tenant.id}::uuid, ${`Remoção ${label}`}, 'reboque', ${profile.id}::uuid) RETURNING id
        `;
        const unit = await tx.authorityUnit.create({
          data: { tenant_id: tenant.id, kind: "ORGAO", name: "Unidade de origem" },
        });
        const otherUnit = await tx.authorityUnit.create({
          data: { tenant_id: tenant.id, kind: "ORGAO", name: "Outra unidade" },
        });
        return { tenantId: tenant.id, profileId: profile.id, catalogId: catalog.id, unitId: unit.id, otherUnitId: otherUnit.id };
      });
    };

    const insertCredential = async (tenantId: string, username: string, unitId: string) =>
      withTenantRls(client, tenantId, async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
          VALUES (${tenantId}::uuid, 'Autoridade de teste', ${username}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitId}::uuid) RETURNING id
        `;
        return row.id;
      });

    try {
      const [a, b, c] = await Promise.all([seedTenant("a"), seedTenant("b"), seedTenant("c")]);
      const [credentialA, otherCredentialA, credentialB] = await Promise.all([
        insertCredential(a.tenantId, `a-${suffix}`, a.unitId),
        insertCredential(a.tenantId, `a-other-${suffix}`, a.unitId),
        insertCredential(b.tenantId, `b-${suffix}`, b.unitId),
      ]);
      const workOrderId = await withTenantRls(client, a.tenantId, async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO work_orders (tenant_id, code, title, status, completed_at, service_catalog_id, authority_unit_id)
          VALUES (${a.tenantId}::uuid, ${`WO-${suffix}`}, 'Remoção', 'completed', now(), ${a.catalogId}::uuid, ${a.unitId}::uuid) RETURNING id
        `;
        return row.id;
      });
      await withTenantRls(client, a.tenantId, (tx) => tx.$executeRaw`
        INSERT INTO authority_removal_requests (tenant_id, credential_id, work_order_id, plate, status)
        VALUES (${a.tenantId}::uuid, ${credentialA}::uuid, ${workOrderId}::uuid, 'TST0A00', 'DISPATCHED')
      `);
      const processId = await withTenantRls(client, a.tenantId, async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes
            (tenant_id, profile_id, service_order_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
          VALUES
            (${a.tenantId}::uuid, ${a.profileId}::uuid, ${workOrderId}::uuid, 'Autoridade de teste', false, 'ACTIVE_CUSTODY', now(), 'TST0A00')
          RETURNING id
        `;
        return row.id;
      });

      const attachments = new RlsPrismaAttachmentRepository(client);
      await attachments.createAttachment({
        tenantId: a.tenantId,
        entityType: "custody_document",
        entityId: processId,
        fileUrl: "internal://authority-document",
        fileName: "documento.pdf",
        contentType: "application/pdf",
        storageProvider: "local",
        storageKey: `${a.tenantId}/custody_document/${processId}/documento.pdf`,
        status: "stored",
        metadata: { documentType: "trv", source: "authority_portal" },
      });

      const sessionSecret = "authority-custody-documents-db-session";
      const makeService = (tenantId: string) => new AuthorityCustodyDocumentService({
        currentProcessAccess: createAuthorityCurrentProcessAccess(
          tenantId, new PrismaAuthorityUnitRepository(client), new PrismaAuthorityPortalQueueRepository(client),
        ),
        tenantId,
        credentials: new PrismaAuthorityCredentialRepository(client),
        scope: new PrismaAuthorityCustodyDocumentScopeRepository(client),
        attachments,
        accessLog: new PrismaPortalAccessLogRepository(client),
        antiAbuse: new AntiAbuse({
          ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
          plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
          readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
          baseDifficulty: 2,
          maxDifficulty: 4,
          failuresPerStep: 1,
          failureWindowMs: 60_000,
        }),
        logSecret: "authority-custody-documents-db-log",
        sessionSecret,
        minLatencyMs: 0,
      });
      const session = async (credentialId: string) =>
        `Bearer ${await signAuthoritySession({ credentialId }, { secret: sessionSecret })}`;

      const ownService = makeService(a.tenantId);
      const ownRequest = { authorization: await session(credentialA), ip: "192.0.2.20", processId };
      const own = await ownService.list(ownRequest);
      assert.equal(own.kind, "ok");
      assert.equal(own.kind === "ok" ? own.value.length : 0, 1);
      const moveToUnit = (unitId: string) => withTenantRls(client, a.tenantId, (tx) =>
        tx.authorityCredential.update({ where: { id: credentialA }, data: { authority_unit_id: unitId } }));
      await moveToUnit(a.otherUnitId);
      assert.deepEqual(await ownService.list(ownRequest), { kind: "not_found" });
      await moveToUnit(a.unitId);
      assert.deepEqual(await ownService.list(ownRequest), own);
      const otherUop = await makeService(a.tenantId).list({ authorization: await session(otherCredentialA), ip: "192.0.2.21", processId });
      assert.equal(otherUop.kind, "not_found");
      const otherTenant = await makeService(b.tenantId).list({ authorization: await session(credentialB), ip: "192.0.2.22", processId });
      assert.equal(otherTenant.kind, "not_found");
      const thirdTenant = await makeService(c.tenantId).list({ authorization: await session(credentialB), ip: "192.0.2.23", processId });
      assert.equal(thirdTenant.kind, "session_invalid");
    } finally {
      for (const tenantId of tenants) {
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM attachments WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM portal_access_logs WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM authority_removal_requests WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM work_orders WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM service_catalog WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM authority_credentials WHERE tenant_id = ${tenantId}::uuid`;
          await tx.authorityUnit.deleteMany({ where: { tenant_id: tenantId } });
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ${tenantId}::uuid`;
        });
        await client.tenant.deleteMany({ where: { id: tenantId } });
      }
      await client.$disconnect();
    }
  });
}
