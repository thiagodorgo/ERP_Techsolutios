import { randomUUID } from "node:crypto";

import type { Attachment, CreateAttachmentInput, CustodyDocumentType } from "./attachment.types.js";
import type { InMemoryFiscalManualDocumentRepository } from "../fiscal/fiscal-manual-document.repository.js";
import {
  AttachmentError,
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE,
  USER_PROFILE_PHOTO_ENTITY_TYPE,
  USER_TERM_IDENTITY_ENTITY_TYPE,
  isCustodyDocumentType,
} from "./attachment.types.js";
import { selectStoredCustodyDocuments, type StoredCustodyDocument } from "../release/custody-document-proof.js";

export const RECEIPT_LOGO_RETENTION = "retainedForManualSettlementReceipt";
export const ENTRY_INSPECTION_LOGO_RETENTION = "retainedForEntryInspectionDocument";
export const EXIT_DOCUMENT_LOGO_RETENTION = {
  DRIVER_TERM: "retainedForDriverTerm",
  REPAIR_SHOP_TERM: "retainedForRepairShopTerm",
} as const;

export type EntryInspectionAttachment = {
  readonly id: string;
  readonly entityId: string;
  readonly entityType: "branch" | typeof USER_TERM_IDENTITY_ENTITY_TYPE;
};

export type BranchDocumentLogoRetention =
  | typeof ENTRY_INSPECTION_LOGO_RETENTION
  | (typeof EXIT_DOCUMENT_LOGO_RETENTION)[keyof typeof EXIT_DOCUMENT_LOGO_RETENTION];

export function assertAttachmentNotRetained(attachment: Attachment): void {
  if (attachment.metadata[RECEIPT_LOGO_RETENTION] === true) {
    throw new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_receipt", "Attachment is retained by a settlement receipt and cannot be deleted.");
  }
  if (attachment.metadata[ENTRY_INSPECTION_LOGO_RETENTION] === true) {
    throw new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_entry_inspection", "Attachment is retained by an entry inspection document and cannot be deleted.");
  }
  if (attachment.metadata[EXIT_DOCUMENT_LOGO_RETENTION.DRIVER_TERM] === true ||
      attachment.metadata[EXIT_DOCUMENT_LOGO_RETENTION.REPAIR_SHOP_TERM] === true) {
    throw new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_exit_document", "O logo está guardado em um termo de saída e não pode ser excluído.");
  }
}

export type CustodyDocumentMutation = {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: CustodyDocumentType;
  readonly activeDocument?: Attachment;
};

export type CustodyDocumentMutationHandler = (mutation: CustodyDocumentMutation) => Promise<void>;

/** O documento que sustenta uma autorização de saída fica enquanto ela valer. */
export function attachmentSupportsRelease(): AttachmentError {
  return new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_supports_release", "This document supports a release approval and cannot be deleted.");
}

export function assertManualFiscalAttachmentStatus(status: string): void {
  if (status !== "REGISTERED") {
    throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "entity_voided", "A nota anulada não pode receber arquivos.");
  }
}

export function assertManualFiscalAttachmentCapacity(count: number): void {
  if (count >= 4) {
    throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "attachment_limit_reached", "A nota aceita até quatro arquivos.");
  }
}

export type ProfilePhotoFile = Pick<CreateAttachmentInput,
  "fileUrl" | "fileName" | "extension" | "contentType" | "sizeBytes" | "checksumSha256" | "storageProvider" | "storageKey"
>;

export function profilePhotoAttachmentInput(tenantId: string, userId: string, file: ProfilePhotoFile): CreateAttachmentInput {
  return {
    ...file,
    tenantId,
    entityType: USER_PROFILE_PHOTO_ENTITY_TYPE,
    entityId: userId,
    uploadedBy: userId,
    createdBy: userId,
  };
}

export interface AttachmentRepository {
  createAttachment(input: CreateAttachmentInput): Promise<Attachment | undefined>;
  /** Troca ou remove a foto da pessoa e devolve os anexos retirados para limpeza dos blobs. */
  mutateOwnProfilePhoto(tenantId: string, userId: string, replacement?: ProfilePhotoFile): Promise<readonly Attachment[]>;
  listAttachments(tenantId: string, entityType: string, entityId: string): Promise<readonly Attachment[]>;
  /** Documentos de custódia guardados desta passagem, do tipo pedido e ainda não usados — a MESMA régua da gravação. */
  listStoredCustodyDocuments(tenantId: string, processId: string, types: readonly CustodyDocumentType[]): Promise<readonly StoredCustodyDocument[]>;
  findById(tenantId: string, attachmentId: string): Promise<Attachment | undefined>;
  findActiveByClientActionId(
    tenantId: string,
    entityType: string,
    entityId: string,
    clientActionId: string,
  ): Promise<Attachment | undefined>;
  deleteAttachment(tenantId: string, attachmentId: string): Promise<Attachment | undefined>;
  reset?(): void;
}

export class InMemoryAttachmentRepository implements AttachmentRepository {
  private readonly attachments = new Map<string, Attachment>();

  constructor(
    private readonly onCustodyDocumentMutation?: CustodyDocumentMutationHandler,
    private readonly resolveManualDocuments = async (): Promise<InMemoryFiscalManualDocumentRepository> => {
      const { getMemoryFiscalManualDocumentRepository } = await import("../fiscal/fiscal-manual-document.service.js");
      return getMemoryFiscalManualDocumentRepository();
    },
  ) {}

  async createAttachment(input: CreateAttachmentInput): Promise<Attachment | undefined> {
    if (input.entityType !== FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE) return this.insertAttachment(input);
    const notes = await this.resolveManualDocuments();
    return notes.withAttachmentTarget(input.tenantId, input.entityId, async (status) => {
      if (!status) return undefined;
      assertManualFiscalAttachmentStatus(status);
      const files = await this.listAttachments(input.tenantId, input.entityType, input.entityId);
      assertManualFiscalAttachmentCapacity(files.length);
      return this.insertAttachment(input);
    });
  }

  private async insertAttachment(input: CreateAttachmentInput): Promise<Attachment> {
    // Idempotência TENANT-SCOPED (§6 / RN-ANEXO-06): duplicado ativo com o mesmo client_action_id
    // (dentro do par entity_type/entity_id) → 409.
    if (
      input.clientActionId &&
      (await this.findActiveByClientActionId(input.tenantId, input.entityType, input.entityId, input.clientActionId))
    ) {
      throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "already_uploaded", "An attachment with this client_action_id already exists for this entity.");
    }

    const attachment = this.buildAttachment(input);
    this.attachments.set(attachment.id, attachment);
    await this.syncCustodyDocumentMutation(attachment);
    return attachment;
  }

  private buildAttachment(input: CreateAttachmentInput): Attachment {
    const now = new Date();
    return {
      id: randomUUID(),
      tenantId: input.tenantId,
      entityType: input.entityType,
      entityId: input.entityId,
      fileUrl: input.fileUrl,
      fileName: input.fileName,
      extension: input.extension,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      checksumSha256: input.checksumSha256,
      storageProvider: input.storageProvider,
      storageKey: input.storageKey,
      status: input.status ?? "stored",
      clientActionId: input.clientActionId,
      metadata: input.metadata ?? {},
      uploadedBy: input.uploadedBy,
      createdBy: input.createdBy,
      uploadedAt: now,
      createdAt: now,
    };
  }

  async mutateOwnProfilePhoto(tenantId: string, userId: string, replacement?: ProfilePhotoFile): Promise<readonly Attachment[]> {
    const previous = this.activeAttachments(tenantId, USER_PROFILE_PHOTO_ENTITY_TYPE, userId);
    previous.forEach(assertAttachmentNotRetained);
    const next = replacement && this.buildAttachment(profilePhotoAttachmentInput(tenantId, userId, replacement));
    const deletedAt = new Date();
    // Sem await entre as escritas: outros leitores só veem o estado completo.
    for (const photo of previous) {
      this.attachments.set(photo.id, { ...photo, deletedAt });
    }
    if (next) this.attachments.set(next.id, next);
    return previous;
  }

  async listAttachments(tenantId: string, entityType: string, entityId: string): Promise<readonly Attachment[]> {
    return this.activeAttachments(tenantId, entityType, entityId)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }

  private activeAttachments(tenantId: string, entityType: string, entityId: string): Attachment[] {
    return [...this.attachments.values()]
      .filter((a) => a.tenantId === tenantId && a.entityType === entityType && a.entityId === entityId && !a.deletedAt);
  }

  async listStoredCustodyDocuments(tenantId: string, processId: string, types: readonly CustodyDocumentType[]): Promise<readonly StoredCustodyDocument[]> {
    const attachments = await this.listAttachments(tenantId, CUSTODY_DOCUMENT_ENTITY_TYPE, processId);
    // A MESMA régua da gravação em memória (`readApproval`): documento desta passagem, guardado, vivo, do tipo
    // pedido e ainda não usado por uma liberação de pé. O `DocumentsOfStandingApprovals` é o mesmo conjunto.
    const { getMemoryReleaseRepositoryForTests } = await import("../release/release.service.js");
    const usedIds = getMemoryReleaseRepositoryForTests().documentsOfStandingApprovals(tenantId);
    return selectStoredCustodyDocuments(attachments, { tenantId, processId, types }, usedIds);
  }

  async findById(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    const attachment = this.attachments.get(attachmentId);
    return attachment && attachment.tenantId === tenantId && !attachment.deletedAt ? attachment : undefined;
  }

  async findActiveByClientActionId(
    tenantId: string,
    entityType: string,
    entityId: string,
    clientActionId: string,
  ): Promise<Attachment | undefined> {
    return [...this.attachments.values()].find(
      (a) =>
        a.tenantId === tenantId &&
        a.entityType === entityType &&
        a.entityId === entityId &&
        a.clientActionId === clientActionId &&
        !a.deletedAt,
    );
  }

  captureReceiptLogo(tenantId: string, attachmentId: string): () => void {
    const previous = this.attachments.get(attachmentId);
    return () => {
      if (previous?.tenantId === tenantId) this.attachments.set(attachmentId, previous);
    };
  }

  // B-LEG-M03-04b (F2b) — marca de retenção do logo congelado no recibo: MERGE de chave (nunca sobrescreve o
  // metadata inteiro). Só anexo vivo e armazenado é retido; senão false (o recibo sai sem logo).
  async markRetainedForManualSettlementReceipt(tenantId: string, attachmentId: string): Promise<boolean> {
    const current = await this.findById(tenantId, attachmentId);
    if (!current || current.status !== "stored") return false;
    this.attachments.set(current.id, { ...current, metadata: { ...current.metadata, [RECEIPT_LOGO_RETENTION]: true } });
    return true;
  }

  markRetainedForBranchDocument(tenantId: string, branchId: string, attachmentId: string, key: BranchDocumentLogoRetention): boolean {
    const current = this.attachments.get(attachmentId);
    if (!current || current.tenantId !== tenantId || current.deletedAt || current.status !== "stored"
      || current.entityType !== "branch" || current.entityId !== branchId) return false;
    this.attachments.set(current.id, { ...current, metadata: { ...current.metadata, [key]: true } });
    return true;
  }

  markRetainedForEntryInspection(tenantId: string, references: readonly EntryInspectionAttachment[]): boolean {
    const attachments: Attachment[] = [];
    for (const { id, entityId, entityType } of references) {
      const current = this.attachments.get(id);
      if (!current || current.tenantId !== tenantId || current.deletedAt || current.status !== "stored"
          || current.entityType !== entityType || current.entityId !== entityId) return false;
      attachments.push(current);
    }
    for (const current of attachments) {
      this.attachments.set(current.id, { ...current, metadata: { ...current.metadata, [ENTRY_INSPECTION_LOGO_RETENTION]: true } });
    }
    return true;
  }

  async deleteAttachment(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    const current = this.attachments.get(attachmentId);
    if (!current || current.tenantId !== tenantId || current.deletedAt) return undefined;
    assertAttachmentNotRetained(current);
    if (current.entityType === CUSTODY_DOCUMENT_ENTITY_TYPE) {
      const { getMemoryReleaseRepositoryForTests } = await import("../release/release.service.js");
      if (getMemoryReleaseRepositoryForTests().documentsInUse(tenantId).has(current.id)) throw attachmentSupportsRelease();
      const { getMemoryImpoundRepositoryForTests } = await import("../impound/impound.service.js");
      if (getMemoryImpoundRepositoryForTests().exitDocumentsInUse(tenantId).has(current.id)) throw attachmentSupportsRelease();
    }
    // Delete LÓGICO (RN-ANEXO-05): carimba deletedAt; some dos reads.
    const removed: Attachment = { ...current, deletedAt: new Date() };
    this.attachments.set(removed.id, removed);
    await this.syncCustodyDocumentMutation(removed);
    return removed;
  }

  reset(): void {
    this.attachments.clear();
  }

  private async syncCustodyDocumentMutation(attachment: Attachment): Promise<void> {
    if (!this.onCustodyDocumentMutation || attachment.entityType !== CUSTODY_DOCUMENT_ENTITY_TYPE) return;
    const documentType = attachment.metadata.documentType;
    if (typeof documentType !== "string" || !isCustodyDocumentType(documentType)) return;
    const activeDocument = [...this.attachments.values()]
      .filter(
        (candidate) =>
          candidate.tenantId === attachment.tenantId &&
          candidate.entityType === CUSTODY_DOCUMENT_ENTITY_TYPE &&
          candidate.entityId === attachment.entityId &&
          candidate.status === "stored" &&
          !candidate.deletedAt &&
          candidate.metadata.documentType === documentType,
      )
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id))[0];
    await this.onCustodyDocumentMutation({
      tenantId: attachment.tenantId,
      processId: attachment.entityId,
      documentType,
      activeDocument,
    });
  }
}
