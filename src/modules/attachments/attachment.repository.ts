import { randomUUID } from "node:crypto";

import type { Attachment, CreateAttachmentInput, CustodyDocumentType } from "./attachment.types.js";
import type { InMemoryFiscalManualDocumentRepository } from "../fiscal/fiscal-manual-document.repository.js";
import type { InMemoryReleaseRepository } from "../release/release.repository.js";
import {
  AttachmentError,
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE,
  OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE,
  OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE,
  USER_PROFILE_PHOTO_ENTITY_TYPE,
  USER_TERM_IDENTITY_ENTITY_TYPE,
  isCustodyDocumentType,
} from "./attachment.types.js";
import { selectStoredCustodyDocuments, type StoredCustodyDocument } from "../release/custody-document-proof.js";

export const RECEIPT_LOGO_RETENTION = "retainedForManualSettlementReceipt";
export const ENTRY_INSPECTION_LOGO_RETENTION = "retainedForEntryInspectionDocument";
export const EXIT_DOCUMENT_LOGO_RETENTION = {
  TRANSPORT_AUTHORIZATION: "retainedForTransportAuthorization",
  DRIVER_TERM: "retainedForDriverTerm",
  REPAIR_SHOP_TERM: "retainedForRepairShopTerm",
  EXIT_INSPECTION_TERM: "retainedForExitInspectionDocument",
} as const;

export type EntryInspectionAttachment = {
  readonly id: string;
  readonly entityId: string;
  readonly entityType: "branch" | typeof USER_TERM_IDENTITY_ENTITY_TYPE;
};

export type BranchDocumentLogoRetention =
  | typeof ENTRY_INSPECTION_LOGO_RETENTION
  | (typeof EXIT_DOCUMENT_LOGO_RETENTION)[keyof typeof EXIT_DOCUMENT_LOGO_RETENTION];

function attachmentRetentionError(attachment: Attachment): AttachmentError | undefined {
  if (attachment.metadata[RECEIPT_LOGO_RETENTION] === true) {
    return new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_receipt", "Attachment is retained by a settlement receipt and cannot be deleted.");
  }
  if (attachment.metadata[ENTRY_INSPECTION_LOGO_RETENTION] === true) {
    return new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_entry_inspection", "Attachment is retained by an entry inspection document and cannot be deleted.");
  }
  if (attachment.metadata[EXIT_DOCUMENT_LOGO_RETENTION.TRANSPORT_AUTHORIZATION] === true ||
      attachment.metadata[EXIT_DOCUMENT_LOGO_RETENTION.DRIVER_TERM] === true ||
      attachment.metadata[EXIT_DOCUMENT_LOGO_RETENTION.REPAIR_SHOP_TERM] === true ||
      attachment.metadata[EXIT_DOCUMENT_LOGO_RETENTION.EXIT_INSPECTION_TERM] === true) {
    return new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_exit_document", "O logo está guardado em um termo de saída e não pode ser excluído.");
  }
}

export function assertAttachmentNotRetained(attachment: Attachment): void {
  const error = attachmentRetentionError(attachment);
  if (error) throw error;
}

export function attachmentHasRetentionMark(attachment: Attachment): boolean {
  return attachmentRetentionError(attachment) !== undefined;
}

export function assertNoAttachmentReference(reason: string | null): void {
  if (reason === null) return;
  if (reason === "attachment_reference_rule_missing") {
    throw new AttachmentError(503, "ATTACHMENT_PURGE_UNAVAILABLE", reason, "A exclusão de arquivos está indisponível no momento.");
  }
  if (reason === "attachment_supports_release") throw attachmentSupportsRelease();
  if (reason === "attachment_retained_by_cash_out") {
    throw new AttachmentError(409, "ATTACHMENT_RETAINED", reason, "Comprovante vinculado a uma saída não pode ser apagado.");
  }
  throw new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_reference", "O arquivo está vinculado a um registro e não pode ser apagado.");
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

export type PendingAttachmentPurge = Pick<Attachment, "id" | "entityType" | "storageKey" | "storageProvider"> & {
  readonly purgeRequestedAt: Date;
};

export interface AttachmentPurgeRepository {
  listPendingPurges(tenantId: string, limit: number, afterId?: string): Promise<readonly PendingAttachmentPurge[]>;
  claimPendingPurge(tenantId: string, attachmentId: string, purgeRequestedAt: Date): Promise<boolean>;
  finalizePurgeAfterObjectRemoval(tenantId: string, attachmentId: string, purgeRequestedAt: Date): Promise<void>;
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
    includePending?: boolean,
  ): Promise<Attachment | undefined>;
  requestPurge(tenantId: string, attachmentId: string): Promise<Attachment | undefined>;
  reset?(): void;
}

export class InMemoryAttachmentRepository implements AttachmentRepository, AttachmentPurgeRepository {
  private readonly attachments = new Map<string, Attachment>();
  private readonly startedPurges = new Set<string>();

  constructor(
    private readonly onCustodyDocumentMutation?: CustodyDocumentMutationHandler,
    private readonly resolveManualDocuments = async (): Promise<InMemoryFiscalManualDocumentRepository> => {
      const { getMemoryFiscalManualDocumentRepository } = await import("../fiscal/fiscal-manual-document.service.js");
      return getMemoryFiscalManualDocumentRepository();
    },
    private readonly resolveReleases = async (): Promise<InMemoryReleaseRepository> => {
      const { getMemoryReleaseRepositoryForTests } = await import("../release/release.service.js");
      return getMemoryReleaseRepositoryForTests();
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
      [...this.attachments.values()].some((a) => a.tenantId === input.tenantId && a.entityType === input.entityType &&
        a.entityId === input.entityId && a.clientActionId === input.clientActionId && !a.deletedAt)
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
      .filter((a) => a.tenantId === tenantId && a.entityType === entityType && a.entityId === entityId && !a.deletedAt && !a.purgeRequestedAt);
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
    return attachment && attachment.tenantId === tenantId && !attachment.deletedAt && !attachment.purgeRequestedAt ? attachment : undefined;
  }

  async findActiveByClientActionId(
    tenantId: string,
    entityType: string,
    entityId: string,
    clientActionId: string,
    includePending = false,
  ): Promise<Attachment | undefined> {
    return [...this.attachments.values()].find(
      (a) =>
        a.tenantId === tenantId &&
        a.entityType === entityType &&
        a.entityId === entityId &&
        a.clientActionId === clientActionId &&
        !a.deletedAt && (includePending || !a.purgeRequestedAt),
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
    if (!current || current.tenantId !== tenantId || current.deletedAt || current.purgeRequestedAt || current.status !== "stored"
      || current.entityType !== "branch" || current.entityId !== branchId) return false;
    this.attachments.set(current.id, { ...current, metadata: { ...current.metadata, [key]: true } });
    return true;
  }

  markRetainedForEntryInspection(tenantId: string, references: readonly EntryInspectionAttachment[]): boolean {
    const attachments: Attachment[] = [];
    for (const { id, entityId, entityType } of references) {
      const current = this.attachments.get(id);
      if (!current || current.tenantId !== tenantId || current.deletedAt || current.purgeRequestedAt || current.status !== "stored"
          || current.entityType !== entityType || current.entityId !== entityId) return false;
      attachments.push(current);
    }
    for (const current of attachments) {
      this.attachments.set(current.id, { ...current, metadata: { ...current.metadata, [ENTRY_INSPECTION_LOGO_RETENTION]: true } });
    }
    return true;
  }

  async requestPurge(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    const current = this.attachments.get(attachmentId);
    if (!current || current.tenantId !== tenantId || current.deletedAt || current.purgeRequestedAt ||
        current.entityType === FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE) return undefined;
    assertAttachmentNotRetained(current);
    assertNoAttachmentReference(await this.findLiveReference(current, this.onCustodyDocumentMutation !== undefined));
    if (this.attachments.get(attachmentId) !== current) return undefined;
    const marked = { ...current, purgeRequestedAt: new Date() };
    this.attachments.set(marked.id, marked);
    try {
      await this.syncCustodyDocumentMutation(marked);
      if (marked.entityType === CUSTODY_DOCUMENT_ENTITY_TYPE) {
        assertNoAttachmentReference(await this.findLiveReference(marked));
      }
    } catch (error) {
      this.attachments.set(current.id, current);
      throw error;
    }
    return marked;
  }

  async listPendingPurges(tenantId: string, limit: number, afterId?: string): Promise<readonly PendingAttachmentPurge[]> {
    return [...this.attachments.values()]
      .flatMap((attachment) => {
        const { purgeRequestedAt } = attachment;
        return attachment.tenantId === tenantId && purgeRequestedAt && !attachment.deletedAt &&
          attachment.entityType !== FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE && (!afterId || attachment.id > afterId)
          ? [{ ...attachment, purgeRequestedAt }]
          : [];
      })
      .sort((left, right) => left.id.localeCompare(right.id))
      .slice(0, limit);
  }

  async claimPendingPurge(tenantId: string, attachmentId: string, purgeRequestedAt: Date): Promise<boolean> {
    const current = this.attachments.get(attachmentId);
    if (current?.tenantId !== tenantId || current.entityType === FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE ||
        current.deletedAt || current.purgeRequestedAt?.getTime() !== purgeRequestedAt.getTime()) return false;
    const reference = await this.findLiveReference(current);
    if (this.attachments.get(attachmentId) !== current) return false;
    if (reference || attachmentHasRetentionMark(current)) {
      if (!this.startedPurges.has(attachmentId)) {
        this.attachments.set(attachmentId, { ...current, purgeRequestedAt: undefined });
      }
      return false;
    }
    this.startedPurges.add(attachmentId);
    return true;
  }

  async finalizePurgeAfterObjectRemoval(tenantId: string, attachmentId: string, purgeRequestedAt: Date): Promise<void> {
    const current = this.attachments.get(attachmentId);
    if (current?.tenantId === tenantId && current.entityType !== FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE &&
        !current.deletedAt && current.purgeRequestedAt?.getTime() === purgeRequestedAt.getTime() &&
        this.startedPurges.has(attachmentId)) {
      this.attachments.set(current.id, { ...current, deletedAt: new Date(), purgeRequestedAt: undefined });
      this.startedPurges.delete(attachmentId);
    }
  }

  reset(): void {
    this.attachments.clear();
    this.startedPurges.clear();
  }

  private async findLiveReference(attachment: Attachment, recalculate = false): Promise<string | null> {
    const { id, tenantId, entityId, entityType, metadata } = attachment;
    const retained = "attachment_retained_by_reference";
    const isCustodyDocument = entityType === CUSTODY_DOCUMENT_ENTITY_TYPE;
    const releases = await this.resolveReleases();
    if (isCustodyDocument && releases.documentsInUse(tenantId).has(id)) return "attachment_supports_release";
    const { documentType } = metadata;
    const recalculateType =
      isCustodyDocument && recalculate && typeof documentType === "string" && isCustodyDocumentType(documentType)
        ? documentType
        : undefined;
    if (releases.hasRetainedRequirementAttachment(attachment, recalculateType)) return retained;

    if (entityType === "impound_presentation" || entityType === "process_notification") {
      const { getMemoryNotificationRepositoryForTests } = await import("../impound/impound.notifications.service.js");
      const notices = getMemoryNotificationRepositoryForTests();
      if (entityType === "process_notification") {
        const notice = await notices.findNotificationById(tenantId, entityId);
        return notice?.issueProofId === id ? retained : null;
      }
      const { getMemoryPresentationRepositoryForTests } = await import("../impound/impound.presentation.service.js");
      const presentation = await getMemoryPresentationRepositoryForTests().findProofSubject(tenantId, entityId);
      if (presentation?.closureProofId === id) return retained;
      const notice = presentation?.notificationId ? await notices.findNotificationById(tenantId, presentation.notificationId) : undefined;
      return notice?.issueProofId === id ? retained : null;
    }
    if (entityType === "branch") {
      const { getMemoryBranchRepositoryForTests } = await import("../branches/branch.service.js");
      const branch = await getMemoryBranchRepositoryForTests().findById(tenantId, entityId);
      return branch?.logoAttachmentId === id ? retained : null;
    }
    if (entityType === OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE || entityType === OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE) {
      const { getMemoryLetterCadastrosRepositoryForTests } = await import("../letter-cadastros/letter-cadastros.service.js");
      const records = getMemoryLetterCadastrosRepositoryForTests();
      const record = entityType === OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE
        ? await records.findSignatory(tenantId, entityId) : await records.findSeal(tenantId, entityId);
      return record?.attachmentId === id ? retained : null;
    }
    if (isCustodyDocument) {
      const { getMemoryImpoundRepositoryForTests } = await import("../impound/impound.service.js");
      if (getMemoryImpoundRepositoryForTests().exitDocumentsInUse(tenantId).has(id)) return "attachment_supports_release";
    }
    return null;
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
          !candidate.deletedAt && !candidate.purgeRequestedAt &&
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
