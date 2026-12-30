import { readChecklistStorageConfig } from "../checklists/storage/checklist-storage.factory.js";
import { verifyUploadContent } from "../evidence/upload-gate.js";
import type { AntiAbuse, PortalAccessLogRepository, PortalAction, PortalOutcome } from "../portal-shared/index.js";
import { ipHash, sessionRateKey } from "../portal-shared/index.js";
import type { AttachmentRepository } from "../attachments/attachment.repository.js";
import { toAttachmentGateError } from "../attachments/attachment.service.js";
import {
  deleteStoredAttachmentFile,
  resolveAttachmentDownload,
  saveAttachmentFile,
  type AttachmentDownload,
  type AttachmentUpload,
} from "../attachments/attachment.storage.js";
import type { Attachment } from "../attachments/attachment.types.js";
import {
  AttachmentError,
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  CUSTODY_DOCUMENT_TYPES,
  isCustodyDocumentType,
} from "../attachments/attachment.types.js";
import type { AuthorityCredentialConsumptionReader } from "./authority-removal.repository.js";
import type { AuthorityCurrentProcessAccess } from "./authority-portal-read-context.js";
import { resolveAuthoritySession } from "./authority-portal.session.js";
import type { AuthorityCustodyDocumentScopeRepository } from "./authority-custody-document.types.js";

export type AuthorityCustodyDocumentDeps = {
  readonly tenantId: string;
  readonly credentials: AuthorityCredentialConsumptionReader;
  readonly currentProcessAccess: AuthorityCurrentProcessAccess;
  readonly scope: AuthorityCustodyDocumentScopeRepository;
  readonly attachments: AttachmentRepository;
  readonly accessLog: PortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly logSecret: string;
  readonly sessionSecret: string;
  readonly minLatencyMs: number;
  readonly now?: () => number;
};

type RequestContext = { readonly authorization?: string; readonly ip: string; readonly userAgent?: string };
type AuditContext = { readonly credKey: string; readonly ip: string; readonly ua?: string };
type AuthorizedContext = AuditContext & { readonly credentialId: string; readonly authorityUnitId: string | null };

export type AuthorityDocumentResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "not_found" }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" };

export class AuthorityCustodyDocumentService {
  private readonly clock: () => number;

  constructor(private readonly deps: AuthorityCustodyDocumentDeps) {
    this.clock = deps.now ?? (() => Date.now());
  }

  async list(ctx: RequestContext & { readonly processId: string }): Promise<AuthorityDocumentResult<readonly Attachment[]>> {
    const startMs = this.clock();
    const authorized = await this.authorize(ctx, "CUSTODY_DOCUMENT_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    if (!(await this.hasProcessAccess(authorized, ctx.processId))) {
      await this.log("CUSTODY_DOCUMENT_LISTED", "NOT_FOUND", undefined, authorized);
      return this.settle(startMs, { kind: "not_found" });
    }
    const items = await this.deps.attachments.listAttachments(
      this.deps.tenantId,
      CUSTODY_DOCUMENT_ENTITY_TYPE,
      ctx.processId,
    );
    await this.log("CUSTODY_DOCUMENT_LISTED", "AUTHORIZED", ctx.processId, authorized);
    return this.settle(startMs, { kind: "ok", value: items });
  }

  async upload(
    ctx: RequestContext & { readonly processId: string; readonly loadUpload: () => Promise<AttachmentUpload> },
  ): Promise<AuthorityDocumentResult<Attachment>> {
    const startMs = this.clock();
    const authorized = await this.authorize(ctx, "CUSTODY_DOCUMENT_UPLOADED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    if (!(await this.hasProcessAccess(authorized, ctx.processId))) {
      await this.log("CUSTODY_DOCUMENT_UPLOADED", "NOT_FOUND", undefined, authorized);
      return this.settle(startMs, { kind: "not_found" });
    }
    // O multipart só é lido DEPOIS de JWE + credencial ACTIVE + proveniência. Sessão inválida/fora do escopo
    // não consegue fazer o servidor bufferizar nem verificar um arquivo.
    const upload = await ctx.loadUpload();
    if (!upload.documentType || !isCustodyDocumentType(upload.documentType)) {
      throw new AttachmentError(
        422,
        "ATTACHMENT_INVALID",
        "invalid_document_type",
        `document_type must be one of: ${CUSTODY_DOCUMENT_TYPES.join(", ")}.`,
      );
    }
    if (upload.clientActionId) {
      const existing = await this.deps.attachments.findActiveByClientActionId(
        this.deps.tenantId,
        CUSTODY_DOCUMENT_ENTITY_TYPE,
        ctx.processId,
        upload.clientActionId,
      );
      if (existing) {
        throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "already_uploaded", "Document already uploaded.");
      }
    }

    const verification = await verifyUploadContent({
      via: "V2",
      buffer: upload.file.buffer,
      declaredMimeType: upload.file.mimeType,
      allowedMimeTypes: readChecklistStorageConfig().allowedMimeTypes,
      scan: {
        tenantId: this.deps.tenantId,
        evidenceId: ctx.processId,
        clientEvidenceId: upload.clientActionId ?? "",
      },
    }).catch((error: unknown) => {
      throw toAttachmentGateError(error);
    });
    const stored = await saveAttachmentFile({
      tenantId: this.deps.tenantId,
      entityType: CUSTODY_DOCUMENT_ENTITY_TYPE,
      entityId: ctx.processId,
      upload: upload.file,
      verification,
    });
    try {
      const attachment = await this.deps.attachments.createAttachment({
        tenantId: this.deps.tenantId,
        entityType: CUSTODY_DOCUMENT_ENTITY_TYPE,
        entityId: ctx.processId,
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
        metadata: {
          documentType: upload.documentType,
          ...(upload.description ? { description: upload.description } : {}),
          source: "authority_portal",
        },
      });
      if (!attachment) throw new AttachmentError(404, "ATTACHMENT_NOT_FOUND", "not_found", "Document not found.");
      await this.log("CUSTODY_DOCUMENT_UPLOADED", "AUTHORIZED", ctx.processId, authorized);
      return this.settle(startMs, { kind: "ok", value: attachment });
    } catch (error) {
      await deleteStoredAttachmentFile(stored.storageKey, stored.storageProvider);
      throw error;
    }
  }

  async download(
    ctx: RequestContext & { readonly processId: string; readonly attachmentId: string },
  ): Promise<AuthorityDocumentResult<AttachmentDownload>> {
    const startMs = this.clock();
    const authorized = await this.authorize(ctx, "CUSTODY_DOCUMENT_DOWNLOADED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    if (!(await this.hasProcessAccess(authorized, ctx.processId))) {
      await this.log("CUSTODY_DOCUMENT_DOWNLOADED", "NOT_FOUND", undefined, authorized);
      return this.settle(startMs, { kind: "not_found" });
    }
    const attachment = await this.deps.attachments.findById(this.deps.tenantId, ctx.attachmentId);
    if (
      !attachment ||
      attachment.entityType !== CUSTODY_DOCUMENT_ENTITY_TYPE ||
      attachment.entityId !== ctx.processId ||
      attachment.status !== "stored"
    ) {
      await this.log("CUSTODY_DOCUMENT_DOWNLOADED", "NOT_FOUND", undefined, authorized);
      return this.settle(startMs, { kind: "not_found" });
    }
    const file = await resolveAttachmentDownload(attachment);
    await this.log("CUSTODY_DOCUMENT_DOWNLOADED", "AUTHORIZED", ctx.processId, authorized);
    return this.settle(startMs, { kind: "ok", value: file });
  }

  private async hasProcessAccess(authorized: AuthorizedContext, processId: string): Promise<boolean> {
    return await this.deps.currentProcessAccess(processId, authorized.authorityUnitId)
      && this.deps.scope.hasProcessAccess(this.deps.tenantId, authorized.credentialId, processId);
  }

  private async authorize(ctx: RequestContext, action: PortalAction): Promise<AuthorizedContext | { readonly kind: "session_invalid" | "rate_limited" }> {
    const ip = ipHash(this.deps.logSecret, ctx.ip);
    const ua = ctx.userAgent?.slice(0, 200);
    const session = await resolveAuthoritySession(ctx.authorization, this.deps.sessionSecret);
    if (!session) {
      if (this.deps.antiAbuse.checkReadRate("anon", ip, this.clock()).limited) return { kind: "rate_limited" };
      await this.deps.accessLog.append({
        tenantId: this.deps.tenantId,
        portal: "AUTHORITY",
        action,
        outcome: "SESSION_INVALID",
        ipHash: ip,
        userAgent: ua,
        occurredAt: new Date(),
      });
      return { kind: "session_invalid" };
    }
    const credKey = sessionRateKey(this.deps.logSecret, session.credentialId);
    if (this.deps.antiAbuse.checkReadRate(credKey, ip, this.clock()).limited) {
      await this.log(action, "RATE_LIMITED", undefined, { ip, ua, credKey });
      return { kind: "rate_limited" };
    }
    const credential = await this.deps.credentials.findById(this.deps.tenantId, session.credentialId);
    if (!credential || credential.status !== "ACTIVE") {
      await this.log(action, "SESSION_INVALID", undefined, { ip, ua, credKey });
      return { kind: "session_invalid" };
    }
    return { credentialId: session.credentialId, authorityUnitId: credential.authorityUnitId, ip, ua, credKey };
  }

  private async log(action: PortalAction, outcome: PortalOutcome, processId: string | undefined, ctx: AuditContext): Promise<void> {
    await this.deps.accessLog.append({
      tenantId: this.deps.tenantId,
      portal: "AUTHORITY",
      action,
      outcome,
      processId,
      queryFingerprint: ctx.credKey,
      ipHash: ctx.ip,
      userAgent: ctx.ua,
      occurredAt: new Date(),
    });
  }

  private async settle<T>(startMs: number, result: T): Promise<T> {
    const remaining = this.deps.minLatencyMs - (this.clock() - startMs);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    return result;
  }
}
