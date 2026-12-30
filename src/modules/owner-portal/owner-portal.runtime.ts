import { z } from "zod";

import { env } from "../../config/env.js";
import { createLogger } from "../../infra/logging/logger.js";
import { createDefaultChargeService } from "../charging/charge.service.js";
import { createDefaultImpoundService } from "../impound/impound.service.js";
import { createDefaultImpoundPaymentService } from "../impound-payments/impound-payment.service.js";
import { createDefaultJurisdictionService } from "../jurisdiction/jurisdiction.service.js";
import { createPrismaPartyRepository } from "../parties/party-prisma.repository.js";
import { getMemoryPartyRepositoryForTests } from "../parties/party.service.js";
import { createPrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../parties/process-party.service.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  InMemoryTokenBucketStore,
  OWNER_ANTI_ABUSE_DEFAULTS,
  POW_DEFAULT_TTL_MS,
  TokenBucket,
  createPrismaPortalAccessLogRepository,
  type PortalAccessLogRepository,
} from "../portal-shared/index.js";
import { createDefaultCepService } from "../registry/geo/cep.service.js";
import { createDefaultYardService } from "../yard/yard.service.js";
import { PhotoConcurrencyGuard } from "./photo-concurrency-guard.js";
import { PhotoLruCache } from "./owner-portal.photo-cache.js";
import type { OwnerPortalPaymentOptions } from "./owner-portal.payment.js";
import { PrismaOwnerPortalPartyRepository } from "./owner-portal.party-prisma.repository.js";
import { InMemoryOwnerPortalPartyRepository } from "./owner-portal.party.repository.js";
import { OwnerPortalService, PHOTO_READ_BUCKET_DEFAULT } from "./owner-portal.service.js";
import {
  InMemoryPortalReleaseRequestRepository,
  createPrismaPortalReleaseRequestRepository,
} from "./portal-release-request.repository.js";
import type { PortalReleaseRequestRepository } from "./portal-release-request.types.js";

// Ω5P PR-16 — wiring DEFAULT do owner-portal (memory×prisma pelo mesmo env-gate das demais fatias). O tenant vem
// do BINDING de deploy (env.PORTAL_TENANT_ID); anti-abuso + challenge store são in-process (singleton do processo,
// para o rate-limit/dificuldade persistirem entre requisições). Secrets do PORTAL (nunca o JWT do ERP).

// Piso de latência constante das respostas de lookup (normaliza timing anti-enumeração).
const OWNER_MIN_LATENCY_MS = 250;
const logger = createLogger();
const publicationAcceptanceSchema = z.object({
  block: z.literal("B-O6R-10"),
  status: z.literal("approved"),
  githubRunId: z.string().regex(/^[1-9][0-9]{0,19}(?![\s\S])/),
  githubConclusion: z.literal("success"),
  ownerDecision: z.string().regex(/^D-[A-Z0-9]+(?:-[A-Z0-9]+)*(?![\s\S])/).max(100),
}).strict();

function hasValidPublicationAcceptance(record: string): boolean {
  if (record.length > 1024) return false;
  try {
    return publicationAcceptanceSchema.safeParse(JSON.parse(record)).success;
  } catch {
    return false;
  }
}

let singleton: Promise<OwnerPortalService> | undefined;

async function buildAccessLog(): Promise<PortalAccessLogRepository> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    return createPrismaPortalAccessLogRepository();
  }
  return new InMemoryPortalAccessLogRepository();
}

export function createDefaultOwnerPortalPaymentOptions(): OwnerPortalPaymentOptions | undefined {
  const enabled = process.env.OWNER_PORTAL_PAYMENT_ENABLED === "true";
  if (!enabled) {
    if (env.NODE_ENV === "production") {
      logger.info({ reason: "feature_flag_disabled" }, "Rotas de pagamento do portal não montadas.");
    }
    return undefined;
  }
  if (env.NODE_ENV === "production") {
    const acceptance = process.env.OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE;
    if (!acceptance || !hasValidPublicationAcceptance(acceptance)) {
      logger.warn({ reason: acceptance ? "publication_acceptance_invalid" : "publication_acceptance_missing" },
        "Rotas de pagamento do portal não montadas.");
      return undefined;
    }
  }
  let audit: Promise<PortalAccessLogRepository> | undefined;
  return {
    tenantId: env.PORTAL_TENANT_ID,
    sessionSecret: env.PORTAL_SESSION_SECRET,
    logSecret: env.PORTAL_LOG_SECRET,
    // O adaptador de Checkout do Stripe ainda não entrega código Pix ao domínio de pátio.
    supportsPublicPix: false,
    resolvePayments: createDefaultImpoundPaymentService,
    resolveCharges: createDefaultChargeService,
    resolveAudit: () => {
      audit ??= buildAccessLog().catch(error => { audit = undefined; throw error; });
      return audit;
    },
  };
}

async function buildReleaseRequests(): Promise<PortalReleaseRequestRepository> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    return createPrismaPortalReleaseRequestRepository();
  }
  return new InMemoryPortalReleaseRequestRepository();
}

export async function createDefaultOwnerPortalService(): Promise<OwnerPortalService> {
  singleton ??= (async () => {
    const [impound, charge, yard, jurisdiction, accessLog, releaseRequests, parties, ownerRoles] = await Promise.all([
      createDefaultImpoundService(),
      createDefaultChargeService(),
      createDefaultYardService(),
      createDefaultJurisdictionService(),
      buildAccessLog(),
      buildReleaseRequests(),
      env.CORE_SAAS_PERSISTENCE === "prisma" ? createPrismaPartyRepository() : getMemoryPartyRepositoryForTests(),
      env.CORE_SAAS_PERSISTENCE === "prisma" ? createPrismaProcessPartyRoleRepository() : getMemoryProcessPartyRoleRepositoryForTests(),
    ]);
    const payerRepository = env.CORE_SAAS_PERSISTENCE === "prisma"
      ? new PrismaOwnerPortalPartyRepository((await import("../../database/prisma.js")).prisma)
      : new InMemoryOwnerPortalPartyRepository(
        async (tenantId, processId) => Boolean(await impound.findByIdForPortal(tenantId, processId)),
        { parties, roles: ownerRoles, appendAudit: (audit) => accessLog.append(audit) },
      );
    return new OwnerPortalService({
      tenantId: env.PORTAL_TENANT_ID,
      impound,
      parties,
      ownerRoles,
      charge,
      yard,
      jurisdiction,
      payerRepository,
      lookupCep: async (cep) => (await createDefaultCepService()).lookupByCep(cep),
      releaseRequests,
      accessLog,
      antiAbuse: new AntiAbuse(OWNER_ANTI_ABUSE_DEFAULTS),
      challengeStore: new InMemoryChallengeStore(),
      logSecret: env.PORTAL_LOG_SECRET,
      sessionSecret: env.PORTAL_SESSION_SECRET,
      minLatencyMs: OWNER_MIN_LATENCY_MS,
      challengeTtlMs: POW_DEFAULT_TTL_MS,
      // Ω5P PR-17b — balde DEDICADO (C2), semáforo GLOBAL do processo (S2+C2) e cache LRU (C3) das fotos.
      photoRateLimiter: new TokenBucket(new InMemoryTokenBucketStore(), PHOTO_READ_BUCKET_DEFAULT),
      photoConcurrencyGuard: new PhotoConcurrencyGuard(),
      photoCache: new PhotoLruCache(),
    });
  })();
  return singleton;
}

export function resetOwnerPortalRuntimeForTests(): void {
  singleton = undefined;
}
