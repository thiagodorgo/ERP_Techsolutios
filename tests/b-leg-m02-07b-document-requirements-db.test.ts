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
        const [process] = await tx.$queryRaw<Array<{ id: string; entered_at: Date }>>`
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
        attachments.requestPurge(a.tenantId, first.id),
        attachments.requestPurge(a.tenantId, second.id),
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

  test("B-LEG-M02-07B PostgreSQL: abertura real projeta o mapa e confirmação preserva a procuração", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { RlsPrismaAttachmentRepository } = await import("../src/modules/attachments/attachment-prisma.repository.js");
    const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
    const { ReleaseService } = await import("../src/modules/release/release.service.js");
    const client = createPrismaClient(connectionString);
    const attachments = new RlsPrismaAttachmentRepository(client);
    const releases = new RlsPrismaReleaseRepository(client);
    const impound = {
      async findProcessById(tenantId: string, processId: string): Promise<any> {
        return withTenantRls(client, tenantId, async (tx: any) => {
          const rows = await tx.$queryRaw<any[]>`
            SELECT id, tenant_id, status, yard_id, profile_id, entered_at, frozen_at
            FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid`;
          if (!rows[0]) return undefined;
          const r = rows[0];
          return { id: r.id, tenantId: r.tenant_id, status: r.status, yardId: r.yard_id, profileId: r.profile_id, enteredAt: r.entered_at, frozenAt: r.frozen_at };
        });
      },
    };
    const service = new ReleaseService(
      releases,
      impound as never,
      async () => undefined,
      async () => ({ errors: 0 }) as never,
      undefined,
      { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never,
    );
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];

    const seedProcess = async (label: string) => {
      const tenant = await client.tenant.create({
        data: { name: `Document opening ${label} ${suffix}`, slug: `document-opening-${label}-${suffix}` },
      });
      tenantIds.push(tenant.id);
      return withTenantRls(client, tenant.id, async (tx) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
          VALUES (${tenant.id}::uuid, ${`Opening profile ${label}`}, 'PUBLIC_AGREEMENT')
          RETURNING id
        `;
        const [process] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes
            (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
          VALUES
            (${tenant.id}::uuid, ${profile.id}::uuid, 'Synthetic authority', true, 'Synthetic fixture', 'ACTIVE_CUSTODY', now())
          RETURNING id, entered_at
        `;
        return { tenantId: tenant.id, processId: process.id, enteredAt: process.entered_at };
      });
    };

    const addDocument = (
      tenantId: string,
      processId: string,
      documentType: "trv" | "crlv" | "oficio" | "procuracao" | "mandado",
      status: "stored" | "pending_review" = "stored",
    ) =>
      attachments.createAttachment({
        tenantId,
        entityType: "custody_document",
        entityId: processId,
        fileUrl: `internal://${documentType}-${status}-${suffix}`,
        fileName: `${documentType}-${status}.pdf`,
        contentType: "application/pdf",
        storageProvider: "local",
        storageKey: `${tenantId}/custody_document/${processId}/${documentType}-${status}-${suffix}.pdf`,
        status,
        metadata: { documentType },
      });

    const requirements = [
      { code: "OWNER_ID", label: "Documento de identificação", required: true },
      { code: "OWNERSHIP_PROOF", label: "Prova de propriedade", required: true },
      { code: "AUTHORITY_RELEASE", label: "Autorização do órgão", required: true },
      { code: "JUDICIAL_RELEASE", label: "Autorização judicial", required: true },
      { code: "DEBTS_SETTLED", label: "Débitos quitados", required: true },
    ] as const;

    const start = (tenantId: string, processId: string, enteredAt: Date) =>
      releases.startReleaseAtomic({
        tenantId,
        processId,
        expectedFrom: "ACTIVE_CUSTODY",
        kind: "STANDARD",
        requirements,
        occurredAt: new Date("2026-01-06T00:00:00.000Z"),
        chargeBasis: { expectedDailyCount: 0, enteredAt, frozenAt: new Date("2026-01-06T00:00:00.000Z") },
      });

    try {
      const mapped = await seedProcess("mapped");
      const crlv = await addDocument(mapped.tenantId, mapped.processId, "crlv");
      const oficio = await addDocument(mapped.tenantId, mapped.processId, "oficio");
      const mandado = await addDocument(mapped.tenantId, mapped.processId, "mandado");
      const procuracao = await addDocument(mapped.tenantId, mapped.processId, "procuracao");
      await addDocument(mapped.tenantId, mapped.processId, "trv");
      await addDocument(mapped.tenantId, mapped.processId, "crlv", "pending_review");
      assert.ok(crlv && oficio && mandado && procuracao);

      const opened = await start(mapped.tenantId, mapped.processId, mapped.enteredAt);
      assert.deepEqual(
        opened.checks.map(({ code, satisfied, attachmentId }) => ({ code, satisfied, attachmentId })),
        [
          { code: "AUTHORITY_RELEASE", satisfied: true, attachmentId: oficio.id },
          { code: "DEBTS_SETTLED", satisfied: false, attachmentId: undefined },
          { code: "JUDICIAL_RELEASE", satisfied: true, attachmentId: mandado.id },
          { code: "OWNER_ID", satisfied: false, attachmentId: procuracao.id },
          { code: "OWNERSHIP_PROOF", satisfied: true, attachmentId: crlv.id },
        ],
      );
      assert.deepEqual(
        opened.checks.map(({ attachmentAutomatic }) => attachmentAutomatic),
        [true, undefined, true, true, true],
      );

      await service.setRequirement({ tenantId: mapped.tenantId }, mapped.processId, {
        code: "OWNER_ID",
        satisfied: true,
      });
      await service.setRequirement({ tenantId: mapped.tenantId }, mapped.processId, {
        code: "OWNER_ID",
        satisfied: false,
      });
      const afterOmittedPatches = await releases.getActiveReleaseView(mapped.tenantId, mapped.processId);
      const ownerId = afterOmittedPatches?.checks.find(({ code }) => code === "OWNER_ID");
      assert.equal(ownerId?.satisfied, false);
      assert.equal(ownerId?.attachmentId, procuracao.id);
      assert.equal(ownerId?.attachmentAutomatic, true);

      const explicitReplacement = await addDocument(mapped.tenantId, mapped.processId, "procuracao");
      assert.ok(explicitReplacement);
      const explicitlyUpdated = await releases.setRequirementCheck({
        tenantId: mapped.tenantId,
        releaseId: opened.release.id,
        code: "OWNER_ID",
        satisfied: true,
        attachmentId: explicitReplacement.id,
        occurredAt: new Date("2026-01-07T00:00:00.000Z"),
      });
      assert.equal(explicitlyUpdated.attachmentId, explicitReplacement.id);
      assert.equal(explicitlyUpdated.attachmentAutomatic, false);

      const pendingOnly = await seedProcess("pending-only");
      await addDocument(pendingOnly.tenantId, pendingOnly.processId, "crlv", "pending_review");
      const pendingOpened = await start(pendingOnly.tenantId, pendingOnly.processId, pendingOnly.enteredAt);
      const pendingOwnership = pendingOpened.checks.find(({ code }) => code === "OWNERSHIP_PROOF");
      assert.equal(pendingOwnership?.satisfied, false);
      assert.equal(pendingOwnership?.attachmentId, undefined);

      const afterOpening = await seedProcess("after-opening");
      const afterOpeningView = await start(afterOpening.tenantId, afterOpening.processId, afterOpening.enteredAt);
      assert.equal(afterOpeningView.checks.find(({ code }) => code === "OWNER_ID")?.satisfied, false);
      const laterProcuracao = await addDocument(afterOpening.tenantId, afterOpening.processId, "procuracao");
      assert.ok(laterProcuracao);
      const afterEvidence = await releases.getActiveReleaseView(afterOpening.tenantId, afterOpening.processId);
      const laterOwnerId = afterEvidence?.checks.find(({ code }) => code === "OWNER_ID");
      assert.equal(laterOwnerId?.satisfied, false);
      assert.equal(laterOwnerId?.attachmentId, laterProcuracao.id);
    } finally {
      for (const tenantId of tenantIds) {
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM attachments WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM release_requirement_checks WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM impound_releases WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM custody_events WHERE tenant_id = ${tenantId}::uuid`;
          await tx.$executeRaw`DELETE FROM impound_outbox_events WHERE tenant_id = ${tenantId}::uuid`;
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
