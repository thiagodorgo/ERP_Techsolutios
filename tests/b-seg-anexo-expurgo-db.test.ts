import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { JurisdictionProfile } from "@prisma/client";
import test from "node:test";
import express from "express";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { PNG_BYTES } from "./helpers/upload-fixtures.js";

test("B-SEG-ANEXO-GENERICO: marca, reconciliação e custo no PostgreSQL", async (t) => {
  const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é necessário");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let testTenant: { id: string; roleId: string } | undefined;
  let otherTenant: { id: string; roleId?: string } | undefined;
  let installedTrigger = false;
  const attachments = new Map<string, Buffer>();

  try {
    role = await createEphemeralRole(admin, url);
    const runtime = role.client;
    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [
      { AttachmentService },
      { PrismaAttachmentRepository, RlsPrismaAttachmentRepository },
      { RlsPrismaReleaseRepository },
      { syncCustodyDocumentReleaseRequirements },
      { createDefaultAttachmentEntityResolver },
      { createAttachmentsRouter },
      { attachAuthenticatedActor, signAccessToken },
      { installFinalErrorHandler },
      { LocalChecklistStorageProvider },
      { sweepPendingAttachmentPurges },
      { withTenantRls },
      { measureTenantUsageInTx },
      { PrismaCloudCostAllocationRepository },
    ] = await Promise.all([
      import("../src/modules/attachments/attachment.service.js"),
      import("../src/modules/attachments/attachment-prisma.repository.js"),
      import("../src/modules/release/release-prisma.repository.js"),
      import("../src/modules/release/release-document-requirements.prisma.js"),
      import("../src/modules/attachments/attachment-entity-resolver.js"),
      import("../src/modules/attachments/attachment.routes.js"),
      import("../src/modules/auth/index.js"),
      import("../src/infra/http/final-error-handler.js"),
      import("../src/modules/checklists/storage/local-checklist-storage.provider.js"),
      import("../src/modules/attachments/attachment-purge.jobs.js"),
      import("../src/database/rls.js"),
      import("../src/modules/subscription-billing/metering/metering-prisma.repository.js"),
      import("../src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.js"),
    ]);

    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Expurgo", slug: `anexo-${suffix}`, modules: ["patios"] } });
    const staff = await admin.role.create({ data: { tenant_id: tenant.id, key: "tenant_admin", name: "Admin", scope: "tenant" } });
    testTenant = { id: tenant.id, roleId: staff.id };
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Ator", email: `${suffix}@example.invalid` } });
    await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: staff.id } });
    const permission = await ensurePermission(admin, "maintenance_orders:update");
    const readPermission = await ensurePermission(admin, "maintenance_orders:read");
    const createPermission = await ensurePermission(admin, "maintenance_orders:create");
    for (const grant of [permission, readPermission, createPermission]) {
      await admin.$executeRaw`
        INSERT INTO user_permission_grants
          (tenant_id,user_id,permission_id,effect,starts_at,expires_at,reason,created_by,updated_by)
        VALUES (${tenant.id}::uuid,${user.id}::uuid,${grant.id}::uuid,'allow',
                now() - interval '1 hour',now() + interval '1 day','Teste',${user.id}::uuid,${user.id}::uuid)`;
    }

    const repository = new RlsPrismaAttachmentRepository(runtime);
    const entityTypes = createDefaultAttachmentEntityResolver().entityTypes();
    // O teste controla a posse para percorrer toda a enumeração. Rota, sessão, marca e commit são reais.
    const descriptor = {
      permRead: "maintenance_orders:read",
      permCreate: "maintenance_orders:create",
      permUpdate: "maintenance_orders:update",
      get: async (_actor: unknown, id: string) => ({ id }),
    } as const;
    const service = new AttachmentService(repository, {
      entityTypes: () => entityTypes,
      descriptorFor: (type) => entityTypes.includes(type) ? descriptor : undefined,
    });
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["tenant_admin"] });
    const app = express();
    app.use("/api/v1", attachAuthenticatedActor(), createAttachmentsRouter(async () => service));
    installFinalErrorHandler(app, { error() {} });
    server = app.listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);
    function call(method: string, path: string, accessToken = token) {
      return fetch(`${base}/api/v1/attachments${path}`, {
        method, headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15_000),
      });
    }

    t.mock.method(LocalChecklistStorageProvider.prototype, "getObject", async ({ storageKey }: { storageKey: string }) => {
      const bytes = attachments.get(storageKey);
      assert.ok(bytes, "arquivo ausente no armazenamento do teste");
      return { body: bytes, sizeBytes: bytes.length };
    });
    let storageUnavailable = false;
    const removal = t.mock.method(LocalChecklistStorageProvider.prototype, "deleteObject", async ({ storageKey }: { storageKey: string }) => {
      if (storageUnavailable) throw new Error("Armazenamento de teste indisponível.");
      attachments.delete(storageKey);
    });
    const seedAttachment = async (
      entityType: string,
      entityId: string = randomUUID(),
      metadata: Record<string, string> = {},
    ) => {
      const storageKey = `${tenant.id}/${entityType}/${entityId}/${randomUUID()}.png`;
      attachments.set(storageKey, PNG_BYTES);
      return admin.attachment.create({
        data: {
          tenant_id: tenant.id, entity_type: entityType, entity_id: entityId, metadata,
          file_url: "internal://fixture", file_name: "arquivo.png", content_type: "image/png",
          status: "stored", size_bytes: PNG_BYTES.length, storage_key: storageKey, storage_provider: "local",
          client_action_id: randomUUID(), uploaded_by: user.id,
        },
      });
    };
    const row = (id: string) => admin.attachment.findUniqueOrThrow({ where: { id } });

    const seedCustodyProcess = (profile: JurisdictionProfile, yardId: string, enteredAt: Date) =>
      admin.impoundProcess.create({
        data: {
          tenant_id: tenant.id, profile_id: profile.id, yard_id: yardId, origin_authority: "Autoridade",
          vehicle_unidentified: true, unidentified_reason: "Teste", status: "ACTIVE_CUSTODY", entered_at: enteredAt,
          regime_scope: profile.scope,
          regime_owner_notif_days: profile.owner_notif_days,
          regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day,
          regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model,
          regime_daily_cap: profile.daily_cap,
          regime_release_requirements: [],
        },
      });

    async function seedCustodyRelease() {
      const branch = await admin.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: randomUUID() } });
      const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: "Pátio", address: "Rua" } });
      // (tenant_id, name) é único; o sufixo evita a colisão entre as chamadas repetidas deste seed.
      const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Convênio ${randomUUID()}`, scope: "PUBLIC_AGREEMENT" } });
      const process = await seedCustodyProcess(profile, yard.id, new Date());
      const release = await admin.impoundRelease.create({ data: { tenant_id: tenant.id, process_id: process.id } });
      return { process, release };
    }

    async function assertCustodyFileIntact(file: Awaited<ReturnType<typeof seedAttachment>>) {
      assert.deepEqual(await row(file.id), file);
      assert.deepEqual(attachments.get(file.storage_key!), PNG_BYTES);
      const download = await call("GET", `/${file.id}/download`);
      assert.equal(download.status, 200);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), PNG_BYTES);
    }

    await t.test("T-ANX-DB-02 falha do armazenamento depois do DELETE deixa pendência com 204 e o varredor apaga e finaliza", async () => {
      const file = await seedAttachment("maintenance_order");
      const key = file.storage_key!;
      storageUnavailable = true;
      try {
        assert.equal((await call("DELETE", `/${file.id}`)).status, 204);
        assert.equal(removal.mock.callCount(), 0);
        assert.ok((await row(file.id)).purge_requested_at);
        assert.equal((await row(file.id)).deleted_at, null);
        assert.equal((await call("GET", `/${file.id}/download`)).status, 404);
        assert.equal((await call("DELETE", `/${file.id}`)).status, 404);
        const list = await call("GET", `?entityType=maintenance_order&entityId=${file.entity_id}`);
        assert.equal(list.status, 200);
        assert.deepEqual((await list.json()).items, []);
        assert.equal(await repository.findActiveByClientActionId(tenant.id, file.entity_type, file.entity_id, file.client_action_id!), undefined);
        await sweepPendingAttachmentPurges(tenant.id, repository);
        assert.equal(removal.mock.callCount(), 1);
        assert.ok((await row(file.id)).purge_requested_at);
        assert.ok(attachments.has(key));
      } finally {
        storageUnavailable = false;
      }
      await sweepPendingAttachmentPurges(tenant.id, repository);
      const finalized = await row(file.id);
      assert.equal(finalized.purge_requested_at, null);
      assert.ok(finalized.deleted_at);
      assert.equal(attachments.has(key), false);
    });

    await t.test("T-ANX-DB-03 commit da marca falho não apaga arquivo de nenhum tipo do descriptor", async () => {
      await admin.$executeRaw`
        CREATE FUNCTION eanexob_test_refuse_purge_commit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'falha de commit da fixture';
        END;
        $$`;
      installedTrigger = true;
      await admin.$executeRaw`
        CREATE CONSTRAINT TRIGGER eanexob_test_refuse_purge_commit
          AFTER UPDATE ON attachments DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW WHEN (NEW.purge_requested_at IS NOT NULL AND NEW.metadata ->> 'expurgo_fixture' = 'falha_commit')
          EXECUTE FUNCTION eanexob_test_refuse_purge_commit()`;
      const before = removal.mock.callCount();
      assert.ok(entityTypes.length > 0);
      for (const entityType of entityTypes) {
        const file = await seedAttachment(entityType, randomUUID(), { expurgo_fixture: "falha_commit" });
        const fiscal = entityType === "fiscal_manual_document";
        assert.equal((await call("DELETE", `/${file.id}`)).status, fiscal ? 409 : 400, entityType);
        const preserved = await row(file.id);
        assert.equal(preserved.purge_requested_at, null, entityType);
        assert.equal(preserved.deleted_at, null, entityType);
        assert.ok(await repository.findById(tenant.id, file.id), entityType);
        const response = await call("GET", `/${file.id}/download`);
        assert.equal(response.status, 200, entityType);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG_BYTES, entityType);
        assert.equal(removal.mock.callCount(), before, entityType);
        if (!fiscal) {
          await admin.attachment.update({ where: { id: file.id }, data: { metadata: {} } });
          assert.equal((await call("DELETE", `/${file.id}`)).status, 204, entityType);
          assert.ok((await row(file.id)).purge_requested_at, entityType);
          assert.equal((await row(file.id)).deleted_at, null, entityType);
          assert.equal(await repository.findById(tenant.id, file.id), undefined, entityType);
          assert.ok(attachments.has(file.storage_key!), entityType);
          assert.equal(removal.mock.callCount(), before, entityType);
        }
      }
      await sweepPendingAttachmentPurges(tenant.id, repository);
    });

    await t.test("T-ANX-DB-04 custódia: documento marcado deixa de cumprir a exigência na mesma transação", async () => {
      const { process, release } = await seedCustodyRelease();
      const file = await seedAttachment("custody_document", process.id, {
        documentType: "crlv", expurgo_fixture: "falha_commit",
      });
      await admin.$executeRaw`
        UPDATE attachments SET uploaded_at = '2026-12-30 08:00:00.123456+00'::timestamptz
        WHERE tenant_id = ${tenant.id}::uuid AND id = ${file.id}::uuid
      `;
      const requirement = await admin.releaseRequirementCheck.create({
        data: { tenant_id: tenant.id, release_id: release.id, code: "OWNERSHIP_PROOF", label: "Propriedade" },
      });
      await withTenantRls(runtime, tenant.id, (tx) => syncCustodyDocumentReleaseRequirements(tx, {
        tenantId: tenant.id, processId: process.id, documentTypes: ["crlv"],
      }));
      const check = await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: requirement.id } });
      assert.equal(check.satisfied, true);
      assert.equal(check.checked_by, user.id);
      assert.equal(check.attachment_id, file.id);
      assert.equal(check.checked_at?.toISOString(), "2026-12-30T08:00:00.123Z");
      const [precision] = await admin.$queryRaw<Array<{ microseconds: number }>>`
        SELECT (EXTRACT(MICROSECONDS FROM uploaded_at)::integer % 1000) AS microseconds
        FROM attachments WHERE tenant_id = ${tenant.id}::uuid AND id = ${file.id}::uuid
      `;
      assert.equal(precision?.microseconds, 456);
      assert.equal((await call("DELETE", `/${file.id}`)).status, 400);
      assert.equal((await row(file.id)).purge_requested_at, null);
      assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } }), check);
      const releases = new RlsPrismaReleaseRepository(runtime);
      const approval = { tenantId: tenant.id, processId: process.id, userId: user.id, documentType: "crlv" } as const;
      assert.deepEqual((await releases.readApproval(approval)).documents.map((document) => document.id), [file.id]);
      const usable = await repository.listStoredCustodyDocuments(tenant.id, process.id, ["crlv"]);
      assert.deepEqual(usable.map((document) => document.id), [file.id]);
      await admin.attachment.update({ where: { id: file.id }, data: { metadata: { documentType: "crlv" } } });
      assert.equal((await call("DELETE", `/${file.id}`)).status, 204);
      assert.equal(check.attachment_automatic, true);
      const marked = await row(file.id);
      assert.ok(marked.purge_requested_at);
      assert.equal(marked.deleted_at, null);
      const after = await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } });
      assert.equal(after.satisfied, false);
      assert.equal(after.attachment_id, null);
      assert.equal(after.attachment_automatic, null);
      assert.equal(after.checked_by, null);
      assert.equal(after.checked_at, null);
      assert.deepEqual(await repository.listStoredCustodyDocuments(tenant.id, process.id, ["crlv"]), []);
      assert.deepEqual((await releases.readApproval(approval)).documents, []);
      assert.ok(attachments.has(file.storage_key!));
      await sweepPendingAttachmentPurges(tenant.id, repository);
    });

    await t.test("T-ANX-DB-04-LEGADO CRLV com nota, autor e horário iguais aos da projeção retorna 409", async () => {
      const { process, release } = await seedCustodyRelease();
      const seeded = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
      const file = await admin.attachment.update({
        where: { id: seeded.id }, data: { uploaded_at: new Date("2026-12-30T08:00:00.123Z") },
      });
      const check = await admin.releaseRequirementCheck.create({
        data: {
          tenant_id: tenant.id, release_id: release.id, code: "OWNERSHIP_PROOF", label: "Propriedade",
          attachment_id: file.id, note: null, satisfied: true, checked_at: file.uploaded_at, checked_by: user.id,
        },
      });
      assert.equal((await call("DELETE", `/${file.id}`)).status, 409);
      const replacement = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
      await admin.attachment.update({
        where: { id: replacement.id }, data: { created_at: new Date(file.created_at.getTime() + 1000) },
      });
      await withTenantRls(runtime, tenant.id, (tx) => syncCustodyDocumentReleaseRequirements(tx, {
        tenantId: tenant.id, processId: process.id, documentTypes: ["crlv"],
      }));
      assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } }), check);
      assert.equal(check.attachment_automatic, null);
      await assertCustodyFileIntact(file);
    });

    await t.test("T-ANX-DB-04-MANUAL cada tipo de documento vinculado explicitamente retorna 409", async (matrix) => {
      const { process, release } = await seedCustodyRelease();
      const releases = new RlsPrismaReleaseRepository(runtime);
      const cases = [
        { documentType: "crlv", code: "OWNERSHIP_PROOF", satisfied: true },
        { documentType: "oficio", code: "AUTHORITY_RELEASE", satisfied: true },
        { documentType: "mandado", code: "JUDICIAL_RELEASE", satisfied: true },
        { documentType: "procuracao", code: "OWNER_ID", satisfied: false },
        { documentType: "trv", code: "OWNER_ID", satisfied: false },
      ] as const;
      for (const { documentType, code, satisfied } of cases) {
        await matrix.test(documentType, async () => {
          const fixture = { tenant_id: tenant.id, release_id: release.id, code };
          const check = await admin.releaseRequirementCheck.upsert({
            where: { tenant_id_release_id_code: fixture },
            create: { ...fixture, label: code },
            update: {},
          });
          const file = await seedAttachment("custody_document", process.id, { documentType });
          await releases.setRequirementCheck({
            tenantId: tenant.id, releaseId: release.id, code, satisfied,
            attachmentId: file.id, actorId: user.id, occurredAt: file.uploaded_at,
          });
          const linked = await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } });
          assert.equal((await call("DELETE", `/${file.id}`)).status, 409);
          assert.equal(linked.attachment_automatic, false);
          const newer = await seedAttachment("custody_document", process.id, { documentType });
          await admin.attachment.update({
            where: { id: newer.id }, data: { created_at: new Date(file.created_at.getTime() + 1000) },
          });
          await withTenantRls(runtime, tenant.id, (tx) => syncCustodyDocumentReleaseRequirements(tx, {
            tenantId: tenant.id, processId: process.id, documentTypes: [documentType],
          }));
          assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } }), linked);
          await assertCustodyFileIntact(file);
        });
      }
    });

    await t.test("T-ANX-DB-04-OUTRA-ORG DELETE fora da organização retorna 404 sem alterar o CRLV", async () => {
      const other = await admin.tenant.create({ data: { name: "Outra organização", slug: `anexo-outro-${suffix}`, modules: ["patios"] } });
      otherTenant = { id: other.id };
      const staff = await admin.role.create({ data: { tenant_id: other.id, key: "tenant_admin", name: "Admin", scope: "tenant" } });
      otherTenant.roleId = staff.id;
      const actor = await admin.user.create({ data: { tenant_id: other.id, name: "Outro ator", email: `outro-${suffix}@example.invalid` } });
      await admin.userRoleAssignment.create({ data: { tenant_id: other.id, user_id: actor.id, role_id: staff.id } });
      const otherToken = await signAccessToken({ user_id: actor.id, tenant_id: other.id, email: actor.email, roles: ["tenant_admin"] });
      const { process, release } = await seedCustodyRelease();
      const file = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
      const check = await admin.releaseRequirementCheck.create({
        data: { tenant_id: tenant.id, release_id: release.id, code: "OWNERSHIP_PROOF", label: "Propriedade", attachment_id: file.id },
      });
      assert.equal((await call("DELETE", `/${file.id}`, otherToken)).status, 404);
      assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } }), check);
      await assertCustodyFileIntact(file);
    });

    await t.test("T-ANX-DB-04-CHECK aceita legado e exige anexo para a origem automática", async () => {
      const { release } = await seedCustodyRelease();
      const check = await admin.releaseRequirementCheck.create({
        data: { tenant_id: tenant.id, release_id: release.id, code: "OWNERSHIP_PROOF", label: "Propriedade" },
      });
      assert.equal(check.attachment_automatic, null);
      await assert.rejects(admin.$executeRaw`
        UPDATE release_requirement_checks SET attachment_automatic = true WHERE id = ${check.id}::uuid
      `, /release_requirement_checks_automatic_attachment_check/);
      const [constraint] = await admin.$queryRaw<Array<{ definition: string }>>`
        SELECT pg_get_constraintdef(oid) AS definition
        FROM pg_constraint
        WHERE conrelid = 'release_requirement_checks'::regclass
          AND conname = 'release_requirement_checks_automatic_attachment_check'
      `;
      assert.equal(constraint?.definition, "CHECK (((attachment_automatic IS NOT TRUE) OR (attachment_id IS NOT NULL)))");
      assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } }), check);
    });

    await t.test("T-ANX-DB-04-ORIGEM custódia: procuração automática é recalculada e a manual mantém 409", async () => {
      const { process, release } = await seedCustodyRelease();
      const requirement = await admin.releaseRequirementCheck.create({
        data: { tenant_id: tenant.id, release_id: release.id, code: "OWNER_ID", label: "Identificação" },
      });
      const releases = new RlsPrismaReleaseRepository(runtime);
      const mark = {
        tenantId: tenant.id, releaseId: release.id, code: "OWNER_ID" as const, actorId: user.id,
        satisfied: false, occurredAt: new Date(),
      };
      const beforeUpload = await releases.setRequirementCheck(mark);
      assert.equal(beforeUpload.attachmentId, undefined);
      const file = await seedAttachment("custody_document", process.id, { documentType: "procuracao" });
      await withTenantRls(runtime, tenant.id, (tx) => syncCustodyDocumentReleaseRequirements(tx, {
        tenantId: tenant.id, processId: process.id, documentTypes: ["procuracao"],
      }));
      const projected = await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: requirement.id } });
      assert.equal(projected.attachment_id, file.id);
      assert.equal(projected.checked_by, user.id);
      assert.equal(projected.checked_at, null);
      assert.equal(projected.attachment_automatic, true);

      assert.equal((await call("DELETE", `/${file.id}`)).status, 204);
      const recalculated = await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: requirement.id } });
      assert.equal(recalculated.checked_by, user.id);
      assert.equal(recalculated.attachment_id, null);
      assert.equal(recalculated.attachment_automatic, null);
      assert.ok((await row(file.id)).purge_requested_at);

      const manualFile = await seedAttachment("custody_document", process.id, { documentType: "procuracao" });
      await releases.setRequirementCheck({ ...mark, attachmentId: manualFile.id });
      const linked = await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: requirement.id } });
      const linkFields = ({ attachment_id, checked_by, checked_at, satisfied, note }: typeof linked) =>
        ({ attachment_id, checked_by, checked_at, satisfied, note });
      assert.deepEqual(linkFields(linked), { ...linkFields(projected), attachment_id: manualFile.id });
      assert.equal(linked.attachment_automatic, false);
      const newer = await seedAttachment("custody_document", process.id, { documentType: "procuracao" });
      await admin.attachment.update({
        where: { id: newer.id }, data: { created_at: new Date(manualFile.created_at.getTime() + 1000) },
      });
      await withTenantRls(runtime, tenant.id, (tx) => syncCustodyDocumentReleaseRequirements(tx, {
        tenantId: tenant.id, processId: process.id, documentTypes: ["procuracao"],
      }));
      assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: requirement.id } }), linked);
      assert.equal((await call("DELETE", `/${manualFile.id}`)).status, 409);
      assert.equal((await row(manualFile.id)).purge_requested_at, null);
      assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: requirement.id } }), linked);
      const download = await call("GET", `/${manualFile.id}/download`);
      assert.equal(download.status, 200);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), PNG_BYTES);

      // Sem procedência persistida, os campos antigos não permitem liberar a evidência.
      await admin.releaseRequirementCheck.update({
        where: { id: requirement.id }, data: { attachment_automatic: null },
      });
      assert.equal((await call("DELETE", `/${manualFile.id}`)).status, 409);
      assert.equal((await row(manualFile.id)).purge_requested_at, null);
    });

    await t.test("T-ANX-DB-RETENCAO: cada referência protege o arquivo antes da marca e na varredura", async (matrix) => {
      const tenant_id = tenant.id;
      const now = new Date("2026-10-15T12:00:00Z");
      const actor = { tenant_id, created_by: user.id, updated_by: user.id };
      const branch = await admin.branch.create({ data: { tenant_id, name: "Filial", code: randomUUID() } });
      const yard = await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Pátio", address: "Rua" } });
      const otherYard = await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Outro pátio", address: "Rua" } });
      const area = await admin.yardArea.create({ data: { tenant_id, yard_id: otherYard.id, kind: "BLOCK", name: "Quadra" } });
      const spot = await admin.yardSpot.create({ data: { tenant_id, area_id: area.id, code: "V1" } });
      const authority = await admin.authorityUnit.create({ data: { tenant_id, kind: "ORGAO", name: "Órgão" } });
      const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: `Convênio ${randomUUID()}`, scope: "PUBLIC_AGREEMENT" } });
      const account = await admin.financialAccount.create({ data: { tenant_id, name: "Conta de teste" } });
      await admin.financialAccountYard.create({ data: { tenant_id, account_id: account.id, yard_id: yard.id } });
      const session = await admin.financialCashSession.create({
        data: { tenant_id, yard_id: yard.id, account_id: account.id, opening_amount: 100, opened_by: user.id },
      });
      const prepareProcess = () => seedCustodyProcess(profile, yard.id, now);
      type Fixture = {
        file: Awaited<ReturnType<typeof seedAttachment>>;
        link: () => Promise<unknown>;
      };
      const prepareNoticeProof = async (closed: boolean): Promise<Fixture> => {
        const process = await prepareProcess();
        const release = await admin.impoundRelease.create({ data: { tenant_id, process_id: process.id, kind: "FOR_REPAIR" } });
        const notice = await admin.processNotification.create({
          data: { tenant_id, process_id: process.id, kind: "REPAIR_PRESENTATION_OVERDUE", status: "ISSUED",
            due_at: now, issued_at: now, channel: "IN_PERSON" },
        });
        const presentation = await admin.impoundPresentation.create({
          data: { tenant_id, process_id: process.id, release_id: release.id, notification_id: notice.id, due_at: now },
        });
        if (closed) {
          const closureProof = await seedAttachment("impound_presentation", presentation.id);
          await admin.impoundPresentation.update({
            where: { id: presentation.id },
            data: { closure_proof_id: closureProof.id, presented_at: now, presented_by: user.id, presented_reason: "Baixa da obrigação" },
          });
        }
        const file = await seedAttachment("impound_presentation", presentation.id);
        return { file, link: () => admin.processNotification.update({ where: { id: notice.id }, data: { issue_proof_id: file.id } }) };
      };
      const cases: Record<string, () => Promise<Fixture>> = {
        "branches.logo_attachment_id": async () => {
          const target = await admin.branch.create({ data: { tenant_id, name: "Filial com logo", code: randomUUID() } });
          const file = await seedAttachment("branch", target.id);
          return { file, link: () => admin.branch.update({ where: { id: target.id }, data: { logo_attachment_id: file.id } }) };
        },
        "official_signatories.attachment_id": async () => {
          const target = await admin.branch.create({ data: { tenant_id, name: "Filial do signatário", code: randomUUID() } });
          const id = randomUUID();
          const file = await seedAttachment("official_signatory_signature", id);
          return { file, link: () => admin.officialSignatory.create({
            data: { ...actor, id, branch_id: target.id, authority_unit_id: authority.id, signatory_role: "AUTHORITY",
              document_type: "NOTIFICATION_LETTER", full_name: "Pessoa de teste", position: "Cargo",
              valid_from: now, valid_until: new Date("2027-10-15T12:00:00Z"), attachment_id: file.id },
          }) };
        },
        "official_authority_seals.attachment_id": async () => {
          const id = randomUUID();
          const file = await seedAttachment("official_authority_seal", id);
          return { file, link: () => admin.officialAuthoritySeal.create({
            data: { ...actor, id, branch_id: branch.id, authority_unit_id: authority.id, role_title: randomUUID(),
              authorized_from: now, attachment_id: file.id },
          }) };
        },
        "process_notifications.issue_proof_id": () => prepareNoticeProof(false),
        "process_notifications.issue_proof_id (apresentação encerrada)": () => prepareNoticeProof(true),
        "impound_presentations.closure_proof_id": async () => {
          const process = await prepareProcess();
          const release = await admin.impoundRelease.create({ data: { tenant_id, process_id: process.id, kind: "FOR_REPAIR" } });
          const presentation = await admin.impoundPresentation.create({
            data: { tenant_id, process_id: process.id, release_id: release.id, due_at: now },
          });
          const file = await seedAttachment("impound_presentation", presentation.id);
          return { file, link: () => admin.impoundPresentation.update({
            where: { id: presentation.id },
            data: { closure_proof_id: file.id, presented_at: now, presented_by: user.id, presented_reason: "Baixa da obrigação" },
          }) };
        },
        "impound_releases.authority_document_id": async () => {
          const process = await prepareProcess();
          const file = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
          return { file, link: () => admin.impoundRelease.create({
            data: { tenant_id, process_id: process.id, status: "AUTHORIZED", authority_approved_by: user.id,
              authority_approved_at: now, authority_document_id: file.id },
          }) };
        },
        "release_internal_approval_undos.document_id": async () => {
          const process = await prepareProcess();
          const release = await admin.impoundRelease.create({ data: { tenant_id, process_id: process.id } });
          const file = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
          return { file, link: () => admin.releaseInternalApprovalUndo.create({
            data: { tenant_id, release_id: release.id, approved_by: user.id, approved_at: now, document_id: file.id,
              undone_by: user.id, undone_at: now, reason: "Correção registrada", client_action_id: randomUUID(), request_hash: "0".repeat(64) },
          }) };
        },
        "release_requirement_checks.attachment_id": async () => {
          const process = await prepareProcess();
          const release = await admin.impoundRelease.create({ data: { tenant_id, process_id: process.id } });
          const file = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
          return { file, link: () => admin.releaseRequirementCheck.create({
            data: { tenant_id, release_id: release.id, code: "OWNERSHIP_PROOF", label: "Propriedade",
              attachment_id: file.id, satisfied: true, checked_by: user.id, checked_at: now, note: "Conferência manual" },
          }) };
        },
        "process_exits.authorization_document_id": async () => {
          const process = await prepareProcess();
          const file = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
          return { file, link: () => admin.processExit.create({
            data: { tenant_id, process_id: process.id, kind: "OTHER_DESTINATION", destination_type: "OTHER", destination_label: "Destino",
              exit_at: now, recorded_at: now, authorization_document_id: file.id, authorization_document_kind: "RELEASE_DOCUMENT",
              authorization_reference: "Autorização" },
          }) };
        },
        "process_exits.order_document_id": async () => {
          const process = await prepareProcess();
          const file = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
          return { file, link: () => admin.processExit.create({
            data: { tenant_id, process_id: process.id, kind: "JUDICIAL", destination_type: "OTHER", destination_label: "Destino",
              exit_at: now, recorded_at: now, court_case_number: "Processo", court_name: "Vara", officer_name: "Oficial",
              order_reference: "Mandado", order_document_id: file.id },
          }) };
        },
        "yard_transfers.authorization_document_id": async () => {
          const process = await prepareProcess();
          const file = await seedAttachment("custody_document", process.id, { documentType: "crlv" });
          return { file, link: () => admin.yardTransfer.create({
            data: { tenant_id, process_id: process.id, from_yard_id: yard.id, to_yard_id: otherYard.id, to_spot_id: spot.id,
              status: "RECEIVED", closed_at: now, closed_by: user.id, plate_confirmed: true, created_by: user.id,
              authorization_document_id: file.id, authorization_document_kind: "RELEASE_DOCUMENT", authorization_reference: "Autorização" },
          }) };
        },
        "cash_out_requests.receipt_id": async () => {
          const file = await seedAttachment("financial_cash_session", session.id);
          return { file, link: () => admin.cashOutRequest.create({
            data: { tenant_id, yard_id: yard.id, cash_session_id: session.id, kind: "withdrawal", amount: 10,
              destination: "Banco", responsible_name: "Pessoa de teste", status: "pending", requested_by: user.id, receipt_id: file.id },
          }) };
        },
        "impound_process_documents.payload": async () => {
          const process = await prepareProcess();
          const file = await seedAttachment("branch", branch.id);
          return { file, link: () => admin.impoundProcessDocument.create({
            data: { tenant_id, process_id: process.id, document_id: randomUUID(), document_type: "AUCTION_RELEASE_TERM",
              title: "Termo de leilão", version: 1, issued_at: now, issued_by: user.id,
              payload: { snapshot: { logo: { branchId: branch.id, attachmentId: file.id } } } },
          }) };
        },
        "impound_intake_inspection_versions.snapshot": async () => {
          const process = await prepareProcess();
          const inspection = await admin.intakeInspection.create({ data: { tenant_id, process_id: process.id, inspected_at: now } });
          const file = await seedAttachment("maintenance_order");
          return { file, link: () => admin.intakeInspectionVersion.create({
            data: { tenant_id, process_id: process.id, inspection_id: inspection.id, version: 1,
              state: "ORIGINAL", snapshot: { photos: [{ attachmentId: file.id, stage: "ENTRY", position: 1 }] } },
          }) };
        },
        "impound_manual_settlements.receipt_snapshot": async () => {
          const process = await prepareProcess();
          const file = await seedAttachment("branch", branch.id);
          const actId = randomUUID();
          const title = await admin.financialTitle.create({ data: { ...actor, direction: "receivable", party_type: "other",
            party_name: "Cliente", amount: 10, currency: "BRL", issue_date: now, due_date: now, paid_amount: 10, status: "paid",
            competencia: "2026-10", source_type: "impound_process", source_id: actId } });
          const entry = await admin.financialEntry.create({ data: { ...actor, account_id: account.id, title_id: title.id,
            direction: "in", amount: 10, currency: "BRL", payment_method: "cash", occurred_at: now,
            competencia: "2026-10", client_action_id: randomUUID() } });
          return { file, link: () => admin.impoundManualSettlement.create({
            data: { tenant_id, id: actId, process_id: process.id, actor_user_id: user.id, created_by: user.id,
              client_action_id: randomUUID(), request_fingerprint: "0".repeat(64), title_id: title.id, entry_id: entry.id,
              account_id: account.id, payment_method: "cash", amount: 10, paid_at: now,
              receipt_snapshot: { version: 2, currency: "BRL", letterhead: { branchId: branch.id, logoAttachmentId: file.id } } },
          }) };
        },
      };

      for (const [name, prepare] of Object.entries(cases)) {
        await matrix.test(`T-ANX-DB-RETENCAO ${name}`, async () => {
          const existing = await prepare();
          await existing.link();
          assert.equal((await call("DELETE", `/${existing.file.id}`)).status, 409, "pedido com referência anterior");
          await assert.rejects(admin.attachment.update({
            where: { id: existing.file.id }, data: { purge_requested_at: now },
          }), /attachment_(?:retained|supports_release)/, "marca direta com referência anterior");
          assert.equal((await row(existing.file.id)).purge_requested_at, null);

          const late = await prepare();
          assert.equal((await call("DELETE", `/${late.file.id}`)).status, 204, "pedido anterior à referência");
          assert.ok((await row(late.file.id)).purge_requested_at);
          await late.link();
          await sweepPendingAttachmentPurges(tenant_id, repository);

          for (const { file } of [existing, late]) {
            assert.equal((await row(file.id)).deleted_at, null);
            assert.equal((await row(file.id)).purge_requested_at, null);
            assert.deepEqual(attachments.get(file.storage_key!), PNG_BYTES);
            assert.equal(removal.mock.calls.some((call) => call.arguments[0].storageKey === file.storage_key), false);
            const download = await call("GET", `/${file.id}/download`);
            assert.equal(download.status, 200);
            assert.deepEqual(Buffer.from(await download.arrayBuffer()), PNG_BYTES);
          }
        });
      }

      await matrix.test("T-ANX-DB-RETENCAO vínculo novo após o início durável da remoção é recusado", async () => {
        const { file, link } = await cases["branches.logo_attachment_id"]();
        assert.equal((await call("DELETE", `/${file.id}`)).status, 204);
        const mark = (await row(file.id)).purge_requested_at;
        assert.ok(mark);
        assert.equal(await repository.claimPendingPurge(tenant_id, file.id, mark), true);
        await assert.rejects(link(), /attachment_purge_already_started/);
        await sweepPendingAttachmentPurges(tenant_id, repository);
        assert.ok((await row(file.id)).deleted_at);
        assert.equal(attachments.has(file.storage_key!), false);
      });
    });

    await t.test("T-ANX-DB-RETENCAO tabela nova sem regra bloqueia a marca mesmo vazia", async () => {
      const attachment = await seedAttachment("maintenance_order");
      await admin.$transaction(async (tx) => {
        await tx.$executeRaw`CREATE TABLE attachment_retention_fixture (
          tenant_id uuid NOT NULL, proof_id uuid NOT NULL,
          FOREIGN KEY (tenant_id, proof_id) REFERENCES attachments (tenant_id, id)
        )`;
        const repository = new PrismaAttachmentRepository(tx);
        await assert.rejects(repository.requestPurge(tenant.id, attachment.id), {
          statusCode: 503, reason: "attachment_reference_rule_missing",
        });
        assert.equal((await tx.attachment.findUniqueOrThrow({ where: { id: attachment.id } })).purge_requested_at, null);
        await tx.$executeRaw`DROP TABLE attachment_retention_fixture`;
        await tx.$executeRaw`CREATE TABLE attachment_retention_fixture (attachment_id uuid)`;
        await assert.rejects(repository.requestPurge(tenant.id, attachment.id), {
          statusCode: 503, reason: "attachment_reference_rule_missing",
        });
        await tx.$executeRaw`DROP TABLE attachment_retention_fixture`;
      });
      assert.deepEqual(attachments.get(attachment.storage_key!), PNG_BYTES);
    });

    await t.test("T-ANX-DB-05 medidor e rateio contam o pendente não fiscal até a finalização", async () => {
      const file = await seedAttachment("maintenance_order");
      const allocation = new PrismaCloudCostAllocationRepository(runtime);
      const sample = async (date: string) => {
        const start = new Date(`${date}T00:00:00.000Z`);
        const end = new Date(`${date}T23:59:59.999Z`);
        const measured = await withTenantRls(runtime, tenant.id, (tx) =>
          measureTenantUsageInTx(tx, tenant.id, { date, start, end }, []));
        const basis = await allocation.sumUsageBasis(new Date(0), end, [tenant.id]);
        return {
          meter: Number(measured.filesBytes),
          allocation: basis.find((entry) => entry.metricKey === "storage_bytes_current")?.quantity ?? 0,
        };
      };
      const active = await sample("2099-01-01");
      assert.ok(active.meter >= PNG_BYTES.length);
      assert.ok(active.allocation >= PNG_BYTES.length);
      assert.equal((await call("DELETE", `/${file.id}`)).status, 204);
      const pending = await sample("2099-01-02");
      assert.equal(pending.meter, active.meter, "medidor: tenant_usage_daily inclui os bytes do anexo não fiscal pendente");
      assert.equal(pending.allocation, active.allocation, "rateio: storage_bytes_current inclui os bytes do anexo não fiscal pendente");
      await sweepPendingAttachmentPurges(tenant.id, repository);
      assert.deepEqual(await sample("2099-01-03"), {
        meter: active.meter - PNG_BYTES.length, allocation: active.allocation - PNG_BYTES.length,
      });
    });

    await t.test("T-ANX-DB-R4 nota manual fica retida na rota, no banco e na varredura", async () => {
      const file = await seedAttachment("fiscal_manual_document");
      const response = await call("DELETE", `/${file.id}`);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error.reason, "attachment_retained_by_manual_document");
      await assert.rejects(admin.$executeRaw`
        UPDATE attachments SET purge_requested_at = now()
        WHERE tenant_id = ${tenant.id}::uuid AND id = ${file.id}::uuid`,
        /attachments_pending_purge_non_fiscal_check/);
      const constraints = await admin.$queryRaw<Array<{ definition: string }>>`
        SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'attachments'::regclass AND conname = 'attachments_pending_purge_non_fiscal_check'`;
      assert.deepEqual(constraints, [{
        definition: "CHECK (((purge_requested_at IS NULL) OR (entity_type <> 'fiscal_manual_document'::text)))",
      }]);
      const indexes = await admin.$queryRaw<Array<{ definition: string }>>`
        SELECT pg_get_indexdef(indexrelid) AS definition
        FROM pg_index
        WHERE indrelid = 'attachments'::regclass
          AND indexrelid = 'attachments_pending_purge_by_tenant_idx'::regclass`;
      assert.deepEqual(indexes, [{
        definition: "CREATE INDEX attachments_pending_purge_by_tenant_idx ON public.attachments USING btree (tenant_id, id)" +
          " WHERE ((purge_requested_at IS NOT NULL) AND (deleted_at IS NULL))",
      }]);
      const before = removal.mock.callCount();
      await sweepPendingAttachmentPurges(tenant.id, repository);
      assert.equal(removal.mock.callCount(), before);
      assert.equal((await row(file.id)).purge_requested_at, null);
      assert.equal((await row(file.id)).deleted_at, null);
      assert.ok(attachments.has(file.storage_key!));
    });
  } finally {
    if (server) await closeServer(server);
    if (installedTrigger) {
      await admin.$executeRaw`DROP TRIGGER IF EXISTS eanexob_test_refuse_purge_commit ON attachments`;
      await admin.$executeRaw`DROP FUNCTION eanexob_test_refuse_purge_commit()`;
    }
    for (const fixture of [testTenant, otherTenant]) {
      if (!fixture) continue;
      const { id, roleId } = fixture;
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await sweepTenant(tx, id, roleId ? [roleId] : []);
      }, { timeout: 60_000 });
    }
    delete (globalThis as { prisma?: unknown }).prisma;
    await role?.drop();
    await admin.$disconnect();
  }
});
