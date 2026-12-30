import { randomBytes } from "node:crypto";

import { env } from "../../config/env.js";
import { hashOpaqueValue } from "../auth/services/account-security.crypto.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import {
  InMemoryAuctioneerPortalAccessRepository,
  PrismaAuctioneerPortalAccessRepository,
  type AuctioneerPortalAccessRepository,
} from "./auctioneer-portal-access.repository.js";

export const PORTAL_KEY_VALIDITY_DAYS = [30, 90, 180] as const;
const REASON_LIMIT = 300;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Actor = { readonly tenantId: string; readonly userId: string };

function invalid(reason: string, message: string): never {
  throw new CoreSaasError(400, "AUCTIONEER_PORTAL_INVALID", reason, message);
}

function closedBody(value: unknown, field: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("invalid_body", "Informe um objeto JSON.");
  if (Object.keys(value).some((key) => key !== field)) return invalid("unknown_field", "O corpo tem um campo desconhecido.");
  return (value as Record<string, unknown>)[field];
}

function notFound(): never {
  throw new CoreSaasError(404, "AUCTIONEER_NOT_FOUND", "auctioneer_not_found", "Leiloeiro não encontrado.");
}

/** Chave própria do leiloeiro para o portal: uma vigente por leiloeiro, com validade, mostrada uma única vez. */
export class AuctioneerPortalAccessService {
  constructor(
    private readonly repository: AuctioneerPortalAccessRepository,
    private readonly enabled: () => boolean = () => env.AUCTIONEER_PORTAL_ENABLED,
  ) {}

  async read(actor: Actor, auctioneerId: string) {
    await this.requireOrganizationWide(actor);
    const state = uuid.test(auctioneerId) ? await this.repository.read(actor.tenantId, auctioneerId.toLowerCase()) : null;
    if (!state) return notFound();
    const { key } = state;
    const origin = env.PORTAL_CORS_ORIGINS[0];
    return {
      enabled: this.enabled(),
      // Mesma origem dos links do e-mail do lote; sem ela configurada, a tela não inventa endereço.
      entryUrl: origin ? `${origin.replace(/\/$/, "")}/portal/v1/auctioneer/acesso` : null,
      auctioneer: state.auctioneer,
      key: key && { ...key, status: key.expiresAt.getTime() > Date.now() ? "ACTIVE" as const : "EXPIRED" as const },
      accesses: state.accesses,
    };
  }

  async issue(actor: Actor, auctioneerId: string, body: unknown) {
    await this.requireOrganizationWide(actor);
    const validDays = PORTAL_KEY_VALIDITY_DAYS.find((days) => days === closedBody(body, "valid_days"));
    if (!validDays) return invalid("valid_days_invalid", "Escolha a validade: 30, 90 ou 180 dias.");
    if (!this.enabled()) {
      throw new CoreSaasError(409, "AUCTIONEER_PORTAL_DISABLED", "auctioneer_portal_disabled", "O portal do leiloeiro está desligado.");
    }
    if (!uuid.test(auctioneerId)) return notFound();
    const secret = randomBytes(32).toString("base64url");
    const issued = await this.repository.issue({
      ...actor, auctioneerId: auctioneerId.toLowerCase(), secretHash: hashOpaqueValue(secret), validDays,
    });
    if (issued === "not_found") return notFound();
    if (issued === "inactive") {
      throw new CoreSaasError(409, "AUCTIONEER_INACTIVE", "auctioneer_inactive", "Reative o leiloeiro antes de emitir a chave.");
    }
    return { ...issued, validDays, accessKey: `${issued.key.id}.${secret}` };
  }

  /** Cancelar vale também com o portal desligado: retirar acesso nunca depende da chave geral. */
  async revoke(actor: Actor, auctioneerId: string, body: unknown) {
    await this.requireOrganizationWide(actor);
    const value = closedBody(body, "reason");
    const reason = typeof value === "string" ? value.trim() : "";
    if (!reason) return invalid("revoke_reason_required", "Informe o motivo do cancelamento.");
    if (reason.length > REASON_LIMIT) return invalid("revoke_reason_too_long", `O motivo tem até ${REASON_LIMIT} letras.`);
    const result = uuid.test(auctioneerId)
      ? await this.repository.revoke({ ...actor, auctioneerId: auctioneerId.toLowerCase(), reason })
      : "not_found";
    if (result === "not_found") return notFound();
    if (result === "none") {
      throw new CoreSaasError(409, "AUCTIONEER_PORTAL_KEY_ABSENT", "auctioneer_portal_key_absent", "Este leiloeiro não tem chave por cancelar.");
    }
    return { keyId: result.keyId, reason };
  }

  private async requireOrganizationWide(actor: Actor): Promise<void> {
    const reach = await resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId }).catch(() => {
      throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "scope_reader_unavailable", "Não foi possível verificar o alcance de acesso.");
    });
    if (!reach.organizationWide) {
      throw new CoreSaasError(403, "FORBIDDEN", "org_wide_required", "O acesso do leiloeiro ao portal exige alcance da organização inteira.");
    }
  }
}

let memoryRepository: InMemoryAuctioneerPortalAccessRepository | undefined;
let prismaService: Promise<AuctioneerPortalAccessService> | undefined;

export async function createDefaultAuctioneerPortalAccessService(): Promise<AuctioneerPortalAccessService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const { findMemoryAuctioneer } = await import("./letter-cadastros.service.js");
    memoryRepository ??= new InMemoryAuctioneerPortalAccessRepository(findMemoryAuctioneer);
    return new AuctioneerPortalAccessService(memoryRepository);
  }
  prismaService ??= import("../../database/prisma.js").then(({ prisma }) =>
    new AuctioneerPortalAccessService(new PrismaAuctioneerPortalAccessRepository(prisma)));
  return prismaService;
}
