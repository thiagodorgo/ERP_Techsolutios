import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import type { Attachment, AttachmentStatus, CreateAttachmentInput } from "./attachment.types.js";
import { findManualFiscalAttachmentTarget, lockProcess as lockManualFiscalProcess } from "../fiscal/fiscal-manual-document-prisma.repository.js";
import { PrismaFiscalYardAuthorizer, type FiscalYardAuthorizer } from "../fiscal/fiscal.service.js";
import { AttachmentError } from "./attachment.types.js";
import {
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE,
  USER_PROFILE_PHOTO_ENTITY_TYPE,
  isCustodyDocumentType,
  type CustodyDocumentType,
} from "./attachment.types.js";
import {
  assertAttachmentNotRetained,
  ENTRY_INSPECTION_LOGO_RETENTION,
  EXIT_DOCUMENT_LOGO_RETENTION,
  type BranchDocumentLogoRetention,
  RECEIPT_LOGO_RETENTION,
  assertManualFiscalAttachmentCapacity,
  assertManualFiscalAttachmentStatus,
  attachmentSupportsRelease,
  profilePhotoAttachmentInput,
  type AttachmentRepository,
  type AttachmentPurgeRepository,
  type PendingAttachmentPurge,
  type ProfilePhotoFile,
} from "./attachment.repository.js";
import {
  acceptedCustodyDocumentsWithName,
  custodyDocumentListSelect,
  storedCustodyDocumentWhere,
  type StoredCustodyDocument,
} from "../release/custody-document-proof.js";
import { syncCustodyDocumentReleaseRequirements } from "../release/release-document-requirements.prisma.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaAttachmentRepository implements AttachmentRepository {
  constructor(
    private readonly client: Prisma.TransactionClient,
    private readonly fiscalYards?: Pick<FiscalYardAuthorizer, "assertAccess">,
  ) {}

  async createAttachment(input: CreateAttachmentInput): Promise<Attachment | undefined> {
    try {
      // A verificação anterior ao upload não basta: o fechamento usa a mesma trava da sessão.
      if (input.entityType === "financial_cash_session") {
        const sessions = await this.client.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM financial_cash_sessions
           WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.entityId}::uuid AND status = 'open'
           FOR UPDATE
        `;
        if (sessions.length !== 1) {
          throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "cash_session_closed", "O caixa está fechado.");
        }
      }
      if (input.entityType === FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE && !await this.lockManualFiscalAttachmentTarget(input)) {
        return undefined;
      }
      const custodyDocumentType = readCustodyDocumentType(input.entityType, input.metadata);
      if (custodyDocumentType) {
        await lockCustodyProcess(this.client, input.tenantId, input.entityId);
      }
      const record = await this.client.attachment.create({
        data: {
          tenant_id: input.tenantId,
          entity_type: input.entityType,
          entity_id: input.entityId,
          file_url: input.fileUrl,
          file_name: input.fileName ?? null,
          extension: input.extension ?? null,
          content_type: input.contentType ?? null,
          size_bytes: input.sizeBytes ?? null,
          checksum_sha256: input.checksumSha256 ?? null,
          storage_provider: input.storageProvider ?? null,
          storage_key: input.storageKey ?? null,
          status: input.status ?? "stored",
          client_action_id: input.clientActionId ?? null,
          metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
          uploaded_by: input.uploadedBy ?? null,
          created_by: input.createdBy ?? null,
        },
      });
      if (custodyDocumentType) {
        await syncCustodyDocumentReleaseRequirements(this.client, {
          tenantId: input.tenantId,
          processId: input.entityId,
          documentTypes: [custodyDocumentType],
        });
      }
      return mapRecord(record);
    } catch (error) {
      // P2002 no índice único parcial de idempotência (tenant, entity_type, entity_id, client_action_id) → 409.
      if (isPrismaError(error, "P2002")) {
        throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "already_uploaded", "An attachment with this client_action_id already exists for this entity.");
      }
      throw error;
    }
  }

  async mutateOwnProfilePhoto(tenantId: string, userId: string, replacement?: ProfilePhotoFile): Promise<readonly Attachment[]> {
    // A leitura em READ COMMITTED, depois da trava, vê a foto confirmada por quem tinha a trava antes.
    await acquireNamedLockExclusive(this.client, `account_profile_photo:${tenantId}:${userId}`);
    const previous = await this.listAttachments(tenantId, USER_PROFILE_PHOTO_ENTITY_TYPE, userId);

    if (replacement) {
      const saved = await this.createAttachment(profilePhotoAttachmentInput(tenantId, userId, replacement));
      if (!saved) throw new AttachmentError(404, "ATTACHMENT_ENTITY_NOT_FOUND", "entity_not_found", "The target entity was not found.");
    }

    const removed: Attachment[] = [];
    for (const photo of previous) {
      const discarded = await this.deleteAttachment(tenantId, photo.id);
      if (discarded) removed.push(discarded);
    }
    return removed;
  }

  private async lockManualFiscalAttachmentTarget(input: CreateAttachmentInput): Promise<boolean> {
    const { tenantId, entityId, entityType, actor } = input;
    if (!actor || actor.tenantId !== tenantId || !this.fiscalYards) return false;
    const target = await findManualFiscalAttachmentTarget(this.client, tenantId, entityId);
    if (!target) return false;
    const process = await lockManualFiscalProcess(this.client, tenantId, target.processId);
    if (!process?.yardId) return false;
    try {
      await this.fiscalYards.assertAccess(actor, process.yardId, this.client);
    } catch (error) {
      if (error instanceof Error && "statusCode" in error && error.statusCode === 403) return false;
      throw error;
    }
    // Outra anexação e a anulação esperam a mesma linha até o insert confirmar.
    const [note] = await this.client.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM fiscal_manual_documents
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${target.processId}::uuid AND id = ${entityId}::uuid
      FOR UPDATE
    `;
    if (!note) return false;
    assertManualFiscalAttachmentStatus(note.status);
    const count = await this.client.attachment.count({
      where: { tenant_id: tenantId, entity_type: entityType, entity_id: entityId, deleted_at: null, purge_requested_at: null },
    });
    assertManualFiscalAttachmentCapacity(count);
    return true;
  }

  async listAttachments(tenantId: string, entityType: string, entityId: string): Promise<Attachment[]> {
    const items = await this.client.attachment.findMany({
      where: { tenant_id: tenantId, entity_type: entityType, entity_id: entityId, deleted_at: null, purge_requested_at: null },
      orderBy: [{ created_at: "desc" }],
    });
    return items.map(mapRecord);
  }

  async listStoredCustodyDocuments(tenantId: string, processId: string, types: readonly CustodyDocumentType[]): Promise<readonly StoredCustodyDocument[]> {
    const rows = await this.client.attachment.findMany({
      where: { ...storedCustodyDocumentWhere({ tenantId, processId, types }), purge_requested_at: null },
      select: custodyDocumentListSelect,
    });
    return acceptedCustodyDocumentsWithName(rows, { types });
  }

  async findById(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    const record = await this.client.attachment.findFirst({
      where: { tenant_id: tenantId, id: attachmentId, deleted_at: null, purge_requested_at: null },
    });
    return record ? mapRecord(record) : undefined;
  }

  async findActiveByClientActionId(
    tenantId: string,
    entityType: string,
    entityId: string,
    clientActionId: string,
    includePending = false,
  ): Promise<Attachment | undefined> {
    const record = await this.client.attachment.findFirst({
      where: {
        tenant_id: tenantId,
        entity_type: entityType,
        entity_id: entityId,
        client_action_id: clientActionId,
        deleted_at: null,
        ...(includePending ? {} : { purge_requested_at: null }),
      },
    });
    return record ? mapRecord(record) : undefined;
  }

  // B-LEG-M03-04b (F2b) — marca de retenção do logo congelado no recibo, por PK e NA transação do chamador.
  // MERGE de chave (`metadata || jsonb`): description/documentType e demais chaves ficam intactos. Só anexo vivo e
  // armazenado é retido; 0 linha ⇒ false (o recibo sai sem logo). Sem varredura de receipt_snapshot.
  markRetainedForManualSettlementReceipt(tenantId: string, attachmentId: string): Promise<boolean> {
    return this.markPrintedLogoRetained(tenantId, attachmentId, RECEIPT_LOGO_RETENTION);
  }

  markRetainedForBranchDocument(tenantId: string, branchId: string, attachmentId: string, key: BranchDocumentLogoRetention): Promise<boolean> {
    return this.markPrintedLogoRetained(tenantId, attachmentId, key,
      Prisma.sql`AND entity_type = 'branch' AND entity_id = ${branchId}::uuid`);
  }

  private async markPrintedLogoRetained(
    tenantId: string,
    attachmentId: string,
    key: typeof RECEIPT_LOGO_RETENTION | BranchDocumentLogoRetention,
    target = Prisma.empty,
  ): Promise<boolean> {
    const updated = await this.client.$executeRaw`
      UPDATE attachments
         SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(${key}::text, true)
       WHERE tenant_id = ${tenantId}::uuid AND id = ${attachmentId}::uuid AND deleted_at IS NULL AND purge_requested_at IS NULL AND status = 'stored'
             ${target}`;
    return updated === 1;
  }

  // A substituição de foto de perfil tem seu próprio fluxo e só retira a foto da conta.
  private async deleteAttachment(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    const current = await this.findById(tenantId, attachmentId);
    if (current?.entityType !== USER_PROFILE_PHOTO_ENTITY_TYPE) return undefined;
    assertAttachmentNotRetained(current);
    const deletedAt = new Date();
    const result = await this.client.attachment.updateMany({
      where: { tenant_id: tenantId, id: attachmentId, deleted_at: null, purge_requested_at: null },
      data: { deleted_at: deletedAt },
    });
    return result.count === 1 ? { ...current, deletedAt } : undefined;
  }

  async requestPurge(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    let current = await this.findById(tenantId, attachmentId);
    if (!current || current.entityType === FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE) return undefined;
    if (current.entityType === "financial_cash_session") {
      // A saída tranca a mesma linha antes de vinculá-la. Verificar o vínculo depois da trava
      // impede que descarte e pagamento confirmem juntos com o comprovante apagado.
      const locked = await this.client.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM attachments WHERE tenant_id = ${tenantId}::uuid AND id = ${attachmentId}::uuid
          AND deleted_at IS NULL AND purge_requested_at IS NULL FOR UPDATE
      `;
      if (locked.length !== 1) return undefined;
      const linked = await this.client.cashOutRequest.findFirst({
        where: { tenant_id: tenantId, receipt_id: attachmentId }, select: { id: true },
      });
      if (linked) {
        throw new AttachmentError(409, "ATTACHMENT_RETAINED", "attachment_retained_by_cash_out", "Comprovante vinculado a uma saída não pode ser apagado.");
      }
    }
    const custodyDocumentType = readCustodyDocumentType(current.entityType, current.metadata);
    if (custodyDocumentType) {
      await lockCustodyProcess(this.client, tenantId, current.entityId);
      current = await this.findById(tenantId, attachmentId);
      if (!current) return undefined;
      const undone = await this.client.releaseInternalApprovalUndo.findFirst({
        where: { tenant_id: tenantId, document_id: attachmentId },
        select: { id: true },
      });
      if (undone) throw attachmentSupportsRelease(); // HISTORY_KEEPS_ITS_DOCUMENT
      // Autorizar trava o mesmo processo: ou a autorização já confirmou e aparece aqui, ou ela espera e não acha o documento.
      const supported = await this.client.impoundRelease.findFirst({
        where: { tenant_id: tenantId, authority_document_id: attachmentId, status: { not: "REVOKED" } },
        select: { id: true },
      });
      if (supported) throw attachmentSupportsRelease(); // RELEASE_KEEPS_ITS_DOCUMENT
      const exited = await this.client.processExit.findFirst({
        where: { tenant_id: tenantId, authorization_document_id: attachmentId },
        select: { id: true },
      });
      if (exited) throw attachmentSupportsRelease(); // EXIT_KEEPS_ITS_DOCUMENT
      const transferred = await this.client.yardTransfer.findFirst({
        where: { tenant_id: tenantId, authorization_document_id: attachmentId },
        select: { id: true },
      });
      if (transferred) throw attachmentSupportsRelease(); // TRANSFER_KEEPS_ITS_DOCUMENT
      const judicialExit = await this.client.processExit.findFirst({
        where: { tenant_id: tenantId, order_document_id: attachmentId },
        select: { id: true },
      });
      if (judicialExit) throw attachmentSupportsRelease(); // JUDICIAL_EXIT_KEEPS_ITS_MANDADO
    }
    // A marca oculta o anexo, mas conserva a linha e os bytes para a varredura após o commit.
    const purgeRequestedAt = new Date();
    // A marca pode ter sido gravada após o serviço ler o anexo. O UPDATE decide junto com a exclusão,
    // na mesma linha que a emissão trava ao marcar o logo, antes de o chamador poder apagar o blob.
    const removed = await this.client.$executeRaw`
      UPDATE attachments SET purge_requested_at = ${purgeRequestedAt}
      WHERE tenant_id = ${tenantId}::uuid AND id = ${attachmentId}::uuid AND deleted_at IS NULL AND purge_requested_at IS NULL
        AND entity_type <> ${FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE}
        AND (metadata -> ${RECEIPT_LOGO_RETENTION}::text) IS DISTINCT FROM 'true'::jsonb
        AND (metadata -> ${ENTRY_INSPECTION_LOGO_RETENTION}::text) IS DISTINCT FROM 'true'::jsonb
        AND (metadata -> ${EXIT_DOCUMENT_LOGO_RETENTION.DRIVER_TERM}::text) IS DISTINCT FROM 'true'::jsonb
        AND (metadata -> ${EXIT_DOCUMENT_LOGO_RETENTION.REPAIR_SHOP_TERM}::text) IS DISTINCT FROM 'true'::jsonb`;
    if (removed !== 1) {
      const remaining = await this.findById(tenantId, attachmentId);
      if (remaining) assertAttachmentNotRetained(remaining);
      return undefined;
    }
    if (custodyDocumentType) {
      await syncCustodyDocumentReleaseRequirements(this.client, {
        tenantId,
        processId: current.entityId,
        documentTypes: [custodyDocumentType],
      });
    }
    return { ...current, purgeRequestedAt };
  }
}

export class RlsPrismaAttachmentRepository implements AttachmentRepository, AttachmentPurgeRepository {
  private readonly fiscalYards: PrismaFiscalYardAuthorizer;

  constructor(private readonly prismaClient: PrismaClient) {
    this.fiscalYards = new PrismaFiscalYardAuthorizer(prismaClient);
  }

  createAttachment(input: CreateAttachmentInput): Promise<Attachment | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaAttachmentRepository(tx, this.fiscalYards).createAttachment(input));
  }
  mutateOwnProfilePhoto(tenantId: string, userId: string, replacement?: ProfilePhotoFile): Promise<readonly Attachment[]> {
    return withTenantRls(this.prismaClient, tenantId,
      (tx) => new PrismaAttachmentRepository(tx).mutateOwnProfilePhoto(tenantId, userId, replacement),
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
  listAttachments(tenantId: string, entityType: string, entityId: string): Promise<Attachment[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAttachmentRepository(tx).listAttachments(tenantId, entityType, entityId));
  }
  listStoredCustodyDocuments(tenantId: string, processId: string, types: readonly CustodyDocumentType[]): Promise<readonly StoredCustodyDocument[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAttachmentRepository(tx).listStoredCustodyDocuments(tenantId, processId, types));
  }
  findById(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAttachmentRepository(tx).findById(tenantId, attachmentId));
  }
  findActiveByClientActionId(
    tenantId: string,
    entityType: string,
    entityId: string,
    clientActionId: string,
    includePending = false,
  ): Promise<Attachment | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAttachmentRepository(tx).findActiveByClientActionId(tenantId, entityType, entityId, clientActionId, includePending));
  }
  requestPurge(tenantId: string, attachmentId: string): Promise<Attachment | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAttachmentRepository(tx).requestPurge(tenantId, attachmentId));
  }

  listPendingPurges(tenantId: string, limit: number, afterId?: string): Promise<readonly PendingAttachmentPurge[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.attachment.findMany({
        where: {
          tenant_id: tenantId,
          entity_type: { not: FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE },
          deleted_at: null,
          purge_requested_at: { not: null },
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        orderBy: { id: "asc" },
        take: limit,
        select: { id: true, entity_type: true, storage_key: true, storage_provider: true, purge_requested_at: true },
      });
      return rows.flatMap((row) => row.purge_requested_at ? [{
        id: row.id,
        entityType: row.entity_type,
        storageKey: row.storage_key ?? undefined,
        storageProvider: row.storage_provider ?? undefined,
        purgeRequestedAt: row.purge_requested_at,
      }] : []);
    });
  }

  async finalizePurgeAfterObjectRemoval(tenantId: string, attachmentId: string, purgeRequestedAt: Date): Promise<void> {
    await withTenantRls(this.prismaClient, tenantId, (tx) => tx.attachment.updateMany({
      where: {
        tenant_id: tenantId,
        id: attachmentId,
        entity_type: { not: FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE },
        deleted_at: null,
        purge_requested_at: purgeRequestedAt,
      },
      data: { deleted_at: new Date(), purge_requested_at: null },
    }));
  }
}

export async function createPrismaAttachmentRepository(): Promise<RlsPrismaAttachmentRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaAttachmentRepository(prisma);
}

function mapRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly entity_type: string;
  readonly entity_id: string;
  readonly file_url: string;
  readonly file_name: string | null;
  readonly extension: string | null;
  readonly content_type: string | null;
  readonly size_bytes: number | null;
  readonly checksum_sha256: string | null;
  readonly storage_provider: string | null;
  readonly storage_key: string | null;
  readonly status: string;
  readonly client_action_id: string | null;
  readonly metadata: Prisma.JsonValue;
  readonly uploaded_by: string | null;
  readonly created_by: string | null;
  readonly uploaded_at: Date;
  readonly created_at: Date;
  readonly deleted_at: Date | null;
}): Attachment {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    entityType: record.entity_type,
    entityId: record.entity_id,
    fileUrl: record.file_url,
    fileName: record.file_name ?? undefined,
    extension: record.extension ?? undefined,
    contentType: record.content_type ?? undefined,
    sizeBytes: record.size_bytes ?? undefined,
    checksumSha256: record.checksum_sha256 ?? undefined,
    storageProvider: record.storage_provider ?? undefined,
    storageKey: record.storage_key ?? undefined,
    status: record.status as AttachmentStatus,
    clientActionId: record.client_action_id ?? undefined,
    metadata: (record.metadata as Record<string, unknown> | null) ?? {},
    uploadedBy: record.uploaded_by ?? undefined,
    createdBy: record.created_by ?? undefined,
    uploadedAt: record.uploaded_at,
    createdAt: record.created_at,
    deletedAt: record.deleted_at ?? undefined,
  };
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function readCustodyDocumentType(
  entityType: string,
  metadata: Readonly<Record<string, unknown>> | undefined,
): CustodyDocumentType | undefined {
  if (entityType !== CUSTODY_DOCUMENT_ENTITY_TYPE) return undefined;
  const documentType = metadata?.documentType;
  return typeof documentType === "string" && isCustodyDocumentType(documentType) ? documentType : undefined;
}

async function lockCustodyProcess(
  client: PrismaExecutor,
  tenantId: string,
  processId: string,
): Promise<void> {
  await client.$queryRaw`
    SELECT id
    FROM impound_processes
    WHERE tenant_id = ${tenantId}::uuid
      AND id = ${processId}::uuid
    FOR UPDATE
  `;
}
