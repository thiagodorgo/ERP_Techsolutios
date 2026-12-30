import type { AttachmentUpload } from "../attachments/attachment.storage.js";
import type { AuthorityReleaseApprovalRepository } from "./authority-release-approval.types.js";
import type { PresentationRepository } from "../impound/impound.presentation.repository.js";
import type { ImpoundService } from "../impound/impound.service.js";
import { ImpoundError } from "../impound/impound.types.js";
import {
  derivePhotoRefKey,
  constantTimeEqual,
  ipHash,
  photoRef,
  sessionRateKey,
  type AntiAbuse,
  type PortalAccessLogRepository,
  type PortalAction,
  type PortalOutcome,
} from "../portal-shared/index.js";
import type { AuthorityCurrentProcessAccess } from "./authority-portal-read-context.js";
import { resolveAuthoritySession } from "./authority-portal.session.js";

type CredentialReader = {
  // B-LEG-M10-01p — a flag de foto é OPCIONAL no leitor para não quebrar dublês existentes (EMX-3): ausente ou
  // null → false (fail-closed). O repositório real (Prisma/memória) SEMPRE devolve o boolean já carregado.
  // O campo é o DA ENTIDADE (camelCase `canUploadPhotos`, como em fromPrisma/toEntity) — o runtime passa o
  // repositório direto; ler `can_upload_photos` aqui falharia fechado em produção mesmo com a coluna.
  findById(
    tenantId: string,
    credentialId: string,
  ): Promise<{ readonly status: string; readonly authorityUnitId?: string | null; readonly canUploadPhotos?: boolean | null } | undefined>;
};

export type AuthorityRepairPhotoUpload = {
  readonly position?: string;
  readonly clientActionId?: string;
  readonly file: AttachmentUpload["file"];
};

export type AuthorityRepairPhotoDeps = {
  readonly tenantId: string;
  readonly credentials: CredentialReader;
  readonly currentProcessAccess: AuthorityCurrentProcessAccess;
  readonly approvals: Pick<AuthorityReleaseApprovalRepository, "findLinkedRelease">;
  readonly presentations: Pick<PresentationRepository, "findById">;
  readonly impound: ImpoundService;
  // I10 — trilha probatória append-only de toda tentativa nas três rotas públicas (A-02 da conferência).
  readonly accessLog: PortalAccessLogRepository;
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

type AuthorizedContext = {
  readonly credentialId: string;
  readonly authorityUnitId: string | null | undefined;
  readonly ip: string;
  readonly ua?: string;
  readonly credKey: string;
  // B-LEG-M10-01p — a sessão já validada carrega a permissão de foto da credencial (decidida SEMPRE antes do
  // multipart, no upload). true = pode lançar; false = FORBIDDEN.
  readonly canUploadPhotos: boolean;
};

export type AuthorityRepairPhotoItem = {
  readonly opaqueRef: string;
  readonly position: string;
  readonly capturedAt: string;
  // B-RAP-REPARO-REAPRESENTACAO (P-REPARO-SITUACAO-SERVIDOR) — a situação do item e o motivo da recusa quando a
  // foto, já aceita (stored), é recusada depois pelo operador (invalidated). Motivo ausente = null.
  readonly status: string;
  readonly rejectionReason: string | null;
};

type InvalidatedRepairPhotoItem = AuthorityRepairPhotoItem & {
  readonly status: "invalidated";
  readonly invalidatedAt: string | null;
  readonly reason: string | null;
};

export type AuthorityRepairPhotoResult =
  | {
      readonly kind: "ok";
      readonly photos: readonly AuthorityRepairPhotoItem[];
      readonly invalidatedPhotos: readonly InvalidatedRepairPhotoItem[];
      readonly uploadAvailability: "allowed" | "forbidden" | "closed";
    }
  | { readonly kind: "created"; readonly photo: AuthorityRepairPhotoItem }
  | { readonly kind: "download"; readonly file: Awaited<ReturnType<ImpoundService["getInspectionPhotoDownload"]>> }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict" }
  | { readonly kind: "forbidden" };

export class AuthorityRepairPhotoService {
  private readonly clock: () => number;

  constructor(private readonly deps: AuthorityRepairPhotoDeps) {
    this.clock = deps.now ?? (() => Date.now());
  }

  async list(ctx: RequestContext): Promise<AuthorityRepairPhotoResult> {
    const startMs = this.clock();
    const access = await this.authorize(ctx, "REPAIR_PHOTO_LISTED");
    if ("kind" in access) return this.settle(startMs, access);
    const linked = await this.linkedPresentation(access, ctx.processId, ctx.presentationId);
    if (!linked) {
      await this.log("REPAIR_PHOTO_LISTED", "NOT_FOUND", undefined, access);
      return this.settle(startMs, { kind: "not_found" });
    }
    const history = await this.deps.impound.listRepairPhotos(
      this.actor(access.credentialId), ctx.processId, ctx.presentationId, true,
    );
    const photos: AuthorityRepairPhotoItem[] = [];
    const invalidatedPhotos: InvalidatedRepairPhotoItem[] = [];
    for (const photo of history) {
      if (photo.status === "stored") {
        photos.push(this.toItem(photo, ctx.processId));
      } else if (photo.status === "invalidated") {
        const item = this.toItem(photo, ctx.processId);
        photos.push(item);
        invalidatedPhotos.push({
          ...item,
          status: "invalidated",
          invalidatedAt: photo.invalidatedAt?.toISOString() ?? null,
          reason: photo.invalidatedReason ?? null,
        });
      }
    }
    await this.log("REPAIR_PHOTO_LISTED", "AUTHORIZED", ctx.processId, access);
    const uploadAvailability = !access.canUploadPhotos ? "forbidden"
      : linked.presentedAt || linked.voidedAt ? "closed"
      : "allowed";
    return this.settle(startMs, { kind: "ok", photos, invalidatedPhotos, uploadAvailability });
  }

  async upload(
    ctx: RequestContext & { readonly loadUpload: () => Promise<AuthorityRepairPhotoUpload> },
  ): Promise<AuthorityRepairPhotoResult> {
    const startMs = this.clock();
    const access = await this.authorize(ctx, "REPAIR_PHOTO_UPLOADED");
    if ("kind" in access) return this.settle(startMs, access);
    // B-LEG-M10-01p (D-DONO-1512-Q01-FOTO) — a negativa vem ANTES do multipart (loadUpload) e da resolução da
    // reapresentação: credencial sem a flag não consegue nem bufferizar um arquivo. process_id NULO no FORBIDDEN
    // (portal_access_logs_process_found_chk só admite processo não nulo em FOUND).
    if (!access.canUploadPhotos) {
      await this.log("REPAIR_PHOTO_UPLOADED", "FORBIDDEN", undefined, access);
      return this.settle(startMs, { kind: "forbidden" });
    }
    const linked = await this.linkedPresentation(access, ctx.processId, ctx.presentationId);
    if (!linked) {
      await this.log("REPAIR_PHOTO_UPLOADED", "NOT_FOUND", undefined, access);
      return this.settle(startMs, { kind: "not_found" });
    }
    if (linked.presentedAt || linked.voidedAt) {
      await this.log("REPAIR_PHOTO_UPLOADED", "CONFLICT", undefined, access);
      return this.settle(startMs, { kind: "conflict" });
    }
    // O multipart só é lido DEPOIS de JWE + limitador + credencial ACTIVE + proveniência + reapresentação aberta
    // (mesma ordem do upload de documentos de custódia). Sessão inválida, limitada ou fora do escopo não consegue
    // fazer o servidor bufferizar nem verificar um arquivo.
    const upload = await ctx.loadUpload();
    const photo = await this.deps.impound.addInspectionPhoto(this.actor(access.credentialId), ctx.processId, {
      entityType: "",
      entityId: "",
      stage: "REPAIRS",
      position: upload.position,
      presentationId: ctx.presentationId,
      clientActionId: upload.clientActionId,
      file: upload.file,
    });
    await this.log("REPAIR_PHOTO_UPLOADED", "AUTHORIZED", ctx.processId, access);
    return this.settle(startMs, { kind: "created", photo: this.toItem(photo, ctx.processId) });
  }

  async download(ctx: RequestContext & { readonly opaqueRef: string }): Promise<AuthorityRepairPhotoResult> {
    const startMs = this.clock();
    const access = await this.authorize(ctx, "REPAIR_PHOTO_DOWNLOADED");
    if ("kind" in access) return this.settle(startMs, access);
    const linked = await this.linkedPresentation(access, ctx.processId, ctx.presentationId);
    if (!linked) {
      await this.log("REPAIR_PHOTO_DOWNLOADED", "NOT_FOUND", undefined, access);
      return this.settle(startMs, { kind: "not_found" });
    }
    const photos = await this.deps.impound.listRepairPhotos(this.actor(access.credentialId), ctx.processId, ctx.presentationId);
    const key = derivePhotoRefKey(this.deps.logSecret);
    let attachmentId: string | undefined;
    for (const photo of photos) {
      const matches = constantTimeEqual(key, photoRef(key, photo.id, ctx.processId), ctx.opaqueRef);
      attachmentId = matches ? photo.id : attachmentId;
    }
    if (photos.length === 0) {
      constantTimeEqual(key, photoRef(key, "00000000-0000-0000-0000-000000000000", ctx.processId), ctx.opaqueRef);
    }
    if (!attachmentId) {
      await this.log("REPAIR_PHOTO_DOWNLOADED", "NOT_FOUND", undefined, access);
      return this.settle(startMs, { kind: "not_found" });
    }
    try {
      const file = await this.deps.impound.getInspectionPhotoDownload(
        this.actor(access.credentialId), ctx.processId, attachmentId, false,
      );
      await this.log("REPAIR_PHOTO_DOWNLOADED", "AUTHORIZED", ctx.processId, access);
      return this.settle(startMs, { kind: "download", file });
    } catch (error) {
      if (!(error instanceof ImpoundError) || error.reason !== "photo_not_found") throw error;
      await this.log("REPAIR_PHOTO_DOWNLOADED", "NOT_FOUND", undefined, access);
      return this.settle(startMs, { kind: "not_found" });
    }
  }

  // Toda tentativa entra na trilha I10 (mesma disciplina de AuthorityCustodyDocumentService): sessão inválida,
  // limitada, credencial inativa, fora do escopo, conflito e autorizada. process_id só no AUTHORIZED.
  private async authorize(
    ctx: RequestContext,
    action: PortalAction,
  ): Promise<AuthorizedContext | { readonly kind: "session_invalid" | "rate_limited" }> {
    const nowMs = this.clock();
    const hashedIp = ipHash(this.deps.logSecret, ctx.ip);
    const ua = ctx.userAgent?.slice(0, 200);
    const session = await resolveAuthoritySession(ctx.authorization, this.deps.sessionSecret);
    if (!session) {
      const limited = this.deps.antiAbuse.checkReadRate("anon", hashedIp, nowMs).limited;
      await this.deps.accessLog.append({
        tenantId: this.deps.tenantId,
        portal: "AUTHORITY",
        action,
        outcome: limited ? "RATE_LIMITED" : "SESSION_INVALID",
        ipHash: hashedIp,
        userAgent: ua,
        occurredAt: new Date(),
      });
      return limited ? { kind: "rate_limited" } : { kind: "session_invalid" };
    }
    const credKey = sessionRateKey(this.deps.logSecret, session.credentialId);
    const authorized = { credentialId: session.credentialId, ip: hashedIp, ua, credKey };
    if (this.deps.antiAbuse.checkReadRate(credKey, hashedIp, nowMs).limited) {
      await this.log(action, "RATE_LIMITED", undefined, authorized);
      return { kind: "rate_limited" };
    }
    const credential = await this.deps.credentials.findById(this.deps.tenantId, session.credentialId);
    if (credential?.status !== "ACTIVE") {
      await this.log(action, "SESSION_INVALID", undefined, authorized);
      return { kind: "session_invalid" };
    }
    // B-LEG-M10-01p — flag decidida DEPOIS do status (SUSPENDED/REVOKED segue SESSION_INVALID; precedência do T-P9).
    // canUploadPhotos ausente/nulo → false (fail-closed, EMX-3). Âncora MP-2: `=== true` vira `true`.
    return { ...authorized, authorityUnitId: credential.authorityUnitId, canUploadPhotos: credential.canUploadPhotos === true };
  }

  private async log(
    action: PortalAction,
    outcome: PortalOutcome,
    processId: string | undefined,
    ctx: Pick<AuthorizedContext, "credKey" | "ip" | "ua">,
  ): Promise<void> {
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

  private async linkedPresentation(access: AuthorizedContext, processId: string, presentationId: string) {
    if (!(await this.deps.currentProcessAccess(processId, access.authorityUnitId))) return undefined;
    const [release, presentation] = await Promise.all([
      this.deps.approvals.findLinkedRelease(this.deps.tenantId, access.credentialId, processId),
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

  private toItem(
    photo: { readonly id: string; readonly position: string; readonly createdAt: Date; readonly status: string; readonly invalidatedReason?: string },
    processId: string,
  ): AuthorityRepairPhotoItem {
    return {
      opaqueRef: photoRef(derivePhotoRefKey(this.deps.logSecret), photo.id, processId),
      position: photo.position,
      capturedAt: photo.createdAt.toISOString(),
      status: photo.status,
      rejectionReason: photo.invalidatedReason ?? null,
    };
  }

  private async settle<T>(startMs: number, result: T): Promise<T> {
    const waitMs = this.deps.minLatencyMs - (this.clock() - startMs);
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    return result;
  }
}
