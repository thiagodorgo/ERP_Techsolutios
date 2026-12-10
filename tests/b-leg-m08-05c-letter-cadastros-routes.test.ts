import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
import { app } from "../src/app.js";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import {
  createDefaultAttachmentEntityResolver,
  resetAttachmentEntityResolverForTests,
  type AttachmentEntityResolver,
} from "../src/modules/attachments/attachment-entity-resolver.js";
import type { AttachmentActorContext } from "../src/modules/attachments/attachment.types.js";
import {
  getMemoryLetterCadastrosRepositoryForTests,
  resetLetterCadastrosRuntimeForTests,
} from "../src/modules/letter-cadastros/letter-cadastros.service.js";

function headers(role: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-roles": role };
}

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  try { await run(`http://127.0.0.1:${port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("rotas de leiloeiro recusam outra organização com 404 indistinguível", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers/${randomUUID()}`, {
      method: "PATCH", headers: headers("manager"), body: JSON.stringify({ name: "Leiloeiro" }),
    });
    assert.equal(response.status, 404);
  });
});
test("matriz 403 das rotas 05C e dos anexos: papel sem a permissão → 403; autorizado passa", async () => {
  await withServer(async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers`, { headers: headers("support") })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers`, { headers: headers("operator") })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories`, { headers: headers("manager") })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories`, { headers: headers("tenant_admin") })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals`, { headers: headers("support") })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals`, { headers: headers("operator") })).status, 200);
  });

  resetLetterCadastrosRuntimeForTests();
  resetAttachmentEntityResolverForTests();
  const targetTenantId = randomUUID();
  const actorTenantId = randomUUID();
  const actorUserId = randomUUID();
  const branchId = randomUUID();
  const authorityUnitId = randomUUID();
  const targetRepository = getMemoryLetterCadastrosRepositoryForTests();
  const signatory = await targetRepository.createSignatory({
    tenantId: targetTenantId,
    branchId,
    authorityUnitId,
    signatoryRole: "AUTHORITY",
    documentType: "NOTIFICATION_LETTER",
    fullName: "Signatário de outra organização",
    position: "Cargo",
    registrationNumber: null,
    functionalCard: null,
    attachmentId: null,
    status: "ACTIVE",
    validFrom: new Date("2026-01-01T00:00:00.000Z"),
    validUntil: new Date("2026-12-31T23:59:59.999Z"),
    actorUserId,
  });
  const seal = await targetRepository.createSeal({
    tenantId: targetTenantId,
    branchId,
    authorityUnitId,
    attachmentId: null,
    status: "ACTIVE",
    authorizedFrom: new Date("2026-01-01T00:00:00.000Z"),
    authorizedUntil: null,
    actorUserId,
  });
  const attachmentRepository = new InMemoryAttachmentRepository();
  const resolver = createDefaultAttachmentEntityResolver();
  const attachmentService = new AttachmentService(attachmentRepository, resolver);
  const cases = [
    {
      entityType: "official_signatory_signature",
      entityId: signatory.id,
      createPermission: "authority_credentials:manage",
    },
    {
      entityType: "official_authority_seal",
      entityId: seal.id,
      createPermission: "impound:update",
    },
  ] as const;

  for (const item of cases) {
    const descriptor = resolver.descriptorFor(item.entityType);
    assert.equal(descriptor?.permRead, "impound:notify");
    assert.equal(descriptor?.permCreate, item.createPermission);
    assert.equal(descriptor?.permUpdate, item.createPermission);
    const attachment = await attachmentRepository.createAttachment({
      tenantId: actorTenantId,
      entityType: item.entityType,
      entityId: item.entityId,
      fileUrl: "memory://official-artifact",
      status: "stored",
      createdBy: actorUserId,
    });
    assert.ok(attachment);
    const actorWithoutPermission = {
      tenantId: actorTenantId,
      userId: actorUserId,
      roles: ["support"],
      permissions: [],
    } as unknown as AttachmentActorContext;
    const actorWithCreatePermission = {
      ...actorWithoutPermission,
      permissions: [item.createPermission],
    } as unknown as AttachmentActorContext;
    const actorWithReadPermission = {
      ...actorWithoutPermission,
      permissions: ["impound:notify"],
    } as unknown as AttachmentActorContext;
    const upload = {
      entityType: item.entityType,
      entityId: item.entityId,
      file: {
        buffer: Buffer.from("png"),
        originalName: "artefato.png",
        mimeType: "image/png",
        sizeBytes: 3,
      },
    };

    await assert.rejects(
      () => attachmentService.createUploadedAttachment(actorWithoutPermission, item.entityType, item.entityId, upload),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
    );
    await assert.rejects(
      () => attachmentService.createUploadedAttachment(actorWithCreatePermission, item.entityType, item.entityId, upload),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
    await assert.rejects(
      () => attachmentService.getAttachmentDownload(actorWithoutPermission, attachment.id),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 403,
    );
    await assert.rejects(
      () => attachmentService.getAttachmentDownload(actorWithReadPermission, attachment.id),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
  }
});
test("signatário: rota e download de artefato de outro tenant → 404", async () => {
  await withServer(async (baseUrl) => {
    const h = headers("tenant_admin");
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories/${randomUUID()}`, { method: "PATCH", headers: h, body: JSON.stringify({ status: "ACTIVE" }) })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${randomUUID()}/download`, { headers: h })).status, 404);
  });
});
test("selo: download de artefato de outro órgão/org → 404", async () => {
  await withServer(async (baseUrl) => {
    const h = headers("tenant_admin");
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals/${randomUUID()}`, { method: "PATCH", headers: h, body: JSON.stringify({ status: "ACTIVE" }) })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${randomUUID()}/download`, { headers: h })).status, 404);
  });
});
test("PATCH /branches/:id aceita letterhead_geometry válida e recusa inválida; novo default 70×70/120×70", async () => {
  await withServer(async (baseUrl) => {
    const h = headers("tenant_admin");
    const created = await fetch(`${baseUrl}/api/v1/branches`, { method: "POST", headers: h, body: JSON.stringify({ name: "Filial sintética", code: `F-${randomUUID().slice(0, 8)}` }) });
    assert.equal(created.status, 201); const body = await created.json() as { data: { id: string; letterheadGeometry: string } };
    assert.equal(body.data.letterheadGeometry, "letterhead_70x70_120x70");
    const valid = await fetch(`${baseUrl}/api/v1/branches/${body.data.id}`, { method: "PATCH", headers: h, body: JSON.stringify({ letterhead_geometry: "letterhead_270x99" }) });
    assert.equal(valid.status, 200);
    const invalid = await fetch(`${baseUrl}/api/v1/branches/${body.data.id}`, { method: "PATCH", headers: h, body: JSON.stringify({ letterhead_geometry: "livre" }) });
    assert.equal(invalid.status, 422);
  });
});

test("upload oficial aceita PNG/JPEG e recusa PDF, texto e SVG antes do storage", async () => {
  const entityId = randomUUID(); const tenantId = randomUUID(); const permission = "authority_credentials:manage" as never;
  const resolver: AttachmentEntityResolver = {
    descriptorFor: () => ({ permRead: permission, permCreate: permission, permUpdate: permission, get: async () => ({ id: entityId }) }),
    entityTypes: () => ["official_signatory_signature"],
  };
  const service = new AttachmentService(new InMemoryAttachmentRepository(), resolver);
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: [permission] } as never;
  for (const mimeType of ["application/pdf", "text/plain", "image/svg+xml"]) {
    await assert.rejects(() => service.createUploadedAttachment(actor, "official_signatory_signature", entityId, { entityType: "official_signatory_signature", entityId, file: { buffer: Buffer.from("x"), originalName: "arquivo", mimeType, sizeBytes: 1 } }), (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 415); assert.equal((error as { reason?: string }).reason, "official_artifact_image_required"); return true;
    });
  }
  await assert.rejects(() => service.createUploadedAttachment(actor, "official_signatory_signature", entityId, { entityType: "official_signatory_signature", entityId, file: { buffer: Buffer.from("não é png"), originalName: "assinatura.png", mimeType: "image/png", sizeBytes: 9 } }), (error: unknown) => {
    assert.notEqual((error as { reason?: string }).reason, "official_artifact_image_required"); return true;
  });
});
