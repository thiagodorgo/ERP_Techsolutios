import type { AttachmentUpload } from "../attachments/attachment.storage.js";
import type { AuthorityReleaseApprovalRepository } from "./authority-release-approval.types.js";
import type { PresentationRepository } from "../impound/impound.presentation.repository.js";
import type { ImpoundService } from "../impound/impound.service.js";
import {
  derivePhotoRefKey,
  constantTimeEqual,
  ipHash,
  photoRef,
  sessionRateKey,
  type AntiAbuse,
} from "../portal-shared/index.js";
import { resolveAuthoritySession } from "./authority-portal.session.js";

type CredentialReader = {
  findById(tenantId: string, credentialId: string): Promise<{ readonly status: string } | undefined>;
};

export type AuthorityRepairPhotoUpload = {
  readonly position?: string;
  readonly clientActionId?: string;
  readonly file: AttachmentUpload["file"];
};

export type AuthorityRepairPhotoDeps = {
  readonly tenantId: string;
  readonly credentials: CredentialReader;
  readonly approvals: Pick<AuthorityReleaseApprovalRepository, "findLinkedRelease">;
  readonly presentations: Pick<PresentationRepository, "findById">;
  readonly impound: ImpoundService;
  readonly antiAbuse: AntiAbuse;
  readonly logSecret: string;
  readonly sessionSecret: string;
  readonly minLatencyMs: number;
  readonly now?: () => number;
};

type RequestContext = {
  readonly authorization?: string;
  readonly processId: string;
  readonly presentationId: string;
  readonly ip: string;
  readonly userAgent?: string;
};

export type AuthorityRepairPhotoItem = {
  readonly opaqueRef: string;
  readonly position: string;
  readonly capturedAt: string;
};

export type AuthorityRepairPhotoResult =
  | { readonly kind: "ok"; readonly photos: readonly AuthorityRepairPhotoItem[] }
  | { readonly kind: "created"; readonly photo: AuthorityRepairPhotoItem }
  | { readonly kind: "download"; readonly file: Awaited<ReturnType<ImpoundService["getInspectionPhotoDownload"]>> }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict" };

export class AuthorityRepairPhotoService {
  private readonly clock: () => number;

  constructor(private readonly deps: AuthorityRepairPhotoDeps) {
    this.clock = deps.now ?? (() => Date.now());
  }

  async list(ctx: RequestContext): Promise<AuthorityRepairPhotoResult> {
    const startMs = this.clock();
    const access = await this.authorize(ctx);
    if (typeof access !== "string") return this.settle(startMs, access);
    const linked = await this.linkedPresentation(access, ctx.processId, ctx.presentationId);
    if (!linked) return this.settle(startMs, { kind: "not_found" });
    const photos = await this.deps.impound.listRepairPhotos(this.actor(access), ctx.processId, ctx.presentationId);
    return this.settle(startMs, { kind: "ok", photos: photos.map((photo) => this.toItem(photo, ctx.processId)) });
  }

  async upload(
    ctx: RequestContext & { readonly loadUpload: () => Promise<AuthorityRepairPhotoUpload> },
  ): Promise<AuthorityRepairPhotoResult> {
    const startMs = this.clock();
    const access = await this.authorize(ctx);
    if (typeof access !== "string") return this.settle(startMs, access);
    const linked = await this.linkedPresentation(access, ctx.processId, ctx.presentationId);
    if (!linked) return this.settle(startMs, { kind: "not_found" });
    if (linked.presentedAt || linked.voidedAt) return this.settle(startMs, { kind: "conflict" });
    // O multipart só é lido DEPOIS de JWE + limitador + credencial ACTIVE + proveniência + reapresentação aberta
    // (mesma ordem do upload de documentos de custódia). Sessão inválida, limitada ou fora do escopo não consegue
    // fazer o servidor bufferizar nem verificar um arquivo.
    const upload = await ctx.loadUpload();
    const photo = await this.deps.impound.addInspectionPhoto(this.actor(access), ctx.processId, {
      entityType: "",
      entityId: "",
      stage: "REPAIRS",
      position: upload.position,
      presentationId: ctx.presentationId,
      clientActionId: upload.clientActionId,
      file: upload.file,
    });
    return this.settle(startMs, { kind: "created", photo: this.toItem(photo, ctx.processId) });
  }

  async download(ctx: RequestContext & { readonly opaqueRef: string }): Promise<AuthorityRepairPhotoResult> {
    const startMs = this.clock();
    const access = await this.authorize(ctx);
    if (typeof access !== "string") return this.settle(startMs, access);
    const linked = await this.linkedPresentation(access, ctx.processId, ctx.presentationId);
    if (!linked) return this.settle(startMs, { kind: "not_found" });
    const photos = await this.deps.impound.listRepairPhotos(this.actor(access), ctx.processId, ctx.presentationId);
    const key = derivePhotoRefKey(this.deps.logSecret);
    let attachmentId: string | undefined;
    for (const photo of photos) {
      const matches = constantTimeEqual(key, photoRef(key, photo.id, ctx.processId), ctx.opaqueRef);
      attachmentId = matches ? photo.id : attachmentId;
    }
    if (photos.length === 0) {
      constantTimeEqual(key, photoRef(key, "00000000-0000-0000-0000-000000000000", ctx.processId), ctx.opaqueRef);
    }
    if (!attachmentId) return this.settle(startMs, { kind: "not_found" });
    const file = await this.deps.impound.getInspectionPhotoDownload(this.actor(access), ctx.processId, attachmentId);
    return this.settle(startMs, { kind: "download", file });
  }

  private async authorize(ctx: RequestContext): Promise<string | { readonly kind: "session_invalid" | "rate_limited" }> {
    const nowMs = this.clock();
    const hashedIp = ipHash(this.deps.logSecret, ctx.ip);
    const session = await resolveAuthoritySession(ctx.authorization, this.deps.sessionSecret);
    if (!session) {
      return this.deps.antiAbuse.checkReadRate("anon", hashedIp, nowMs).limited
        ? { kind: "rate_limited" }
        : { kind: "session_invalid" };
    }
    const rateKey = sessionRateKey(this.deps.logSecret, session.credentialId);
    if (this.deps.antiAbuse.checkReadRate(rateKey, hashedIp, nowMs).limited) return { kind: "rate_limited" };
    const credential = await this.deps.credentials.findById(this.deps.tenantId, session.credentialId);
    return credential?.status === "ACTIVE" ? session.credentialId : { kind: "session_invalid" };
  }

  private async linkedPresentation(credentialId: string, processId: string, presentationId: string) {
    const [release, presentation] = await Promise.all([
      this.deps.approvals.findLinkedRelease(this.deps.tenantId, credentialId, processId),
      this.deps.presentations.findById(this.deps.tenantId, processId, presentationId),
    ]);
    if (!release || !presentation || presentation.releaseId !== release.releaseId) return undefined;
    return presentation;
  }

  private actor(credentialId: string) {
    return {
      tenantId: this.deps.tenantId,
      userId: credentialId,
      roles: ["manager"] as const,
      permissions: ["impound:read", "impound:inspect"] as const,
    };
  }

  private toItem(photo: { readonly id: string; readonly position: string; readonly createdAt: Date }, processId: string): AuthorityRepairPhotoItem {
    return {
      opaqueRef: photoRef(derivePhotoRefKey(this.deps.logSecret), photo.id, processId),
      position: photo.position,
      capturedAt: photo.createdAt.toISOString(),
    };
  }

  private async settle<T>(startMs: number, result: T): Promise<T> {
    const waitMs = this.deps.minLatencyMs - (this.clock() - startMs);
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    return result;
  }
}
