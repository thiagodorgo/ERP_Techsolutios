import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";

import { toAttachmentDto } from "../src/modules/attachments/attachment.dto.js";
import { createDefaultAttachmentEntityResolver } from "../src/modules/attachments/attachment-entity-resolver.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import {
  USER_TERM_IDENTITY_DOCUMENT_TYPES,
  USER_TERM_IDENTITY_ENTITY_TYPE,
  type Attachment,
  AttachmentError,
} from "../src/modules/attachments/attachment.types.js";
import {
  assertChecklistSignatureAnswer,
  assertChecklistSignatureUpload,
  parseChecklistSignatureAnswer,
} from "../src/modules/checklists/checklist.signature.js";
import { toChecklistAttachmentDto, toChecklistRunAnswerDto, toMobileChecklistTemplateDto } from "../src/modules/checklists/checklist.dto.js";
import { ChecklistError, type ChecklistTemplate, type ChecklistTemplateComponent } from "../src/modules/checklists/checklist.types.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { ImpoundDocumentService } from "../src/modules/impound/impound.document.service.js";
import { InMemoryImpoundDocumentRepository } from "../src/modules/impound/impound.document.repository.js";

const signatureComponent = {
  id: "component-signature",
  type: "signature",
  config: { requireName: true, signatureRole: "tow_operator" },
} as ChecklistTemplateComponent;

test("B-LEG-M02-02: catálogo de pátio identifica assinatura do vistoriador e do responsável", () => {
  const signatures = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.flatMap((definition) =>
    definition.components.filter((component) => component.type === "signature"),
  );
  assert.ok(signatures.some((component) => component.sourceColumn === "vi_assinatura" && component.config.signatureRole === "inspector"));
  assert.ok(
    signatures.some(
      (component) =>
        (component.sourceColumn === "vi_assinatura_responsavel" || component.sourceColumn === "vi_ass_cliente") &&
        component.config.signatureRole === "responsible",
    ),
  );
});

test("B-LEG-M02-02: resposta aceita imagem assinada ou recusa, sempre com nome e papel", () => {
  const signed = JSON.stringify({ status: "signed", role: "tow_operator", name: "Pessoa de Teste", attachmentId: "local-1" });
  const refused = JSON.stringify({ status: "refused", role: "tow_operator", name: "Pessoa de Teste" });
  assert.equal(parseChecklistSignatureAnswer(signed)?.status, "signed");
  assert.equal(parseChecklistSignatureAnswer(refused)?.status, "refused");
  assert.doesNotThrow(() => assertChecklistSignatureAnswer(signatureComponent, signed));
  assert.doesNotThrow(() => assertChecklistSignatureAnswer(signatureComponent, refused));
  for (const invalid of [
    JSON.stringify({ status: "signed", role: "tow_operator", name: "", attachmentId: "local-1" }),
    JSON.stringify({ status: "signed", role: "driver", name: "Pessoa de Teste", attachmentId: "local-1" }),
    JSON.stringify({ status: "refused", role: "tow_operator", name: "Pessoa de Teste", attachmentId: "forbidden" }),
  ]) {
    assert.throws(() => assertChecklistSignatureAnswer(signatureComponent, invalid), ChecklistError);
  }
});

test("B-LEG-M02-02: upload da assinatura exige imagem e metadado coerente; allowlist remove extras", () => {
  const safe = assertChecklistSignatureUpload(signatureComponent, "image/png", {
    signatureStatus: "signed",
    signatureRole: "tow_operator",
    signerName: "  Pessoa de Teste  ",
    storageKey: "must-not-pass",
  });
  assert.deepEqual(safe, { signatureStatus: "signed", signatureRole: "tow_operator", signerName: "Pessoa de Teste" });
  assert.throws(
    () => assertChecklistSignatureUpload(signatureComponent, "application/pdf", safe),
    (error: unknown) => error instanceof ChecklistError && error.statusCode === 415,
  );
  assert.throws(
    () => assertChecklistSignatureUpload(signatureComponent, "image/png", { ...safe, signatureRole: "driver" }),
    (error: unknown) => error instanceof ChecklistError && error.statusCode === 400,
  );
});

test("B-LEG-M02-02: render mobile recebe o papel da assinatura sem termo técnico visível", () => {
  const template = {
    id: "template-1",
    tenantId: "tenant-1",
    name: "Vistoria de entrada",
    type: "vehicle_inspection",
    status: "published",
    version: 1,
    schema: {},
    components: [{ ...signatureComponent, componentKey: "signature", label: "Assinatura do guincheiro", required: true, orderIndex: 1 }],
    updatedAt: new Date("2026-12-04T00:00:00Z"),
  } as ChecklistTemplate;
  const dto = toMobileChecklistTemplateDto(template);
  assert.deepEqual(dto.items[0]?.metadata, { signatureRole: "tow_operator" });
  assert.equal(JSON.stringify(dto).includes("rbac"), false);
});

test("B-LEG-M02-02: assinatura/carteira do usuário exigem gestão para escrita e emissão de termo para leitura", () => {
  const descriptor = createDefaultAttachmentEntityResolver().descriptorFor(USER_TERM_IDENTITY_ENTITY_TYPE);
  assert.ok(descriptor);
  assert.equal(descriptor.permCreate, "users.manage");
  assert.equal(descriptor.permUpdate, "users.manage");
  assert.equal(descriptor.permRead, "release:process");
  assert.equal(descriptor.additionalReadPermissions, undefined);
  assert.deepEqual(USER_TERM_IDENTITY_DOCUMENT_TYPES, ["signature", "functional_card"]);
});

test("B-LEG-M02-02: termo de liberação identifica o agente com assinatura e carteira cadastradas", async () => {
  const repository = new InMemoryImpoundDocumentRepository();
  const service = new ImpoundDocumentService(repository, async () => ({
    name: "Agente de Teste",
    signatureRegistered: true,
    functionalCardRegistered: true,
  }), { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const actor = {
    tenantId: "11111111-1111-4111-8111-111111111111",
    userId: "22222222-2222-4222-8222-222222222222",
    roles: ["operator" as const],
    permissions: ["impound:read" as const, "release:process" as const],
  };
  const processId = "33333333-3333-4333-8333-333333333333";
  repository.registerProcessForTests(actor.tenantId, processId);
  repository.registerCompletedReleaseForTests(actor.tenantId, processId, {
    recipientName: "Pessoa de Teste",
    releasedAt: new Date("2026-12-04T12:00:00.000Z"),
    settledTotal: "0.00",
  });

  const document = await service.createDocument(actor, processId, {
    documentType: "RELEASE_RECEIPT",
    title: "Termo de liberação",
  });

  assert.deepEqual(document.payload.responsibleAgent, {
    name: "Agente de Teste",
    signatureRegistered: true,
    functionalCardRegistered: true,
  });
  assert.equal("storageKey" in document.payload, false);
  assert.equal("checksumSha256" in document.payload, false);
});

test("B-LEG-M02-02: leitura sem papel emissor dá 403 e usuário de outra organização dá 404", async () => {
  const ownerTenant = "11111111-1111-4111-8111-111111111111";
  const userId = "22222222-2222-4222-8222-222222222222";
  const resolver = {
    descriptorFor: (entityType: string) =>
      entityType === USER_TERM_IDENTITY_ENTITY_TYPE
        ? {
            permRead: "release:process" as const,
            permCreate: "users.manage" as const,
            permUpdate: "users.manage" as const,
            get: async (actor: { readonly tenantId: string }, entityId: string) =>
              actor.tenantId === ownerTenant && entityId === userId ? { id: entityId } : undefined,
          }
        : undefined,
    entityTypes: () => [USER_TERM_IDENTITY_ENTITY_TYPE],
  };
  const service = new AttachmentService(new InMemoryAttachmentRepository(), resolver);
  const baseActor = { tenantId: ownerTenant, userId, roles: ["manager" as const] };
  await assert.rejects(
    () => service.listAttachments({ ...baseActor, permissions: ["users.read"] }, USER_TERM_IDENTITY_ENTITY_TYPE, userId),
    (error: unknown) => error instanceof AttachmentError && error.statusCode === 403,
  );
  await assert.rejects(
    () =>
      service.listAttachments(
        { ...baseActor, tenantId: "33333333-3333-4333-8333-333333333333", permissions: ["release:process"] },
        USER_TERM_IDENTITY_ENTITY_TYPE,
        userId,
      ),
    (error: unknown) => error instanceof AttachmentError && error.statusCode === 404,
  );
});

test("B-LEG-M02-02: upload de assinatura do usuário passa pelo gate, grava checksum privado e tipo seguro", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const resolver = {
    descriptorFor: (entityType: string) =>
      entityType === USER_TERM_IDENTITY_ENTITY_TYPE
        ? {
            permRead: "release:process" as const,
            permCreate: "users.manage" as const,
            permUpdate: "users.manage" as const,
            get: async (actor: { readonly tenantId: string }, entityId: string) =>
              actor.tenantId === tenantId && entityId === userId ? { id: entityId } : undefined,
          }
        : undefined,
    entityTypes: () => [USER_TERM_IDENTITY_ENTITY_TYPE],
  };
  const service = new AttachmentService(new InMemoryAttachmentRepository(), resolver);
  const actor = { tenantId, userId, roles: ["manager" as const], permissions: ["users.manage" as const] };
  const created = await service.createUploadedAttachment(actor, USER_TERM_IDENTITY_ENTITY_TYPE, userId, {
    entityType: USER_TERM_IDENTITY_ENTITY_TYPE,
    entityId: userId,
    documentType: "signature",
    file: uploadFile(PNG_BYTES, "assinatura.png", "image/png"),
  });
  try {
    assert.equal(created.status, "stored");
    assert.ok(created.checksumSha256);
    assert.ok(created.storageKey);
    assert.deepEqual(created.metadata, { documentType: "signature" });
    const dto = toAttachmentDto(created);
    assert.equal(dto.documentType, "signature");
    assert.equal(JSON.stringify(dto).includes(created.storageKey!), false);
  } finally {
    await service.deleteAttachment(
      { ...actor, permissions: ["users.manage" as const] },
      created.id,
    );
  }
});

test("B-LEG-M02-02: DTO do documento pessoal não expõe tenant, storage, checksum, path ou bytes", () => {
  const attachment = {
    id: "attachment-1",
    tenantId: "tenant-secret",
    entityType: USER_TERM_IDENTITY_ENTITY_TYPE,
    entityId: "user-1",
    fileUrl: "private://secret",
    fileName: "assinatura.png",
    contentType: "image/png",
    sizeBytes: 128,
    checksumSha256: "secret-checksum",
    storageProvider: "local",
    storageKey: "secret/path",
    status: "stored",
    metadata: { documentType: "signature" },
    uploadedAt: new Date("2026-12-04T00:00:00Z"),
    createdAt: new Date("2026-12-04T00:00:00Z"),
  } as Attachment;
  const serialized = JSON.stringify(toAttachmentDto(attachment));
  for (const forbidden of ["tenant-secret", "private://secret", "secret-checksum", "secret/path", "base64"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.equal(toAttachmentDto(attachment).documentType, "signature");
});

test("B-LEG-M02-02: DTO público da assinatura de vistoria omite tenant e localização privada", () => {
  const date = new Date("2026-12-04T00:00:00Z");
  const answer = toChecklistRunAnswerDto({
    id: "answer-1",
    tenantId: "tenant-secret",
    runId: "run-1",
    componentId: "component-1",
    value: { status: "refused", role: "responsible", name: "Pessoa de Teste" },
    metadata: {},
    createdAt: date,
    updatedAt: date,
  });
  const attachment = toChecklistAttachmentDto({
    id: "attachment-1",
    tenantId: "tenant-secret",
    runId: "run-1",
    componentId: "component-1",
    fileUrl: "private://hidden",
    metadata: {
      signatureStatus: "signed",
      signatureRole: "responsible",
      signerName: "Pessoa de Teste",
      storageProvider: "local",
      storageKey: "hidden/path",
      checksumSha256: "hidden-checksum",
    },
    createdAt: date,
  });
  const serialized = JSON.stringify({ answer, attachment });
  for (const forbidden of ["tenant-secret", "private://hidden", "hidden/path", "hidden-checksum"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.equal(attachment.metadata.signatureRole, "responsible");
});
