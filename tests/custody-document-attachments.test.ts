import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { JPEG_BYTES, MZ_BYTES, PDF_BYTES, PDF_WITH_LEADING_GARBAGE, uploadFile } from "./helpers/upload-fixtures.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

// B-LEG-M02-07 — documentos do veículo anexados à custódia (entity_type `custody_document`).
// Cobre: resolver de entidade (posse = ImpoundProcess tenant-scoped), upload verificado por conteúdo
// (JPEG/PDF pelos bytes; offset-0 estrito do PDF), leitura sob impound:read, isolamento cross-tenant,
// metadados tipo/nome/data no DTO e DTO sem chaves internas (§2.8).

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

function bareProcess(tenantId: string, id: string): ImpoundProcess {
  const now = new Date();
  return {
    id,
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal",
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function actor(tenantId: string, permissions: readonly string[] = ["impound:read", "impound:create", "impound:update", "legacy_archive:read_people"]) {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions } as never;
}

async function setup(tenantId: string, processId: string) {
  const [resolverMod, serviceMod, impoundMod, storageMod, dtoMod, typesMod] = await Promise.all([
    import("../src/modules/attachments/attachment-entity-resolver.js"),
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/attachments/attachment.storage.js"),
    import("../src/modules/attachments/attachment.dto.js"),
    import("../src/modules/attachments/attachment.types.js"),
  ]);

  storageMod.resetAttachmentScannerForTests();
  impoundMod.resetImpoundRuntimeForTests();
  resolverMod.resetAttachmentEntityResolverForTests();
  serviceMod.resetAttachmentRuntimeForTests();

  const impoundRepo = impoundMod.getMemoryImpoundRepositoryForTests();
  impoundRepo.seedProcessForTests(bareProcess(tenantId, processId));

  const resolver = resolverMod.createDefaultAttachmentEntityResolver();
  const service = await serviceMod.createDefaultAttachmentService();

  return {
    service,
    resolver,
    impoundMod,
    storageMod,
    toDto: dtoMod.toAttachmentDto,
    CUSTODY_DOCUMENT_ENTITY_TYPE: typesMod.CUSTODY_DOCUMENT_ENTITY_TYPE as string,
  };
}

const upload = (entityId: string, over: Record<string, unknown> = {}) => ({
  entityType: "custody_document",
  entityId,
  file: uploadFile(JPEG_BYTES, "trv.jpg", "image/jpeg"),
  ...over,
});

test("resolver: custody_document tem permissões herdadas e posse tenant-scoped", async () => {
  const tenant = randomUUID();
  const owned = randomUUID();
  const s = await setup(tenant, owned);
  try {
    const descriptor = s.resolver.descriptorFor(s.CUSTODY_DOCUMENT_ENTITY_TYPE);
    assert.ok(descriptor, "descriptorFor(custody_document) deve existir");
    assert.equal(descriptor!.permRead, "impound:read");
    assert.equal(descriptor!.permCreate, "impound:create");
    assert.equal(descriptor!.permUpdate, "impound:update");
    assert.deepEqual(descriptor!.additionalReadPermissions, ["legacy_archive:read_people"], "custody_document exige a segunda guarda de leitura de pessoas (impound:read + legacy_archive:read_people)");
    assert.ok(s.resolver.entityTypes().includes(s.CUSTODY_DOCUMENT_ENTITY_TYPE));

    assert.deepEqual(await descriptor!.get(actor(tenant), owned), { id: owned });
    assert.equal(await descriptor!.get(actor(tenant), randomUUID()), undefined, "processo fora da organização → undefined (404)");
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-010: upload de imagem de documento com nome e tipo fica armazenado e listável", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const ctx = actor(tenant);
    const created = await s.service.createUploadedAttachment(ctx, "custody_document", entity, upload(entity, {
      description: "Termo de Recolhimento",
      documentType: "trv",
    }));
    assert.equal(created.status, "stored");
    assert.equal(created.contentType, "image/jpeg");
    assert.equal(created.entityType, "custody_document");

    const list = await s.service.listAttachments(ctx, "custody_document", entity);
    assert.equal(list.length, 1);
    const dto = s.toDto(list[0]!) as Record<string, unknown>;
    assert.equal(dto.name, "Termo de Recolhimento");
    assert.equal(dto.documentType, "trv");
    assert.ok(dto.uploadedAt, "data presente no DTO");
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: PDF verificado pelos bytes e servido como application/pdf", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const ctx = actor(tenant);
    const created = await s.service.createUploadedAttachment(ctx, "custody_document", entity, {
      entityType: "custody_document",
      entityId: entity,
      description: "Ofício",
      documentType: "oficio",
      file: uploadFile(PDF_BYTES, "oficio.pdf", "application/pdf"),
    });
    assert.equal(created.contentType, "application/pdf");

    const download = await s.service.getAttachmentDownload(ctx, created.id);
    assert.equal(download.mimeType, "application/pdf");
    assert.ok(download.body);
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-010/011: bytes sem assinatura reconhecida são recusados (415), nada gravado", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const ctx = actor(tenant);
    await assert.rejects(
      () => s.service.createUploadedAttachment(ctx, "custody_document", entity, {
        entityType: "custody_document",
        entityId: entity,
        file: uploadFile(MZ_BYTES, "evil.pdf", "application/pdf"),
      }),
      (e: unknown) => (e as { statusCode?: number }).statusCode === 415,
    );
    assert.equal((await s.service.listAttachments(ctx, "custody_document", entity)).length, 0);
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: PDF com assinatura deslocada é recusado (offset 0 estrito)", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const ctx = actor(tenant);
    await assert.rejects(
      () => s.service.createUploadedAttachment(ctx, "custody_document", entity, {
        entityType: "custody_document",
        entityId: entity,
        file: uploadFile(PDF_WITH_LEADING_GARBAGE, "poly.pdf", "application/pdf"),
      }),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 415 && (e as { reason?: string }).reason === "content_unrecognized",
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: tipo declarado divergente dos bytes é recusado (content_type_mismatch)", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const ctx = actor(tenant);
    await assert.rejects(
      () => s.service.createUploadedAttachment(ctx, "custody_document", entity, {
        entityType: "custody_document",
        entityId: entity,
        file: uploadFile(PDF_BYTES, "oficio.png", "image/png"),
      }),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 415 && (e as { reason?: string }).reason === "content_type_mismatch",
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: leitura exige impound:read (403 sem a permissão da custódia)", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const writer = actor(tenant);
    const created = await s.service.createUploadedAttachment(writer, "custody_document", entity, upload(entity));

    await assert.rejects(
      () => s.service.getAttachmentDownload(actor(tenant, []), created.id),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 403 && (e as { reason?: string }).reason === "forbidden",
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: listar documento pessoal exige impound:read E legacy_archive:read_people (403 com só impound:read)", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const writer = actor(tenant);
    await s.service.createUploadedAttachment(writer, "custody_document", entity, upload(entity));

    await assert.rejects(
      () => s.service.listAttachments(actor(tenant, ["impound:read"]), "custody_document", entity),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 403 && (e as { reason?: string }).reason === "forbidden",
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: baixar documento pessoal exige impound:read E legacy_archive:read_people (403 com só impound:read)", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const writer = actor(tenant);
    const created = await s.service.createUploadedAttachment(writer, "custody_document", entity, upload(entity));

    await assert.rejects(
      () => s.service.getAttachmentDownload(actor(tenant, ["impound:read"]), created.id),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 403 && (e as { reason?: string }).reason === "forbidden",
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: somente legacy_archive:read_people sem impound:read → 403 (listar e baixar)", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const writer = actor(tenant);
    const created = await s.service.createUploadedAttachment(writer, "custody_document", entity, upload(entity));

    const reader = actor(tenant, ["legacy_archive:read_people"]);
    await assert.rejects(
      () => s.service.listAttachments(reader, "custody_document", entity),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 403 && (e as { reason?: string }).reason === "forbidden",
    );
    await assert.rejects(
      () => s.service.getAttachmentDownload(reader, created.id),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 403 && (e as { reason?: string }).reason === "forbidden",
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("vfd-011: anexar e excluir não exigem legacy_archive:read_people (write preservado)", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const writer = actor(tenant, ["impound:create"]);
    const created = await s.service.createUploadedAttachment(writer, "custody_document", entity, upload(entity));
    assert.equal(created.status, "stored");

    const remover = actor(tenant, ["impound:update"]);
    const removed = await s.service.deleteAttachment(remover, created.id);
    assert.equal(removed.id, created.id);
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("isolamento: listar e baixar documento de outra organização → 404", async () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const entityA = randomUUID();
  const s = await setup(tenantA, entityA);
  try {
    const ctxA = actor(tenantA);
    const created = await s.service.createUploadedAttachment(ctxA, "custody_document", entityA, upload(entityA));

    await assert.rejects(
      () => s.service.listAttachments(actor(tenantB), "custody_document", entityA),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 404 && (e as { reason?: string }).reason === "entity_not_found",
    );
    await assert.rejects(
      () => s.service.getAttachmentDownload(actor(tenantB), created.id),
      (e: unknown) => (e as { statusCode?: number }).statusCode === 404,
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("§2.8: DTO expõe nome/tipo/data e NÃO vaza chaves internas", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const created = await s.service.createUploadedAttachment(actor(tenant), "custody_document", entity, upload(entity, { description: "CRLV", documentType: "crlv" }));
    assert.ok(created.storageKey, "interno: storageKey existe no domínio");
    const dto = s.toDto(created) as Record<string, unknown>;
    for (const forbidden of ["storageKey", "checksumSha256", "fileUrl", "storageProvider", "tenant_id", "tenantId", "bucket", "path"]) {
      assert.equal(forbidden in dto, false, `DTO NÃO pode expor ${forbidden}`);
    }
    assert.equal(dto.name, "CRLV");
    assert.equal(dto.documentType, "crlv");
    assert.ok(dto.uploadedAt);
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});

test("documentType inválido para custody_document → 422", async () => {
  const tenant = randomUUID();
  const entity = randomUUID();
  const s = await setup(tenant, entity);
  try {
    const ctx = actor(tenant);
    await assert.rejects(
      () => s.service.createUploadedAttachment(ctx, "custody_document", entity, upload(entity, { documentType: "not_a_type" })),
      (e: unknown) => (e as { statusCode?: number; reason?: string }).statusCode === 422 && (e as { reason?: string }).reason === "invalid_document_type",
    );
  } finally {
    s.impoundMod.resetImpoundRuntimeForTests();
  }
});