import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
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
  let installedTrigger = false;
  const attachments = new Map<string, Buffer>();

  try {
    role = await createEphemeralRole(admin, url);
    const runtime = role.client;
    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [
      { AttachmentService },
      { RlsPrismaAttachmentRepository },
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
    function call(method: string, path: string) {
      return fetch(`${base}/api/v1/attachments${path}`, {
        method, headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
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
      const storageKey = randomUUID();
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
      const branch = await admin.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: suffix } });
      const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: "Pátio", address: "Rua" } });
      const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Convênio", scope: "PUBLIC_AGREEMENT" } });
      const process = await admin.impoundProcess.create({
        data: { tenant_id: tenant.id, profile_id: profile.id, yard_id: yard.id, origin_authority: "Autoridade",
          vehicle_unidentified: true, unidentified_reason: "Teste", status: "IN_CUSTODY", entered_at: new Date() },
      });
      const release = await admin.impoundRelease.create({ data: { tenant_id: tenant.id, process_id: process.id } });
      const file = await seedAttachment("custody_document", process.id, {
        documentType: "crlv", expurgo_fixture: "falha_commit",
      });
      const check = await admin.releaseRequirementCheck.create({
        data: { tenant_id: tenant.id, release_id: release.id, code: "OWNERSHIP_PROOF", label: "Propriedade",
          satisfied: true, attachment_id: file.id, checked_by: user.id, checked_at: file.uploaded_at },
      });
      assert.equal((await call("DELETE", `/${file.id}`)).status, 400);
      assert.equal((await row(file.id)).purge_requested_at, null);
      assert.deepEqual(await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } }), check);
      const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
      const releases = new RlsPrismaReleaseRepository(runtime);
      const approval = { tenantId: tenant.id, processId: process.id, userId: user.id, documentType: "crlv" } as const;
      assert.deepEqual((await releases.readApproval(approval)).documents.map((document) => document.id), [file.id]);
      const usable = await repository.listStoredCustodyDocuments(tenant.id, process.id, ["crlv"]);
      assert.deepEqual(usable.map((document) => document.id), [file.id]);
      await admin.attachment.update({ where: { id: file.id }, data: { metadata: { documentType: "crlv" } } });
      assert.equal((await call("DELETE", `/${file.id}`)).status, 204);
      const marked = await row(file.id);
      assert.ok(marked.purge_requested_at);
      assert.equal(marked.deleted_at, null);
      const after = await admin.releaseRequirementCheck.findUniqueOrThrow({ where: { id: check.id } });
      assert.equal(after.satisfied, false);
      assert.equal(after.attachment_id, null);
      assert.equal(after.checked_by, null);
      assert.equal(after.checked_at, null);
      assert.deepEqual(await repository.listStoredCustodyDocuments(tenant.id, process.id, ["crlv"]), []);
      assert.deepEqual((await releases.readApproval(approval)).documents, []);
      assert.ok(attachments.has(file.storage_key!));
      await sweepPendingAttachmentPurges(tenant.id, repository);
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
    if (testTenant) {
      const { id, roleId } = testTenant;
      await admin.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await sweepTenant(tx, id, [roleId]);
      }, { timeout: 60_000 });
    }
    delete (globalThis as { prisma?: unknown }).prisma;
    await role?.drop();
    await admin.$disconnect();
  }
});
