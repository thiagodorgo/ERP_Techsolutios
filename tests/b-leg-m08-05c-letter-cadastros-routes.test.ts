import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
import { app } from "../src/app.js";
import { signAccessToken } from "../src/modules/auth/index.js";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import { resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { resetAttachmentScannerForTests } from "../src/modules/attachments/attachment.storage.js";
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
import { PNG_BYTES } from "./helpers/upload-fixtures.js";
import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

function headers(role: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-roles": role };
}

function actorHeaders(role: string, tenantId: string, userId: string, json = true): Record<string, string> {
  return { ...(json ? { "content-type": "application/json" } : {}), "x-tenant-id": tenantId, "x-user-id": userId, "x-roles": role };
}

async function attachmentHeaders(role: "operator" | "manager" | "tenant_admin", tenantId: string, userId: string) {
  const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: `${role}@example.test`, roles: [role] });
  return { authorization: `Bearer ${token}` };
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
test("T-P09 projeta o e-mail somente para quem pode editar a linha", async (t) => {
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const tenantId = randomUUID();
  const branchId = randomUUID();
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, branchId, name: "Pátio sintético", address: "Local sintético", timezone: "UTC",
  });
  const actors = [
    { description: "leitor de toda a organização", role: "operator", scopeType: "ORGANIZATION", resourceId: null, patch: [403, 403] },
    { description: "editor da filial", role: "manager", scopeType: "BRANCH", resourceId: branchId, patch: [200, 404] },
    { description: "editor com alcance somente no pátio", role: "manager", scopeType: "YARD", resourceId: yard.id, patch: [404, 404] },
    { description: "editor de toda a organização", role: "manager", scopeType: "ORGANIZATION", resourceId: null, patch: [200, 200] },
  ] as const;
  const scopeStore = getMemoryUserAccessScopeStoreForTests();
  const requests = await Promise.all(actors.map(async ({ role, scopeType, resourceId }) => {
    const userId = randomUUID();
    await scopeStore.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType, resourceId }] });
    return actorHeaders(role, tenantId, userId);
  }));

  await withServer(async (baseUrl) => {
    const url = `${baseUrl}/api/v1/letter-cadastros/auctioneers`;
    const fullEditor = requests[3];
    const fixture = { name: "Leiloeiro da filial", branch_id: branchId, registration_number: "REG-P09", email: "filial@example.test" };
    const created = await fetch(url, { method: "POST", headers: fullEditor, body: JSON.stringify(fixture) });
    assert.equal(created.status, 201);
    const { data: local } = await created.json() as { data: { id: string; email: string; name: string } };
    assert.equal(local.email, fixture.email);
    // Leiloeiro sem filial só existe como registro anterior aos critérios de cadastro: nasce pelo repositório.
    const legacy = await getMemoryLetterCadastrosRepositoryForTests().createAuctioneer({
      tenantId, actorUserId: randomUUID(), branchId: null, name: "Leiloeiro global", registrationNumber: null,
      email: "global@example.test", status: "ACTIVE",
    });
    const auctioneers = [local, { id: legacy.id, email: "global@example.test", name: legacy.name }];

    for (const [index, actor] of actors.entries()) {
      await t.test(actor.description, async () => {
        const headers = requests[index];
        const listed = await fetch(url, { headers });
        assert.equal(listed.status, 200);
        const { data } = await listed.json() as { data: { id: string; email?: string }[] };
        assert.deepEqual(data.map((row) => row.id).sort(), auctioneers.map((row) => row.id).sort());

        const patchStatuses = await Promise.all(auctioneers.map(async ({ id, name }) => {
          const patched = await fetch(`${url}/${id}`, { method: "PATCH", headers, body: JSON.stringify({ name }) });
          await patched.json();
          return patched.status;
        }));
        assert.deepEqual(patchStatuses, actor.patch);
        for (const [rowIndex, auctioneer] of auctioneers.entries()) {
          const row = data.find(({ id }) => id === auctioneer.id);
          assert.ok(row, auctioneer.name);
          const canPatch = patchStatuses[rowIndex] === 200;
          assert.equal(Object.hasOwn(row, "email"), canPatch, `${auctioneer.name}: PATCH ${patchStatuses[rowIndex]}`);
          if (canPatch) assert.equal(row.email, auctioneer.email);
        }
      });
    }
  });
});

test("T-05C-15 matriz 403 das rotas 05C e dos anexos: papel sem a permissão → 403; autorizado passa", async () => {
  resetLetterCadastrosRuntimeForTests();
  resetAttachmentRuntimeForTests();
  resetAttachmentEntityResolverForTests();
  resetAttachmentScannerForTests();
  await withServer(async (baseUrl) => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    const operator = actorHeaders("operator", tenantId, userId);
    const manager = actorHeaders("manager", tenantId, userId);
    const tenantAdmin = actorHeaders("tenant_admin", tenantId, userId);
    const support = actorHeaders("support", tenantId, userId);
    const [operatorSession, managerSession, adminSession] = await Promise.all([
      attachmentHeaders("operator", tenantId, userId),
      attachmentHeaders("manager", tenantId, userId),
      attachmentHeaders("tenant_admin", tenantId, userId),
    ]);
    const branchId = randomUUID();
    const { id: authorityUnitId } = await getMemoryAuthorityUnitRepository().create({
      tenantId, kind: "ORGAO", name: "Unidade da matriz", parentUnitId: null, defaultYardId: null, createdBy: userId,
    });

    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers`, { headers: support })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers`, { headers: operator })).status, 200);
    const auctioneerPayload = { name: "Leiloeiro da matriz", branch_id: branchId, registration_number: "REG-05C" };
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers`, { method: "POST", headers: operator, body: JSON.stringify(auctioneerPayload) })).status, 403);
    const auctioneerCreated = await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers`, { method: "POST", headers: manager, body: JSON.stringify(auctioneerPayload) });
    assert.equal(auctioneerCreated.status, 201);
    const auctioneerId = (await auctioneerCreated.json() as { data: { id: string } }).data.id;
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers/${auctioneerId}`, { method: "PATCH", headers: operator, body: JSON.stringify({ name: "Negado" }) })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers/${auctioneerId}`, { method: "PATCH", headers: manager, body: JSON.stringify({ name: "Atualizado" }) })).status, 200);
    const assignment = { auction_edict_id: randomUUID(), official_auctioneer_id: auctioneerId };
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers/assignments/by-edict`, { method: "PUT", headers: operator, body: JSON.stringify(assignment) })).status, 403);
    assert.notEqual((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers/assignments/by-edict`, { method: "PUT", headers: manager, body: JSON.stringify(assignment) })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers/${auctioneerId}`, { method: "DELETE", headers: operator })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/auctioneers/${auctioneerId}`, { method: "DELETE", headers: manager })).status, 200);

    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories`, { headers: manager })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories`, { headers: tenantAdmin })).status, 200);
    const signatoryPayload = { branch_id: branchId, authority_unit_id: authorityUnitId, signatory_role: "AUTHORITY", full_name: "Signatário da matriz", position: "Autoridade", valid_from: "2026-01-01T00:00:00.000Z", valid_until: "2027-12-31T23:59:59.999Z" };
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories`, { method: "POST", headers: manager, body: JSON.stringify(signatoryPayload) })).status, 403);
    const signatoryCreated = await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories`, { method: "POST", headers: tenantAdmin, body: JSON.stringify(signatoryPayload) });
    assert.equal(signatoryCreated.status, 201);
    const signatoryId = (await signatoryCreated.json() as { data: { id: string } }).data.id;
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories/${signatoryId}`, { method: "PATCH", headers: manager, body: JSON.stringify({ full_name: "Negado" }) })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories/${signatoryId}`, { method: "PATCH", headers: tenantAdmin, body: JSON.stringify({ full_name: "Atualizado" }) })).status, 200);

    const signatureForm = () => {
      const form = new FormData();
      form.set("entity_type", "official_signatory_signature");
      form.set("entity_id", signatoryId);
      form.set("file", new Blob([new Uint8Array(PNG_BYTES)], { type: "image/png" }), "assinatura.png");
      return form;
    };
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", headers: managerSession, body: signatureForm() })).status, 403);
    const signatureUpload = await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", headers: adminSession, body: signatureForm() });
    assert.equal(signatureUpload.status, 201);
    const signatureAttachmentId = (await signatureUpload.json() as { data: { id: string } }).data.id;
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${signatureAttachmentId}/download`, { headers: operatorSession })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${signatureAttachmentId}/download`, { headers: managerSession })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories/${signatoryId}`, { method: "DELETE", headers: manager })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/signatories/${signatoryId}`, { method: "DELETE", headers: tenantAdmin })).status, 200);

    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals`, { headers: support })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals`, { headers: operator })).status, 200);
    const sealPayload = { branch_id: branchId, authority_unit_id: authorityUnitId, role_title: "Autoridade", authorized_from: "2026-01-01T00:00:00.000Z" };
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals`, { method: "POST", headers: operator, body: JSON.stringify(sealPayload) })).status, 403);
    const sealCreated = await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals`, { method: "POST", headers: manager, body: JSON.stringify(sealPayload) });
    assert.equal(sealCreated.status, 201);
    const sealId = (await sealCreated.json() as { data: { id: string } }).data.id;
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals/${sealId}`, { method: "PATCH", headers: operator, body: JSON.stringify({ status: "ACTIVE" }) })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals/${sealId}`, { method: "PATCH", headers: manager, body: JSON.stringify({ status: "ACTIVE" }) })).status, 200);
    const sealForm = () => {
      const form = new FormData();
      form.set("entity_type", "official_authority_seal");
      form.set("entity_id", sealId);
      form.set("file", new Blob([new Uint8Array(PNG_BYTES)], { type: "image/png" }), "selo.png");
      return form;
    };
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", headers: operatorSession, body: sealForm() })).status, 403);
    const sealUpload = await fetch(`${baseUrl}/api/v1/attachments`, { method: "POST", headers: managerSession, body: sealForm() });
    assert.equal(sealUpload.status, 201);
    const sealAttachmentId = (await sealUpload.json() as { data: { id: string } }).data.id;
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${sealAttachmentId}/download`, { headers: operatorSession })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${sealAttachmentId}/download`, { headers: managerSession })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals/${sealId}`, { method: "DELETE", headers: operator })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals/${sealId}`, { method: "DELETE", headers: manager })).status, 200);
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
    // A entidade deste anexo está fora do alcance: a posse vem antes da chave, e a resposta é a do anexo ausente.
    await assert.rejects(
      () => attachmentService.getAttachmentDownload(actorWithoutPermission, attachment.id),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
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
    const session = await attachmentHeaders("tenant_admin", h["x-tenant-id"]!, h["x-user-id"]!);
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${randomUUID()}/download`, { headers: session })).status, 404);
  });
});
test("selo: download de artefato de outro órgão/org → 404", async () => {
  await withServer(async (baseUrl) => {
    const h = headers("tenant_admin");
    assert.equal((await fetch(`${baseUrl}/api/v1/letter-cadastros/authority-seals/${randomUUID()}`, { method: "PATCH", headers: h, body: JSON.stringify({ status: "ACTIVE" }) })).status, 404);
    const session = await attachmentHeaders("tenant_admin", h["x-tenant-id"]!, h["x-user-id"]!);
    assert.equal((await fetch(`${baseUrl}/api/v1/attachments/${randomUUID()}/download`, { headers: session })).status, 404);
  });
});
test("PATCH /branches/:id aceita letterhead_geometry válida e recusa inválida; novo default 70×70/120×70", async () => {
  await withServer(async (baseUrl) => {
    const h = headers("tenant_admin");
    const created = await fetch(`${baseUrl}/api/v1/branches`, { method: "POST", headers: h, body: JSON.stringify({ ...FILIAL_COMPLETA, name: "Filial sintética", code: `F-${randomUUID().slice(0, 8)}` }) });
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
