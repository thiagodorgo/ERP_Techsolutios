import type { ExitDocumentEntry } from "../impound/impound.types.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { env } from "../../config/env.js";
import { createLogger } from "../../infra/logging/logger.js";
import {
  createDefaultAttachmentEntityResolver,
  type AttachmentEntityDescriptor,
  type AttachmentEntityResolver,
} from "./attachment-entity-resolver.js";
import {
  assertAttachmentNotRetained,
  ENTRY_INSPECTION_LOGO_RETENTION,
  EXIT_DOCUMENT_LOGO_RETENTION,
  InMemoryAttachmentRepository,
  RECEIPT_LOGO_RETENTION,
  type AttachmentRepository,
} from "./attachment.repository.js";
import { readChecklistStorageConfig } from "../checklists/storage/checklist-storage.factory.js";
import { UploadGateError, uploadGateStatus, verifyUploadContent } from "../evidence/upload-gate.js";
import {
  deleteStoredAttachmentFile,
  resolveAttachmentDownload,
  saveAttachmentFile,
  type AttachmentDownload,
  type AttachmentUpload,
} from "./attachment.storage.js";
import type { Attachment, AttachmentActorContext } from "./attachment.types.js";
import {
  AttachmentError,
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  CUSTODY_DOCUMENT_TYPES,
  FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE,
  USER_TERM_IDENTITY_DOCUMENT_TYPES,
  USER_TERM_IDENTITY_ENTITY_TYPE,
  USER_PROFILE_PHOTO_ENTITY_TYPE,
  OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE,
  OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE,
  isCustodyDocumentType,
  isUserTermIdentityDocumentType,
} from "./attachment.types.js";
import { parseRequiredEntityType, parseRequiredUuid } from "./attachment.validators.js";

const logger = createLogger();

/** A pessoa e a organização da sessão: a foto de perfil só existe para esse par. */
export type OwnProfilePhotoScope = { readonly tenantId: string; readonly userId: string };

// Tipo privado, servido só por suas próprias portas autenticadas.
const AUTHORITY_REMOVAL_PHOTO_ENTITY_TYPE = "authority_removal_photo";
const PROFILE_PHOTO_MIME_TYPES = ["image/jpeg", "image/png"] as const;
const PRINTED_LOGO_RETENTION_KEYS = [
  ENTRY_INSPECTION_LOGO_RETENTION,
  RECEIPT_LOGO_RETENTION,
  ...Object.values(EXIT_DOCUMENT_LOGO_RETENTION),
];

export class AttachmentService {
  constructor(
    private readonly repository: AttachmentRepository,
    private readonly resolver: AttachmentEntityResolver,
  ) {}

  async listAttachments(
    actor: AttachmentActorContext,
    entityTypeRaw: string,
    entityIdRaw: string,
  ): Promise<readonly Attachment[]> {
    const entityType = parseRequiredEntityType(entityTypeRaw);
    const entityId = parseRequiredUuid(entityIdRaw, "entityId");
    const descriptor = this.requireDescriptor(entityType);
    this.requireReadPermissions(actor, descriptor);
    await this.assertOwnership(actor, descriptor, entityId);
    return this.repository.listAttachments(actor.tenantId, entityType, entityId);
  }

  /**
   * RN-ANEXO-07 — upload: SCAN antes de STORE. infected → 422 / failed → 503 (nada persistido, sem
   * blob). Idempotência (RN-ANEXO-06) checada ANTES do scan (não gasta scan/storage num retry já
   * resolvido). RBAC/posse herdadas do resolver (RN-ANEXO-01/03): 422 tipo inválido / 403 sem
   * permissão / 404 posse. Cleanup de órfão: se o insert falha após o store, o blob é removido.
   */
  async createUploadedAttachment(
    actor: AttachmentActorContext,
    entityTypeRaw: string,
    entityIdRaw: string,
    upload: AttachmentUpload,
    // B-LEG-M12-11b — só o logo da filial pede SVG seguro (decisão de código, nunca do env nem da rota genérica).
    options: { readonly allowSafeSvg?: boolean } = {},
  ): Promise<Attachment> {
    const entityType = parseRequiredEntityType(entityTypeRaw);
    const entityId = parseRequiredUuid(entityIdRaw, "entityId");
    const descriptor = this.requireDescriptor(entityType);
    this.requireWritePermissions(actor, descriptor, descriptor.permCreate);
    await this.assertOwnership(actor, descriptor, entityId);
    await this.assertWritable(actor, descriptor, entityId);

    if (entityType === "financial_cash_session" && !upload.file.mimeType.toLowerCase().startsWith("image/")) {
      throw new AttachmentError(415, "ATTACHMENT_UNSUPPORTED_MEDIA_TYPE", "cash_out_image_required", "O comprovante deve ser uma imagem.");
    }
    if (entityType === USER_TERM_IDENTITY_ENTITY_TYPE && !upload.file.mimeType.toLowerCase().startsWith("image/")) {
      throw new AttachmentError(415, "ATTACHMENT_UNSUPPORTED_MEDIA_TYPE", "identity_image_required", "User term identity attachments must be images.");
    }
    if ((entityType === OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE || entityType === OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE) && !isPngOrJpeg(upload.file.mimeType)) {
      throw new AttachmentError(415, "ATTACHMENT_UNSUPPORTED_MEDIA_TYPE", "official_artifact_image_required", "Official letter artifacts must be PNG or JPG images.");
    }
    const publicMetadata = this.buildAttachmentMetadata(entityType, upload);

    // Idempotência TENANT-SCOPED (§6 / RN-ANEXO-06): duplicado ativo com o mesmo client_action_id → 409,
    // ANTES de escanear/armazenar.
    if (upload.clientActionId) {
      const existing = await this.repository.findActiveByClientActionId(actor.tenantId, entityType, entityId, upload.clientActionId);
      if (existing) {
        throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "already_uploaded", "An attachment with this client_action_id already exists for this entity.");
      }
    }

    // B-O6R-07b (Ω6R-SEC-004) — RN-ANEXO-07 continua valendo (scan ANTES do store, malware nunca chega
    // ao storage), mas o scan deixa de ser a única checagem: o GATE ÚNICO faz sniff de assinatura ANTES
    // do scanner e devolve a marca que o `save` exige. Posição preservada: depois do 409 de
    // idempotência e da posse — não se gasta verificação num retry já resolvido.
    const verification = await verifyUploadContent({
      via: "V2",
      buffer: upload.file.buffer,
      declaredMimeType: upload.file.mimeType,
      allowedMimeTypes: readChecklistStorageConfig().allowedMimeTypes,
      allowSafeSvg: options.allowSafeSvg === true,
      scan: {
        tenantId: actor.tenantId,
        evidenceId: entityId,
        clientEvidenceId: upload.clientActionId ?? "",
      },
    }).catch((error: unknown) => {
      throw toAttachmentGateError(error);
    });

    const stored = await saveAttachmentFile({
      tenantId: actor.tenantId,
      entityType,
      entityId,
      upload: upload.file,
      verification,
    });

    try {
      const attachment = await this.repository.createAttachment({
        tenantId: actor.tenantId,
        ...(entityType === FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE ? { actor } : {}),
        entityType,
        entityId,
        fileUrl: stored.fileUrl,
        fileName: stored.fileName,
        extension: stored.extension,
        contentType: stored.contentType,
        sizeBytes: stored.sizeBytes,
        checksumSha256: stored.checksum,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        status: "stored",
        clientActionId: upload.clientActionId,
        metadata: publicMetadata,
        uploadedBy: actor.userId,
        createdBy: actor.userId,
      });
      if (!attachment) {
        throw new AttachmentError(404, "ATTACHMENT_ENTITY_NOT_FOUND", "entity_not_found", "The target entity was not found.");
      }
      return attachment;
    } catch (error) {
      // Cleanup de órfão: o insert falhou após o store → remove o blob.
      await deleteStoredAttachmentFile(stored.storageKey, stored.storageProvider);
      throw error;
    }
  }

  async getAttachmentDownload(
    actor: AttachmentActorContext,
    attachmentIdRaw: string,
    expectedTarget?: Pick<Attachment, "entityType" | "entityId">,
  ): Promise<AttachmentDownload> {
    const attachment = await this.loadOwnedAttachment(
      actor, attachmentIdRaw, (a, descriptor) => this.requireReadPermissions(a, descriptor), expectedTarget,
    );
    // Gate de download (RN-ANEXO-04, forward-compat AV-assíncrono): só 'stored' pode ser baixado.
    if (attachment.status !== "stored") {
      throw new AttachmentError(409, "ATTACHMENT_NOT_READY", "attachment_not_ready", "Attachment is not ready for download.");
    }
    return resolveAttachmentDownload(attachment);
  }

  /** Narrow binary read for the branch logo. Authorization to use this path belongs to BranchService. */
  async getBranchLogoDownload(
    tenantId: string,
    branchId: string,
    attachmentId: string,
    { requirePrintedRetention = false }: { readonly requirePrintedRetention?: boolean } = {},
  ): Promise<AttachmentDownload> {
    const attachment = await this.repository.findById(tenantId, attachmentId);
    if (!attachment) {
      throw new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "attachment_not_found", "Attachment was not found.");
    }
    if (attachment.entityType !== "branch" || attachment.entityId !== branchId) {
      throw new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "attachment_not_found", "Attachment was not found.");
    }
    if (requirePrintedRetention && !PRINTED_LOGO_RETENTION_KEYS.some((key) => attachment.metadata[key] === true)) {
      throw new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "attachment_not_found", "Attachment was not found.");
    }
    if (attachment.status !== "stored") {
      throw new AttachmentError(409, "ATTACHMENT_NOT_READY", "attachment_not_ready", "Attachment is not ready for download.");
    }
    return resolveAttachmentDownload(attachment);
  }

  // B-CONFIGURACOES-USUARIO (F2) — foto de perfil da própria pessoa. Os três métodos só alcançam anexos do tipo
  // `user_profile_photo` cuja posse é a pessoa da sessão: foto de vistoria e qualquer outro anexo ficam fora.

  /** Guarda a foto nova e só então tira as anteriores. Falha ao tirar uma anterior é registrada; a leitura usa a mais nova. */
  async saveOwnProfilePhoto(scope: OwnProfilePhotoScope, file: { readonly buffer: Buffer; readonly mimeType: string }): Promise<void> {
    const upload = {
      buffer: file.buffer,
      mimeType: file.mimeType,
      sizeBytes: file.buffer.length,
      // O nome do arquivo da pessoa não é guardado: ele pode dizer coisas que a foto não diz.
      originalName: file.mimeType === "image/png" ? "foto-de-perfil.png" : "foto-de-perfil.jpg",
    };
    const verification = await verifyUploadContent({
      via: "V2",
      buffer: upload.buffer,
      declaredMimeType: upload.mimeType,
      allowedMimeTypes: PROFILE_PHOTO_MIME_TYPES,
      scan: { tenantId: scope.tenantId, evidenceId: scope.userId, clientEvidenceId: "" },
    }).catch((error: unknown) => {
      throw toAttachmentGateError(error);
    });
    const stored = await saveAttachmentFile({
      tenantId: scope.tenantId,
      entityType: USER_PROFILE_PHOTO_ENTITY_TYPE,
      entityId: scope.userId,
      upload,
      verification,
    });

    let saved: Attachment | undefined;
    try {
      saved = await this.repository.createAttachment({
        tenantId: scope.tenantId,
        entityType: USER_PROFILE_PHOTO_ENTITY_TYPE,
        entityId: scope.userId,
        fileUrl: stored.fileUrl,
        fileName: stored.fileName,
        extension: stored.extension,
        contentType: stored.contentType,
        sizeBytes: stored.sizeBytes,
        checksumSha256: stored.checksum,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        status: "stored",
        metadata: {},
        uploadedBy: scope.userId,
        createdBy: scope.userId,
      });
      if (!saved) throw new AttachmentError(404, "ATTACHMENT_ENTITY_NOT_FOUND", "entity_not_found", "The target entity was not found.");
    } catch (error) {
      await deleteStoredAttachmentFile(stored.storageKey, stored.storageProvider);
      throw error;
    }

    // Só as ANTERIORES à que acabou de entrar: com duas trocas ao mesmo tempo, sobra sempre a mais nova, nunca nenhuma.
    const photos = await this.listOwnProfilePhotos(scope);
    const position = photos.findIndex((photo) => photo.id === saved.id);
    for (const previous of position < 0 ? [] : photos.slice(position + 1)) {
      try {
        await this.discardOwnProfilePhoto(scope, previous);
      } catch (error) {
        logPhotoCleanupFailure("profile_photo.previous_not_removed", previous.id, error);
      }
    }
  }

  async getOwnProfilePhotoDownload(scope: OwnProfilePhotoScope): Promise<AttachmentDownload> {
    const newest = (await this.listOwnProfilePhotos(scope)).find((photo) => photo.status === "stored");
    if (!newest) throw new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "photo_not_found", "Profile photo was not found.");
    return resolveAttachmentDownload(newest);
  }

  /**
   * Tira TODAS as fotos ativas da pessoa, inclusive uma antiga que tenha sobrado. Da mais antiga para a mais nova: se uma
   * falhar no meio, nenhuma foto antiga reaparece no lugar da atual, e o erro sobe. Devolve quantas saíram.
   */
  async removeOwnProfilePhotos(scope: OwnProfilePhotoScope): Promise<number> {
    const photos = await this.listOwnProfilePhotos(scope);
    for (const photo of [...photos].reverse()) await this.discardOwnProfilePhoto(scope, photo);
    return photos.length;
  }

  // Mais nova primeiro, com desempate fixo pelo id.
  private async listOwnProfilePhotos(scope: OwnProfilePhotoScope): Promise<Attachment[]> {
    const photos = await this.repository.listAttachments(scope.tenantId, USER_PROFILE_PHOTO_ENTITY_TYPE, scope.userId);
    return [...photos].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
  }

  // A linha sai primeiro: a partir daí a foto não aparece mais. O arquivo sai em seguida; se o armazenamento falhar, a
  // linha excluída ainda guarda onde ele está e a falha fica registrada, sem trazer a foto de volta. Apagar as versões
  // antigas no armazenamento da nuvem é P-CONFIG-FOTO-VERSOES, decisão do dono.
  private async discardOwnProfilePhoto(scope: OwnProfilePhotoScope, photo: Attachment): Promise<void> {
    const removed = await this.repository.deleteAttachment(scope.tenantId, photo.id);
    if (!removed?.storageKey) return;
    try {
      await deleteStoredAttachmentFile(removed.storageKey, removed.storageProvider === "s3" ? "s3" : "local");
    } catch (error) {
      logPhotoCleanupFailure("profile_photo.file_not_removed", photo.id, error);
    }
  }

  async deleteAttachment(actor: AttachmentActorContext, attachmentIdRaw: string): Promise<Attachment> {
    const attachment = await this.loadOwnedAttachment(actor, attachmentIdRaw, (a, descriptor) => this.requireWritePermissions(a, descriptor, descriptor.permUpdate));
    if (attachment.entityType === FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE) {
      throw new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_manual_document", "Os arquivos da nota lançada à mão são mantidos.");
    }
    // Troca ou remoção desvincula o logo da filial. O anexo retido fica disponível para reimpressão.
    assertAttachmentNotRetained(attachment);
    const descriptor = this.resolver.descriptorFor(attachment.entityType);
    if (descriptor) {
      await this.assertWritable(actor, descriptor, attachment.entityId);
    }
    const removed = await this.repository.deleteAttachment(actor.tenantId, attachment.id);
    if (!removed) {
      throw new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "attachment_not_found", "Attachment was not found.");
    }
    if (removed.storageKey) {
      await deleteStoredAttachmentFile(removed.storageKey, removed.storageProvider === "s3" ? "s3" : "local");
    }
    return removed;
  }

  // Download/delete só têm o id do anexo: carrega (404 se fora do tenant), resolve o descriptor pelo
  // entity_type gravado, confere a posse e só então a RBAC herdada.
  private async loadOwnedAttachment(
    actor: AttachmentActorContext,
    attachmentIdRaw: string,
    authorize: (actor: AttachmentActorContext, descriptor: AttachmentEntityDescriptor) => void,
    expectedTarget?: Pick<Attachment, "entityType" | "entityId">,
  ): Promise<Attachment> {
    const attachmentId = parseRequiredUuid(attachmentIdRaw, "attachmentId");
    const attachment = await this.repository.findById(actor.tenantId, attachmentId);
    if (!attachment || attachment.entityType === AUTHORITY_REMOVAL_PHOTO_ENTITY_TYPE || (expectedTarget &&
      (attachment.entityType !== expectedTarget.entityType || attachment.entityId !== expectedTarget.entityId))) {
      throw this.attachmentNotFound();
    }
    const descriptor = this.resolver.descriptorFor(attachment.entityType);
    if (!descriptor) {
      // Integridade: row gravada com um entity_type fora da allow-list vigente.
      throw new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "attachment_not_found", "Attachment was not found.");
    }
    if (!(await descriptor.get(actor, attachment.entityId))) throw this.attachmentNotFound(); // posse antes da chave: fora do alcance = ausente
    authorize(actor, descriptor);
    return attachment;
  }

  private attachmentNotFound(): AttachmentError {
    return new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "attachment_not_found", "Attachment was not found.");
  }

  // B-LEG-M02-07 — metadados do documento de custódia: nome (description) + tipo (documentType, enum aditivo).
  // documentType é metadado SÓ de custody_document; valor fora do enum é recusado (422) — nunca gravado. Para outras entidades o campo é ignorado (mesmo padrão de stage/position).
  private buildAttachmentMetadata(entityType: string, upload: AttachmentUpload): Record<string, unknown> {
    const metadata: Record<string, unknown> = {};
    if (upload.description && entityType !== FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE) {
      metadata.description = upload.description;
    }
    if (upload.documentType && entityType === CUSTODY_DOCUMENT_ENTITY_TYPE) {
      if (!isCustodyDocumentType(upload.documentType)) {
        throw new AttachmentError(422, "ATTACHMENT_INVALID", "invalid_document_type", `document_type must be one of: ${CUSTODY_DOCUMENT_TYPES.join(", ")}.`);
      }
      metadata.documentType = upload.documentType;
    }
    if (entityType === USER_TERM_IDENTITY_ENTITY_TYPE) {
      if (!upload.documentType || !isUserTermIdentityDocumentType(upload.documentType)) {
        throw new AttachmentError(
          422,
          "ATTACHMENT_INVALID",
          "invalid_document_type",
          `document_type must be one of: ${USER_TERM_IDENTITY_DOCUMENT_TYPES.join(", ")}.`,
        );
      }
      metadata.documentType = upload.documentType;
    }
    return metadata;
  }
  // Saída do veículo: quem a registra escolhe o documento DESTA passagem sem ganhar a leitura de documento pessoal.
  // Só nome, tipo, data e remetente de ofício/mandado guardado; o conteúdo segue sob a guarda dupla. A permissão e o
  // recorte de pátio são conferidos por quem chama (leitura da ficha).
  async listExitDocuments(tenantId: string, processId: string): Promise<readonly ExitDocumentEntry[]> {
    // A MESMA régua da gravação (storedCustodyDocumentWhere/acceptedCustodyDocuments): guardado, desta passagem,
    // vivo, do tipo ofício/mandado e ainda não usado por liberação não revogada. Nunca oferece o que a gravação recusa.
    const documents = await this.repository.listStoredCustodyDocuments(tenantId, processId, ["oficio", "mandado"]);
    return documents.map(({ id, documentType, uploadedAt, uploadedBy, fileName }): ExitDocumentEntry => ({ id, documentType: documentType as "oficio" | "mandado", fileName, uploadedAt, uploadedBy }));
  }

  // O ato de saída JÁ consumado referencia o documento que o sustentou; resolvê-lo não pode excluir o usado (esse
  // próprio ato o usou). Aqui a régua é só guardado, desta passagem e do tipo ofício/mandado — sem o "não usado".
  async resolveExitDocument(tenantId: string, processId: string, documentId: string): Promise<ExitDocumentEntry | undefined> {
    const attachment = await this.repository.findById(tenantId, documentId);
    if (!attachment || attachment.entityType !== CUSTODY_DOCUMENT_ENTITY_TYPE || attachment.entityId !== processId || attachment.status !== "stored") return undefined;
    const documentType = attachment.metadata?.documentType;
    if (documentType !== "oficio" && documentType !== "mandado") return undefined;
    return { id: attachment.id, documentType, fileName: attachment.fileName, uploadedAt: attachment.uploadedAt, uploadedBy: attachment.uploadedBy };
  }

  private requireDescriptor(entityType: string): AttachmentEntityDescriptor {
    const descriptor = entityType === AUTHORITY_REMOVAL_PHOTO_ENTITY_TYPE ? undefined : this.resolver.descriptorFor(entityType);
    if (!descriptor) {
      throw new AttachmentError(422, "ATTACHMENT_INVALID", "invalid_entity_type", "entityType is not a supported attachment target.");
    }
    return descriptor;
  }

  private requirePermission(actor: AttachmentActorContext, permission: Permission): void {
    if (!actor.permissions.includes(permission)) {
      throw new AttachmentError(403, "ATTACHMENT_FORBIDDEN", "forbidden", "You do not have permission to manage attachments for this entity.");
    }
  }

  // Conjunção de leitura (listar/baixar): exige permRead E cada permissão adicional do descriptor.
  // Nunca `some`/OR: a falta de qualquer chave → 403.
  private requireReadPermissions(actor: AttachmentActorContext, descriptor: AttachmentEntityDescriptor): void {
    this.requirePermission(actor, descriptor.permRead);
    for (const permission of descriptor.additionalReadPermissions ?? []) {
      this.requirePermission(actor, permission);
    }
  }

  // Conjunção de escrita (enviar/apagar): a chave da ação E cada permissão adicional do descriptor.
  private requireWritePermissions(actor: AttachmentActorContext, descriptor: AttachmentEntityDescriptor, action: Permission): void {
    this.requirePermission(actor, action);
    for (const permission of descriptor.additionalWritePermissions ?? []) this.requirePermission(actor, permission);
  }

  private async assertOwnership(
    actor: AttachmentActorContext,
    descriptor: AttachmentEntityDescriptor,
    entityId: string,
  ): Promise<void> {
    const entity = await descriptor.get(actor, entityId);
    if (!entity) {
      throw new AttachmentError(404, "ATTACHMENT_ENTITY_NOT_FOUND", "entity_not_found", "The target entity was not found.");
    }
  }

  private async assertWritable(
    actor: AttachmentActorContext,
    descriptor: AttachmentEntityDescriptor,
    entityId: string,
  ): Promise<void> {
    if (descriptor.assertWritable) {
      await descriptor.assertWritable(actor, entityId);
    }
  }
}

// Só o id do anexo e o tipo do erro: a mensagem do armazenamento pode trazer caminho ou chave.
function logPhotoCleanupFailure(event: string, attachmentId: string, error: unknown): void {
  logger.error({ event, attachmentId, errorName: error instanceof Error ? error.name : "unknown" }, "profile photo cleanup failed");
}

function isPngOrJpeg(mimeType: string): boolean {
  return mimeType.toLowerCase() === "image/png" || mimeType.toLowerCase() === "image/jpeg";
}

const memoryRepository = new InMemoryAttachmentRepository(async (mutation) => {
  const { getMemoryReleaseRepositoryForTests } = await import("../release/release.service.js");
  await getMemoryReleaseRepositoryForTests().syncCustodyDocumentRequirementForTests(mutation);
});
let defaultServicePromise: Promise<AttachmentService> | undefined;

export function createMemoryAttachmentService(resolver: AttachmentEntityResolver = createDefaultAttachmentEntityResolver()): AttachmentService {
  return new AttachmentService(memoryRepository, resolver);
}

export function getMemoryAttachmentRepositoryForTests(): InMemoryAttachmentRepository {
  return memoryRepository;
}

export async function createDefaultAttachmentService(): Promise<AttachmentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryAttachmentService();
  }
  defaultServicePromise ??= createPrismaAttachmentService();
  return defaultServicePromise;
}

export function resetAttachmentRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaAttachmentService(): Promise<AttachmentService> {
  const { createPrismaAttachmentRepository } = await import("./attachment-prisma.repository.js");
  const repository = await createPrismaAttachmentRepository();
  return new AttachmentService(repository, createDefaultAttachmentEntityResolver());
}

/**
 * B-O6R-07b — traduz a recusa NEUTRA do gate para a família de código DESTA via (plano §4). Os códigos
 * 422/503 já existiam e ficam idênticos (contrato vigente, afirmado por `attachments-crud.test.ts`); o
 * 415 é a família nova do sniff, com o `reason` dizendo QUAL das três recusas de conteúdo ocorreu.
 */
export function toAttachmentGateError(error: unknown): unknown {
  if (!(error instanceof UploadGateError)) return error;
  const status = uploadGateStatus(error.kind);
  if (status === 422) {
    return new AttachmentError(422, "ATTACHMENT_REJECTED", "evidence_rejected", "Attachment failed the malware scan.");
  }
  if (status === 503) {
    return new AttachmentError(503, "ATTACHMENT_SCAN_UNAVAILABLE", "scan_unavailable", "Attachment scanner is unavailable; retry later.");
  }
  return new AttachmentError(415, "ATTACHMENT_UNSUPPORTED_MEDIA_TYPE", error.kind, error.detail);
}
