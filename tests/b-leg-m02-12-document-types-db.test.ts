import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M02-12b: produto usa papel de aplicação; administração usada só para semear e conferir.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buffer } from "node:stream/consumers";
import test, { after } from "node:test";
import express from "express";
import { ensurePermission } from "./helpers/db-permissions.js";
import { JPEG_BYTES, PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import type { ImpoundDocumentTransaction } from "../src/modules/impound/impound.document.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";
const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL deve apontar para o banco descartável");
const prisma = createPrismaClient(databaseUrl);
const runtime = await createEphemeralRole(prisma, databaseUrl);
(globalThis as { prisma?: unknown }).prisma = runtime.client;
const [posture] = await runtime.client.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
  SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
`;
assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

const [{ buildPrismaImpoundDocumentService, ImpoundDocumentService },
  { RlsPrismaImpoundDocumentRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
  import("../src/modules/impound/impound.document.service.js"),
  import("../src/modules/impound/impound.document-prisma.repository.js"),
  import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
]);
const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
const { signAccessToken } = await import("../src/modules/auth/index.js");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
after(async () => {
  try { await runtime.drop(); } finally { await prisma.$disconnect(); }
});
async function tokenFor(f: { tenantId: string; actor: { userId: string } }): Promise<string> {
  return signAccessToken({ user_id: f.actor.userId, tenant_id: f.tenantId, email: "operador@example.invalid", roles: ["tenant_admin"] });
}
async function fixture() {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await prisma.tenant.create({ data: { name: `M0212 ${suffix}`, slug: `m0212-${suffix}` } });
  const user = await prisma.user.create({ data: { tenant_id: tenant.id, name: "Operador sintético", email: `m0212-${suffix}@example.invalid` } });
  const profile = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Autoridade sintética", scope: "PUBLIC_AGREEMENT" } });
  const branch = await prisma.branch.create({ data: { tenant_id: tenant.id, name: "Filial sintética", code: "TESTE", kind: "FILIAL", status: "active", letterhead_geometry: "letterhead_70x70_120x70" } });
  const yard = await prisma.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: "Pátio sintético", address: "Endereço sintético" } });
  const role = await prisma.role.create({ data: { tenant_id: tenant.id, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
  await prisma.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
  await prisma.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
  await prisma.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "YARD", yard_id: yard.id, created_by: user.id, updated_by: user.id } });
  const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO impound_processes
    (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_plate, status, entered_at,
     regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
     regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements)
    VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Autoridade sintética', 'SYN0A01', 'ACTIVE_CUSTODY', now(),
     'PUBLIC_AGREEMENT', 10, 30, 60, 15, 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb) RETURNING id`,
    tenant.id, profile.id, yard.id, branch.id);
  const processId = rows[0]!.id;
  const actor = { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin"], permissions: ["release:process", "screen:patios:termos:imprimir"] } as any;
  return { tenantId: tenant.id, processId, actor, roleId: role.id };
}

async function cleanup(tenantId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.processDocumentPrint.deleteMany({ where: { tenant_id: tenantId } });
    await tx.impoundProcessDocument.deleteMany({ where: { tenant_id: tenantId } });
    await tx.intakeInspectionVersion.deleteMany({ where: { tenant_id: tenantId } });
    await tx.intakeInspection.deleteMany({ where: { tenant_id: tenantId } });
    await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userPermissionGrant.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
    await tx.rolePermission.deleteMany({ where: { role: { tenant_id: tenantId } } });
    await tx.role.deleteMany({ where: { tenant_id: tenantId } });
    await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
    await tx.impoundProcessChecklistLink.deleteMany({ where: { tenant_id: tenantId } });
    await tx.checklistAcknowledgement.deleteMany({ where: { tenant_id: tenantId } });
    await tx.checklistRunAnswer.deleteMany({ where: { tenant_id: tenantId } });
    await tx.checklistRun.deleteMany({ where: { tenant_id: tenantId } });
    await tx.checklistTemplateComponent.deleteMany({ where: { tenant_id: tenantId } });
    await tx.checklistTemplate.deleteMany({ where: { tenant_id: tenantId } });
    await tx.impoundRelease.deleteMany({ where: { tenant_id: tenantId } });
    await tx.partyDataAccessLog.deleteMany({ where: { tenant_id: tenantId } });
    await tx.providerVehicle.deleteMany({ where: { tenant_id: tenantId } });
    await tx.processPartyRole.deleteMany({ where: { tenant_id: tenantId } });
    await tx.partyKind.deleteMany({ where: { tenant_id: tenantId } });
    await tx.party.deleteMany({ where: { tenant_id: tenantId } });
    await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
    await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
    await tx.attachment.deleteMany({ where: { tenant_id: tenantId } });
    await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
    await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
    await tx.user.deleteMany({ where: { tenant_id: tenantId } });
    await tx.tenant.deleteMany({ where: { id: tenantId } });
  });
}

test("T-12B-10: retrato e vínculo persistem após alterar o processo e reimprimir", async () => {
  const f = await fixture();
  try {
    const service = await buildPrismaImpoundDocumentService(runtime.client);
    for (const type of ["DRIVER_TERM", "REPAIR_SHOP_TERM"] as const) {
      const first = await service.issueAndRegisterDocumentPrint(f.actor, f.processId, type, {});
      assert.equal(first.print.versionedDocumentId, first.document.id);
      const row = await prisma.processDocumentPrint.findFirstOrThrow({ where: { tenant_id: f.tenantId, id: first.print.id } });
      assert.equal(row.versioned_document_id, first.document.id);
      assert.equal(row.party_id, null);
      assert.equal(row.with_personal_data, false);
      await prisma.impoundProcess.update({ where: { id: f.processId }, data: { vehicle_plate: "SYN1B02" } });
      const again = await service.issueAndRegisterDocumentPrint(f.actor, f.processId, type, { documentId: first.document.documentId });
      assert.deepEqual(again.document.payload, first.document.payload);
      assert.equal(again.print.versionedDocumentId, first.document.id);
      await prisma.impoundProcess.update({ where: { id: f.processId }, data: { vehicle_plate: "SYN0A01" } });
    }
  } finally { await cleanup(f.tenantId); }
});

test("T-12B-08: alteração após pré-leitura é revalidada dentro da transação sem criar linhas", async () => {
  const f = await fixture();
  try {
    class ChangeBeforeTransaction extends RlsPrismaImpoundDocumentRepository {
      override async runInTransaction<T>(tenantId: string, work: (tx: any) => Promise<T>): Promise<T> {
        await prisma.impoundProcess.update({ where: { id: f.processId }, data: { status: "CLOSED" } });
        return super.runInTransaction(tenantId, work);
      }
    }
    const service = new ImpoundDocumentService(new ChangeBeforeTransaction(runtime.client), undefined, new RlsUserAccessScopeRepository(runtime.client));
    await assert.rejects(service.issueAndRegisterDocumentPrint(f.actor, f.processId, "DRIVER_TERM", {}),
      (error: any) => error.statusCode === 409);
    assert.equal(await prisma.impoundProcessDocument.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
    assert.equal(await prisma.processDocumentPrint.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
  } finally { await cleanup(f.tenantId); }
});

// O ator entra no middleware como JWT; papéis e concessões são carregados do Postgres.
test("T-12B-08: falha da impressão pela rota desfaz documento e impressão no Postgres", async () => {
  const f = await fixture();
  try {
    const token = await tokenFor(f);
    const domain = await ensurePermission(prisma, "release:process");
    const screen = await ensurePermission(prisma, "screen:patios:termos:imprimir");
    await prisma.rolePermission.create({ data: { role_id: f.roleId, permission_id: domain.id } });
    await prisma.userPermissionGrant.create({ data: { tenant_id: f.tenantId, user_id: f.actor.userId, permission_id: screen.id,
      effect: "allow", reason: "concessão sintética", created_by: f.actor.userId, updated_by: f.actor.userId } });
    class FailPrint extends RlsPrismaImpoundDocumentRepository {
      override runInTransaction<T>(tenantId: string, work: (tx: any) => Promise<T>): Promise<T> {
        return super.runInTransaction(tenantId, (tx) => work({ ...tx, createPrint: async () => { throw Object.assign(new Error("Falha de infraestrutura simulada na impressão"), { code: "ECONNREFUSED" }); } }));
      }
    }
    const normal = await buildPrismaImpoundDocumentService(runtime.client);
    const failing = new ImpoundDocumentService(new FailPrint(runtime.client), undefined, new RlsUserAccessScopeRepository(runtime.client));
    async function request(service: typeof normal): Promise<number> {
      const app = express();
      app.use(express.json());
      app.use(attachAuthenticatedActor());
      app.use("/api/v1", createImpoundRouter(undefined, undefined, undefined, undefined, async () => service));
      const server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      try {
        const port = (server.address() as import("node:net").AddressInfo).port;
        return (await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${f.processId}/documents/DRIVER_TERM/issue-and-print`, {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}",
        })).status;
      } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
    }
    assert.equal(await request(normal), 201);
    const beforeVersions = await prisma.impoundProcessDocument.count({ where: { tenant_id: f.tenantId, process_id: f.processId } });
    const beforePrints = await prisma.processDocumentPrint.count({ where: { tenant_id: f.tenantId, process_id: f.processId } });
    assert.equal(beforeVersions, 1);
    assert.equal(beforePrints, 1);
    assert.equal(await request(failing), 500);
    assert.equal(await prisma.impoundProcessDocument.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), beforeVersions);
    assert.equal(await prisma.processDocumentPrint.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), beforePrints);
  } finally { await cleanup(f.tenantId); }
});


test("T-12B-09: emissão aponta versão persistida exata, materializada na mesma transação", async () => {
  const f = await fixture();
  const other = await fixture();
  try {
    const inspection = await prisma.intakeInspection.create({ data: {
      tenant_id: f.tenantId, process_id: f.processId, inspected_at: new Date("2026-12-10T12:00:00Z"),
      agent_name: "Agente sintético", bodywork_state: "Regular", paint_state: "Boa", tires_state: "Bons",
      internal_objects: "Macaco", missing_equipment: "Nenhum", signature_status: "ABSENT",
      observations: "Laudo original", completed_at: new Date("2026-12-10T12:10:00Z"), completed_by: f.actor.userId,
    } });
    const actor = { ...f.actor, permissions: ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"] };
    const service = await buildPrismaImpoundDocumentService(runtime.client);
    const issued = await service.issueAndRegisterDocumentPrint(actor, f.processId, "ENTRY_INSPECTION_TERM", {});
    const source = issued.document.payload.sourceAct as { kind: string; id: string; version: number };
    assert.equal(source.kind, "INTAKE_INSPECTION_VERSION");
    assert.equal(source.version, 1);
    const version = await prisma.intakeInspectionVersion.findFirstOrThrow({ where: { tenant_id: f.tenantId, id: source.id } });
    assert.equal(version.inspection_id, inspection.id);
    const { print, ...snapshot } = issued.document.payload.documentFields as {
      print: { title: string; vehicle: { fields: { label: string; value: string | null }[] } };
    };
    assert.deepEqual(snapshot, version.snapshot);
    assert.equal(print.title, "CHECKLIST DE ENTRADA DO VEÍCULO");
    assert.deepEqual(print.vehicle.fields.find(({ label }) => label === "Placa"), { label: "Placa", value: "SYN0A01", x: 160, valueX: 200, y: 190 });
    assert.equal(issued.document.payload.issuerDisplayLabel, "Operador sintético");
    assert.equal(issued.print.versionedDocumentId, issued.document.id);
    const reprint = await service.issueAndRegisterDocumentPrint(actor, f.processId, "ENTRY_INSPECTION_TERM", { documentId: issued.document.documentId });
    assert.deepEqual(reprint.document.payload, issued.document.payload);
    assert.equal(await prisma.intakeInspectionVersion.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 1);
    await assert.rejects(
      service.getDocument({ ...other.actor, permissions: actor.permissions }, f.processId, issued.document.documentId),
      (error: { statusCode?: number }) => error.statusCode === 404,
    );
  } finally {
    await cleanup(other.tenantId);
    await cleanup(f.tenantId);
  }
});

test("T-12B-08: HTTP falho reverte também a primeira versão de vistoria", async () => {
  const f = await fixture();
  try {
    const token = await tokenFor(f);
    await prisma.intakeInspection.create({ data: {
      tenant_id: f.tenantId, process_id: f.processId, inspected_at: new Date("2026-12-10T12:00:00Z"),
      agent_name: "Agente sintético", signature_status: "ABSENT", completed_at: new Date("2026-12-10T12:10:00Z"), completed_by: f.actor.userId,
    } });
    const domain = await ensurePermission(prisma, "impound:inspect");
    const screen = await ensurePermission(prisma, "screen:patios:termos:imprimir");
    await prisma.rolePermission.create({ data: { role_id: f.roleId, permission_id: domain.id } });
    await prisma.userPermissionGrant.create({ data: { tenant_id: f.tenantId, user_id: f.actor.userId, permission_id: screen.id,
      effect: "allow", reason: "concessão sintética", created_by: f.actor.userId, updated_by: f.actor.userId } });
    class FailPrint extends RlsPrismaImpoundDocumentRepository {
      override runInTransaction<T>(tenantId: string, work: (tx: any) => Promise<T>): Promise<T> {
        return super.runInTransaction(tenantId, (tx) => work({ ...tx, createPrint: async () => { throw Object.assign(new Error("Falha de infraestrutura simulada na impressão"), { code: "ECONNREFUSED" }); } }));
      }
    }
    const failing = new ImpoundDocumentService(new FailPrint(runtime.client), undefined, new RlsUserAccessScopeRepository(runtime.client));
    const app = express();
    app.use(express.json());
    app.use(attachAuthenticatedActor());
    app.use("/api/v1", createImpoundRouter(undefined, undefined, undefined, undefined, async () => failing));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const port = (server.address() as import("node:net").AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${f.processId}/documents/ENTRY_INSPECTION_TERM/issue-and-print`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}",
      });
      assert.equal(response.status, 500);
      assert.equal(await prisma.intakeInspectionVersion.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
      assert.equal(await prisma.impoundProcessDocument.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
      assert.equal(await prisma.processDocumentPrint.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
    } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
  } finally { await cleanup(f.tenantId); }
});

test("T-12B-08: pátio trocado depois da pré-leitura é conferido dentro da emissão", async () => {
  const f = await fixture();
  try {
    const oldScope = await prisma.userAccessScope.findFirstOrThrow({ where: { tenant_id: f.tenantId, user_id: f.actor.userId, scope_type: "YARD" } });
    const oldYard = await prisma.yard.findFirstOrThrow({ where: { tenant_id: f.tenantId, id: oldScope.yard_id! } });
    const otherYard = await prisma.yard.create({ data: { tenant_id: f.tenantId, branch_id: oldYard.branch_id, name: "Outro pátio sintético", address: "Endereço sintético" } });
    await prisma.userAccessScope.deleteMany({ where: { tenant_id: f.tenantId, user_id: f.actor.userId, scope_type: "ORGANIZATION" } });
    await prisma.intakeInspection.create({ data: {
      tenant_id: f.tenantId, process_id: f.processId, inspected_at: new Date("2026-12-10T12:00:00Z"),
      signature_status: "ABSENT", completed_at: new Date("2026-12-10T12:10:00Z"), completed_by: f.actor.userId,
    } });
    class MoveBeforeTransaction extends RlsPrismaImpoundDocumentRepository {
      override async runInTransaction<T>(tenantId: string, work: (tx: any) => Promise<T>): Promise<T> {
        await prisma.impoundProcess.update({ where: { id: f.processId }, data: { yard_id: otherYard.id } });
        return super.runInTransaction(tenantId, work);
      }
    }
    const actor = { ...f.actor, permissions: ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"] };
    const service = new ImpoundDocumentService(new MoveBeforeTransaction(runtime.client), undefined, new RlsUserAccessScopeRepository(runtime.client));
    await assert.rejects(service.issueAndRegisterDocumentPrint(actor, f.processId, "ENTRY_INSPECTION_TERM", {}), (e: any) => e.statusCode === 404);
    assert.equal(await prisma.intakeInspectionVersion.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
    assert.equal(await prisma.impoundProcessDocument.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
    assert.equal(await prisma.processDocumentPrint.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 0);
  } finally { await cleanup(f.tenantId); }
});

const logoDocumentTypes = ["ENTRY_INSPECTION_TERM", "DRIVER_TERM", "REPAIR_SHOP_TERM"] as const;
for (const documentType of logoDocumentTypes) test(`G-02: ${documentType} reaberto conserva os bytes do logo após duas trocas e remoção`, async () => {
  const f = await fixture();
  const [
    { AttachmentService }, { RlsPrismaAttachmentRepository }, { BranchService },
    { RlsPrismaBranchRepository }, { deleteStoredAttachmentFile },
  ] = await Promise.all([
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/attachments/attachment-prisma.repository.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/branches/branch-prisma.repository.js"),
    import("../src/modules/attachments/attachment.storage.js"),
  ]);
  const branchRepo = new RlsPrismaBranchRepository(runtime.client);
  const attachments = new AttachmentService(new RlsPrismaAttachmentRepository(runtime.client), {
    entityTypes: () => ["branch"],
    descriptorFor: (kind) => kind === "branch" ? {
      permRead: "branches:read", permCreate: "branches:update", permUpdate: "branches:update",
      get: (actor, id) => branchRepo.findById(actor.tenantId, id),
    } : undefined,
  });
  const branches = new BranchService(branchRepo, async () => attachments, new RlsUserAccessScopeRepository(runtime.client));
  const actor = {
    ...f.actor,
    permissions: ["impound:read", documentType === "ENTRY_INSPECTION_TERM" ? "impound:inspect" : "release:process",
      "screen:patios:termos:imprimir", "branches:read", "branches:update"] as const,
  };
  try {
    await prisma.intakeInspection.create({ data: {
      tenant_id: f.tenantId, process_id: f.processId, inspected_at: new Date("2026-12-10T12:00:00Z"),
      signature_status: "ABSENT", completed_at: new Date("2026-12-10T12:10:00Z"), completed_by: f.actor.userId,
    } });
    const branch = await prisma.branch.findFirstOrThrow({ where: { tenant_id: f.tenantId } });
    const original = await branches.uploadLogo(actor, branch.id, {
      entityType: "branch", entityId: branch.id, file: uploadFile(PNG_BYTES, "original.png", "image/png"),
    });
    class FailPrint extends RlsPrismaImpoundDocumentRepository {
      override runInTransaction<T>(tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T> {
        return super.runInTransaction(tenantId, (tx) => work({
          ...tx, createPrint: async () => { throw new Error("Falha de impressão sintética"); },
        }));
      }
    }
    const failing = new ImpoundDocumentService(new FailPrint(runtime.client), undefined, new RlsUserAccessScopeRepository(runtime.client));
    await assert.rejects(failing.issueAndRegisterDocumentPrint(actor, f.processId, documentType, {}), {
      message: "Falha de impressão sintética",
    });
    const afterRollback = await prisma.attachment.findFirstOrThrow({
      where: { tenant_id: f.tenantId, id: original.attachment.id },
    });
    assert.deepEqual(afterRollback.metadata, original.attachment.metadata);
    const service = await buildPrismaImpoundDocumentService(runtime.client);
    const first = await service.issueAndRegisterDocumentPrint(actor, f.processId, documentType, {});
    function logoId(payload: Record<string, unknown>): string {
      const fields = payload.documentFields as {
        print: { header?: { logoAttachmentId: string }; letterhead?: { logoAttachmentId: string } };
      };
      const logo = (fields.print.header ?? fields.print.letterhead)?.logoAttachmentId;
      assert.equal(typeof logo, "string", `${documentType}: guarda o ID do logo`);
      return logo!;
    }
    assert.equal(logoId(first.document.payload), original.attachment.id);

    const replacement = await branches.uploadLogo(actor, branch.id, {
      entityType: "branch", entityId: branch.id, file: uploadFile(JPEG_BYTES, "novo.jpg", "image/jpeg"),
    });
    assert.equal(replacement.branch.logoAttachmentId, replacement.attachment.id);
    const reopened = await service.getDocument(actor, f.processId, first.document.documentId);
    assert.deepEqual(reopened.payload, first.document.payload);
    const oldLogo = await attachments.getAttachmentDownload(actor, logoId(reopened.payload), { entityType: "branch", entityId: branch.id });
    assert.deepEqual(Buffer.isBuffer(oldLogo.body) ? oldLogo.body : await buffer(oldLogo.body), PNG_BYTES);
    const printer = {
      ...actor,
      permissions: actor.permissions.filter((permission) => permission !== "branches:read" && permission !== "branches:update"),
    };
    const historicalLogo = await branches.getLogoDownload(printer, branch.id, logoId(reopened.payload));
    assert.deepEqual(Buffer.isBuffer(historicalLogo.body) ? historicalLogo.body : await buffer(historicalLogo.body), PNG_BYTES);

    const second = await service.issueAndRegisterDocumentPrint(actor, f.processId, documentType, {});
    assert.equal(logoId(second.document.payload), replacement.attachment.id);
    const third = await branches.uploadLogo(actor, branch.id, {
      entityType: "branch", entityId: branch.id, file: uploadFile(PNG_BYTES, "terceiro.png", "image/png"),
    });
    assert.notEqual(third.attachment.id, replacement.attachment.id);
    assert.equal((await branches.removeLogo(actor, branch.id)).logoAttachmentId ?? null, null);
    const reopenedSecond = await service.getDocument(actor, f.processId, second.document.documentId);
    const secondLogo = await attachments.getBranchLogoDownload(f.tenantId, branch.id, logoId(reopenedSecond.payload));
    assert.deepEqual(Buffer.isBuffer(secondLogo.body) ? secondLogo.body : await buffer(secondLogo.body), JPEG_BYTES);
    const reprint = await service.issueAndRegisterDocumentPrint(actor, f.processId, documentType, {
      documentId: first.document.documentId,
    });
    if (documentType === "ENTRY_INSPECTION_TERM") {
      const printedLogo = await service.getEntryDocumentImage(printer, f.processId, first.document.documentId, "1", "timbre");
      assert.deepEqual(Buffer.isBuffer(printedLogo.body) ? printedLogo.body : await buffer(printedLogo.body), PNG_BYTES);
      await assert.rejects(
        service.getEntryDocumentImage({ ...printer, permissions: ["impound:read", "impound:inspect"] }, f.processId, first.document.documentId, "1", "timbre"),
        { statusCode: 403, reason: "permission_required" },
      );
      await assert.rejects(
        service.getEntryDocumentImage(printer, f.processId, first.document.documentId, "2", "timbre"),
        { statusCode: 404, reason: "document_image_not_found" },
      );
    }
    const retained = await attachments.getBranchLogoDownload(f.tenantId, branch.id, logoId(reprint.document.payload));
    assert.deepEqual(Buffer.isBuffer(retained.body) ? retained.body : await buffer(retained.body), PNG_BYTES);
    if (documentType !== "ENTRY_INSPECTION_TERM") {
      const withoutLogo = await service.issueAndRegisterDocumentPrint(actor, f.processId, documentType, {});
      const fields = withoutLogo.document.payload.documentFields as { print: { letterhead: { logoAttachmentId: unknown; hasLogo: boolean } } };
      assert.equal(fields.print.letterhead.logoAttachmentId, null);
      assert.equal(fields.print.letterhead.hasLogo, false);
    }
  } finally {
    const logos = await prisma.attachment.findMany({
      where: { tenant_id: f.tenantId, entity_type: "branch", deleted_at: null }, select: { storage_key: true, storage_provider: true },
    });
    try {
      for (const logo of logos) {
        if (logo.storage_key) await deleteStoredAttachmentFile(logo.storage_key, logo.storage_provider === "s3" ? "s3" : "local");
      }
    } finally { await cleanup(f.tenantId); }
  }
});

test("T-12B-07: HTTP JWT exige tela e domínio de vistoria, não liberação", async () => {
  const f = await fixture();
  try {
    let token = await tokenFor(f);
    await prisma.userAccessScope.deleteMany({ where: { tenant_id: f.tenantId, user_id: f.actor.userId } });
    await prisma.intakeInspection.create({ data: {
      tenant_id: f.tenantId, process_id: f.processId, inspected_at: new Date("2026-12-10T12:00:00Z"),
      signature_status: "ABSENT", completed_at: new Date("2026-12-10T12:10:00Z"), completed_by: f.actor.userId,
    } });
    const inspection = await ensurePermission(prisma, "impound:inspect");
    const release = await ensurePermission(prisma, "release:process");
    const screen = await ensurePermission(prisma, "screen:patios:termos:imprimir");
    await prisma.rolePermission.create({ data: { role_id: f.roleId, permission_id: release.id } });
    const grant = await prisma.userPermissionGrant.create({ data: { tenant_id: f.tenantId, user_id: f.actor.userId, permission_id: screen.id,
      effect: "allow", reason: "concessão sintética", created_by: f.actor.userId, updated_by: f.actor.userId } });
    const service = await buildPrismaImpoundDocumentService(runtime.client);
    const app = express();
    app.use(express.json());
    app.use(attachAuthenticatedActor());
    app.use("/api/v1", createImpoundRouter(undefined, undefined, undefined, undefined, async () => service));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const port = (server.address() as import("node:net").AddressInfo).port;
      const url = `http://127.0.0.1:${port}/api/v1/impound-processes/${f.processId}/documents/ENTRY_INSPECTION_TERM/issue-and-print`;
      const request = () => fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}" });
      assert.equal((await request()).status, 403, "liberação e tela sem vistoria não emitem");
      await prisma.rolePermission.create({ data: { role_id: f.roleId, permission_id: inspection.id } });
      await prisma.userPermissionGrant.delete({ where: { id: grant.id } });
      assert.equal((await request()).status, 403, "vistoria sem a tela não emite");
      await prisma.userPermissionGrant.create({ data: { tenant_id: f.tenantId, user_id: f.actor.userId, permission_id: screen.id,
        effect: "allow", reason: "concessão sintética", created_by: f.actor.userId, updated_by: f.actor.userId } });
      await prisma.rolePermission.deleteMany({ where: { role_id: f.roleId, permission_id: release.id } });
      assert.equal((await request()).status, 201, "administrador sem recorte emite com vistoria e tela");
      await prisma.role.update({ where: { id: f.roleId }, data: { key: "manager" } });
      token = await signAccessToken({ user_id: f.actor.userId, tenant_id: f.tenantId, email: "operador@example.invalid", roles: ["manager"] });
      assert.equal((await request()).status, 404, "gestor com as mesmas permissões e sem alcance não emite");
      assert.equal(await prisma.impoundProcessDocument.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 1);
      assert.equal(await prisma.processDocumentPrint.count({ where: { tenant_id: f.tenantId, process_id: f.processId } }), 1);
    } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
  } finally { await cleanup(f.tenantId); }
});

test("T-12B-02/09: HTTP recusa saída em andamento e reimprime a versão original da saída", async () => {
  const f = await fixture();
  const { tenantId, processId } = f;
  const userId = f.actor.userId;
  try {
    for (const key of ["impound:read", "release:process"]) {
      const permission = await ensurePermission(prisma, key);
      await prisma.rolePermission.create({ data: { role_id: f.roleId, permission_id: permission.id } });
    }
    const party = await prisma.party.create({ data: {
      tenant_id: tenantId, kind: "PERSON", display_name: "Retirante sintético", document_type: "CPF",
      document_key: "52998224725",
    } });
    const releaseStartedAt = new Date("2026-12-15T12:00:00Z");
    await prisma.impoundRelease.create({ data: {
      tenant_id: tenantId, process_id: processId, recipient_party_id: party.id, created_at: releaseStartedAt,
    } });
    const template = await prisma.checklistTemplate.create({ data: {
      tenant_id: tenantId, name: "Saída sintética", type: "custom", schema: {}, status: "published",
    } });
    const signature = await prisma.checklistTemplateComponent.create({ data: {
      tenant_id: tenantId, template_id: template.id, component_key: "assinatura",
      label: "Assinatura", type: "signature", order_index: 0, config: { signatureRole: "responsible" },
      validation_rules: {}, visibility_rules: {},
    } });
    const km = await prisma.checklistTemplateComponent.create({ data: {
      tenant_id: tenantId, template_id: template.id, component_key: "car.vi_km",
      label: "Km", type: "observation", order_index: 1, config: { sourceColumn: "vi_km" },
      validation_rules: {}, visibility_rules: {},
    } });
    async function newRun(observation: string, previousId?: string) {
      const startedAt = new Date("2026-12-15T12:10:00Z");
      const run = await prisma.checklistRun.create({ data: {
        tenant_id: tenantId, template_id: template.id, template_version: template.version,
        related_entity_type: "impound_process", related_entity_id: processId, role: "custody_exit", started_at: startedAt,
        ...(previousId ? { reopened_from_run_id: previousId, reopen_reason: "Segunda conferência" } : {}),
      } });
      if (!previousId) {
        await prisma.impoundProcessChecklistLink.create({ data: {
          tenant_id: tenantId, process_id: processId, checklist_run_id: run.id,
        } });
      }
      const stamp = { recipientPartyId: party.id, recipientVersion: 0 };
      await prisma.checklistRunAnswer.create({ data: {
        tenant_id: tenantId, run_id: run.id, component_id: signature.id,
        value: { status: "refused", role: "responsible", name: party.display_name }, metadata: stamp,
      } });
      await prisma.checklistRunAnswer.create({ data: {
        tenant_id: tenantId, run_id: run.id, component_id: km.id, value: 42000, metadata: {},
      } });
      await prisma.checklistAcknowledgement.create({ data: {
        tenant_id: tenantId, run_id: run.id, acknowledged_by: userId, message: "Ciência",
        observation, metadata: { ...stamp, refused: true, refusalReason: "Recusa registrada", witnesses: ["Pessoa Um", "Pessoa Dois"] },
      } });
      return run.id;
    }
    const complete = (id: string) => prisma.checklistRun.update({ where: { id }, data: {
      status: "completed", completed_at: new Date("2026-12-15T12:15:00Z"), completed_by: userId,
    } });
    const firstId = await newRun("Primeira conferência");
    const service = await buildPrismaImpoundDocumentService(runtime.client);
    const app = express();
    app.use(express.json());
    app.use(attachAuthenticatedActor());
    app.use("/api/v1", createImpoundRouter(undefined, undefined, undefined, undefined, async () => service));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const token = await tokenFor(f);
      const port = (server.address() as import("node:net").AddressInfo).port;
      const url = `http://127.0.0.1:${port}/api/v1/impound-processes/${processId}/documents/EXIT_INSPECTION_TERM/issue-and-print`;
      const print = (body: Record<string, unknown> = {}) => fetch(url, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const where = { tenant_id: tenantId, process_id: processId };
      assert.equal((await print()).status, 403);
      const screen = await ensurePermission(prisma, "screen:patios:termos:imprimir");
      await prisma.userPermissionGrant.create({ data: {
        tenant_id: tenantId, user_id: userId, permission_id: screen.id, effect: "allow",
        reason: "Concessão sintética", created_by: userId, updated_by: userId,
      } });
      assert.equal((await print()).status, 409);
      assert.equal(await prisma.impoundProcessDocument.count({ where }), 0);
      assert.equal(await prisma.processDocumentPrint.count({ where }), 0);
      await complete(firstId);
      const issued = await print({ payload: { sourceAct: { id: randomUUID(), version: 99 } } });
      const issuedBody = await issued.json();
      assert.equal(issued.status, 201, JSON.stringify(issuedBody));
      const original = issuedBody.data.document;
      assert.deepEqual(original.payload.sourceAct, { kind: "EXIT_CHECKLIST_RUN", id: firstId, version: 1 });
      const secondId = await newRun("Segunda conferência", firstId);
      await complete(secondId);
      // J2-2: o modelo passa à versão seguinte e muda a origem do campo; a vistoria concluída segue com o retrato dela.
      const { RlsPrismaChecklistRepository } = await import("../src/modules/checklists/checklist-prisma.repository.js");
      const edited = await new RlsPrismaChecklistRepository(runtime.client).updateTemplate({
        tenantId, actorUserId: userId, checklistId: template.id, expectedUpdatedAt: template.updated_at,
        components: [
          { componentKey: "assinatura", label: "Assinatura", type: "signature", required: false, config: { signatureRole: "responsible" }, validationRules: {}, visibilityRules: {} },
          { componentKey: "car.vi_km", label: "Outro campo", type: "observation", required: false, config: { sourceColumn: "outro" }, validationRules: {}, visibilityRules: {} },
        ],
      });
      assert.equal(edited?.template.version, template.version + 1);
      const later = await print();
      const laterBody = await later.json();
      assert.equal(later.status, 201, JSON.stringify(laterBody));
      assert.deepEqual(laterBody.data.document.payload.sourceAct, { kind: "EXIT_CHECKLIST_RUN", id: secondId, version: 2 });
      for (const document of [original, laterBody.data.document]) {
        const fields = document.payload.documentFields.print.vehicle.fields as { label: string; value: unknown }[];
        assert.equal(fields.find(({ label }) => label === "Km")?.value, 42000);
      }
      const reprint = await print({ documentId: original.documentId });
      const reprintBody = await reprint.json();
      assert.equal(reprint.status, 201, JSON.stringify(reprintBody));
      assert.deepEqual(reprintBody.data.document, original);
      assert.equal(await prisma.impoundProcessDocument.count({ where }), 2);
      assert.deepEqual(await prisma.processDocumentPrint.findMany({
        where: { ...where, versioned_document_id: original.id }, select: { document_type: true },
      }), [{ document_type: "EXIT_INSPECTION_TERM" }, { document_type: "EXIT_INSPECTION_TERM" }]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    await cleanup(tenantId);
  }
});

test("T-12B-05/08/10: rota de transporte valida fonte e ato e grava a versão que será reimpressa", async () => {
  const f = await fixture();
  try {
    const token = await tokenFor(f);
    const domain = await ensurePermission(prisma, "release:process");
    await prisma.rolePermission.create({ data: { role_id: f.roleId, permission_id: domain.id } });
    for (const key of ["screen:patios:termos:imprimir", "parties:read_personal", "impound:read"] as const) {
      const permission = await ensurePermission(prisma, key);
      await prisma.userPermissionGrant.create({ data: {
        tenant_id: f.tenantId, user_id: f.actor.userId, permission_id: permission.id,
        effect: "allow", reason: "Concessão sintética", created_by: f.actor.userId, updated_by: f.actor.userId,
      } });
    }
    const party = await prisma.party.create({ data: {
      tenant_id: f.tenantId, kind: "PERSON", display_name: "Transportador original",
      document_type: "CPF", document_key: "12345678909",
    } });
    const service = await buildPrismaImpoundDocumentService(runtime.client);
    const app = express();
    app.use(express.json());
    app.use(attachAuthenticatedActor());
    app.use("/api/v1", createImpoundRouter(undefined, undefined, undefined, undefined, async () => service));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const port = (server.address() as import("node:net").AddressInfo).port;
      const documents = `http://127.0.0.1:${port}/api/v1/impound-processes/${f.processId}/documents`;
      const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
      const print = (body: Record<string, unknown>) => fetch(`${documents}/TRANSPORT_AUTHORIZATION/issue-and-print`, {
        method: "POST", headers, body: JSON.stringify(body),
      });
      const where = { tenant_id: f.tenantId, process_id: f.processId };
      const auditWhere = { tenant_id: f.tenantId, party_id: party.id, actor_id: f.actor.userId, purpose: "impound_document" };
      for (const body of [{ party_id: party.id }, { partyId: party.id }]) {
        const denied = await print(body);
        const error = await denied.json();
        assert.equal(denied.status, 422, JSON.stringify(error));
        assert.equal(error.error.reason, "transporter_not_authorized");
      }

      await prisma.partyKind.create({ data: { tenant_id: f.tenantId, party_id: party.id, kind: "AUTHORIZED_TRANSPORTER" } });
      await prisma.impoundProcess.update({ where: { id: f.processId }, data: { status: "CLOSED" } });
      const invalidAct = await print({ partyId: party.id });
      assert.equal(invalidAct.status, 409, JSON.stringify(await invalidAct.json()));
      assert.equal(await prisma.impoundProcessDocument.count({ where }), 0);
      assert.equal(await prisma.processDocumentPrint.count({ where }), 0);
      assert.equal(await prisma.partyDataAccessLog.count({ where: auditWhere }), 0);

      await prisma.impoundProcess.update({ where: { id: f.processId }, data: { status: "ACTIVE_CUSTODY" } });
      const currentAuthorization = new Date(Date.now() + 7 * 86_400_000);
      const carrier = await prisma.providerVehicle.create({ data: {
        tenant_id: f.tenantId, plate: "SYN2A12", kind: "RAMPA", transporter_party_id: party.id,
        authorized_until: currentAuthorization,
      } });
      const unlinked = await print({ partyId: party.id });
      const unlinkedBody = await unlinked.json();
      assert.equal(unlinked.status, 422, JSON.stringify(unlinkedBody));
      assert.equal(unlinkedBody.error.reason, "transporter_not_authorized");
      assert.equal(await prisma.impoundProcessDocument.count({ where }), 0);
      assert.equal(await prisma.processDocumentPrint.count({ where }), 0);
      assert.equal(await prisma.partyDataAccessLog.count({ where: auditWhere }), 0);

      const role = await prisma.processPartyRole.create({ data: {
        ...where, party_id: party.id, role: "TRANSPORTER", source: "MANUAL",
        snapshot: {
          displayName: party.display_name, documentType: "CPF", documents: [], contacts: [],
          recordedAt: new Date().toISOString(),
        },
      } });
      await prisma.providerVehicle.update({ where: { id: carrier.id }, data: {
        authorized_until: new Date("2000-01-01T00:00:00Z"),
      } });
      const expired = await print({ partyId: party.id });
      assert.equal(expired.status, 422);
      assert.equal((await expired.json()).error.reason, "transporter_not_authorized");
      assert.equal(await prisma.impoundProcessDocument.count({ where }), 0);
      assert.equal(await prisma.processDocumentPrint.count({ where }), 0);
      assert.equal(await prisma.partyDataAccessLog.count({ where: auditWhere }), 0);
      await prisma.providerVehicle.update({ where: { id: carrier.id }, data: {
        authorized_until: currentAuthorization,
      } });
      const response = await print({ partyId: party.id, payload: { documentFields: { party: { displayName: "Nome injetado" } } } });
      const issued = await response.json();
      assert.equal(response.status, 201, JSON.stringify(issued));
      const { document, print: registered } = issued.data;
      assert.equal(document.payload.documentFields.party.displayName, "Transportador original");
      assert.equal(document.payload.documentFields.party.document, "12345678909");
      const row = await prisma.processDocumentPrint.findFirstOrThrow({ where: { ...where, id: registered.id } });
      assert.equal(row.party_id, party.id);
      assert.equal(row.with_personal_data, true);
      assert.equal(row.versioned_document_id, document.id);
      assert.equal(await prisma.partyDataAccessLog.count({ where: auditWhere }), 1);

      await prisma.providerVehicle.update({ where: { id: carrier.id }, data: { authorized_until: null } });
      const revoked = await print({ partyId: party.id });
      assert.equal(revoked.status, 422);
      assert.equal((await revoked.json()).error.reason, "transporter_not_authorized");
      assert.equal(await prisma.impoundProcessDocument.count({ where }), 1);
      assert.equal(await prisma.processDocumentPrint.count({ where }), 1);
      assert.equal(await prisma.partyDataAccessLog.count({ where: auditWhere }), 1);
      await prisma.party.update({ where: { id: party.id }, data: { display_name: "Transportador alterado", is_active: false } });
      await prisma.processPartyRole.update({ where: { id: role.id }, data: { ended_at: new Date() } });
      const responseAgain = await print({ documentId: document.documentId });
      const reprinted = await responseAgain.json();
      assert.equal(responseAgain.status, 201, JSON.stringify(reprinted));
      assert.deepEqual(reprinted.data.document, document);
      const again = await prisma.processDocumentPrint.findFirstOrThrow({ where: { ...where, id: reprinted.data.print.id } });
      assert.equal(again.party_id, party.id);
      assert.equal(again.versioned_document_id, document.id);
      assert.equal(await prisma.impoundProcessDocument.count({ where }), 1);
      assert.equal(await prisma.processDocumentPrint.count({ where }), 2);
      assert.equal(await prisma.partyDataAccessLog.count({ where: auditWhere }), 2);

      const history = await fetch(`${documents}/${document.documentId}/versions`, { headers });
      const historyBody = await history.json();
      assert.equal(history.status, 200, JSON.stringify(historyBody));
      assert.equal(historyBody.versions[0].payload, null);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    await cleanup(f.tenantId);
  }
});

test("T-12D-HIST-02: histórico de impressões preserva o vínculo da via com a versão impressa", async () => {
  const { RlsPrismaProcessDocumentPrintRepository } = await import("../src/modules/parties/process-document-prisma.repository.js");
  const { toPrintListDto } = await import("../src/modules/parties/process-document.dto.js");
  const f = await fixture();
  try {
    const documentId = randomUUID();
    const document = {
      tenant_id: f.tenantId, process_id: f.processId, document_type: "DRIVER_TERM",
      document_id: documentId, title: "Termo do condutor", payload: {}, issued_by: f.actor.userId,
    };
    const older = await prisma.impoundProcessDocument.create({ data: { ...document, version: 1, issued_at: new Date("2026-12-21T13:00:00Z") } });
    const newer = await prisma.impoundProcessDocument.create({
      data: { ...document, version: 2, reason: "Correção sintética", issued_at: new Date("2026-12-21T16:00:00Z") },
    });
    const printBase = { tenant_id: f.tenantId, process_id: f.processId, printed_by: f.actor.userId };
    const legacy = await prisma.processDocumentPrint.create({ data: {
      ...printBase, document_type: "TRANSPORT_AUTHORIZATION", printed_at: new Date("2026-12-21T14:00:00Z"),
    } });
    const print = await prisma.processDocumentPrint.create({ data: {
      ...printBase, document_type: document.document_type, versioned_document_id: older.id,
      printed_at: new Date("2026-12-21T15:00:00Z"),
    } });
    const list = new RlsPrismaProcessDocumentPrintRepository(runtime.client);
    const context = { tenantId: f.tenantId, processId: f.processId, limit: 1 };
    const page = await list.listByProcess(context);
    const [record] = toPrintListDto(page, 1).data;
    assert.equal(record?.id, print.id);
    assert.deepEqual(record?.term, { documentId, version: 1 });
    assert.notEqual(record?.term?.version, newer.version);
    assert.ok(page.nextBefore);
    const next = toPrintListDto(await list.listByProcess({ ...context, before: page.nextBefore }), 1).data[0];
    assert.equal(next?.id, legacy.id);
    assert.equal(next?.term, undefined);
  } finally {
    await cleanup(f.tenantId);
  }
});
