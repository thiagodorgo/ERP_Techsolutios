import type { Express } from "express";

import { createApp, type CreateAppOptions } from "./app.js";
import { env } from "./config/env.js";
import { createPortalApp } from "./portal-app.js";
import { UUID_PATTERN } from "./modules/auth/services/session-liveness.service.js";
import type { ICoreSaasService } from "./modules/core-saas/services/core-saas-service.interface.js";
import type { LegacyImportRunDependencies } from "./modules/legacy-import/legacy-import-run.runtime.js";
import type { ReadApprovedCutoverLoad } from "./modules/legacy-import/cutover-admission-prisma.js";
import { createAuthorityMobileRouter } from "./modules/authority/index.js";
import {
  AuthorityMobileAuthService,
  type AuthorityMobileAuthService as AuthorityMobileAuthServiceType,
} from "./modules/authority/authority-mobile-auth.js";
import type { AuthorityCredentialLoginPort } from "./modules/authority/authority-credential.repository.js";
import { getMemoryAuthorityCredentialRepository } from "./modules/authority/authority-credential.repository.js";
import {
  InMemoryAuthorityMobileSessionRepository,
  PrismaAuthorityMobileSessionRepository,
  type AuthorityMobileSessionRepository,
} from "./modules/authority/authority-mobile-session.repository.js";
import type { AuthorityMyRequestsService } from "./modules/authority/authority-mobile-my-requests.js";
import type { AuthorityRemovalService } from "./modules/authority/authority-removal.service.js";
import type { LegacyRollbackEvidence } from "./modules/legacy-import/rollback-authority-prisma.js";
import type { ScryptParams } from "./modules/authority/authority-password.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  createPrismaPortalAccessLogRepository,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  POW_DEFAULT_TTL_MS,
  type ChallengeStore,
  type PortalAccessLogRepository,
} from "./modules/portal-shared/index.js";

const AUTHORITY_MIN_LATENCY_MS = 250;
const AUTHORITY_LOCK_THRESHOLD = 5;
const AUTHORITY_LOCK_DURATION_MS = 15 * 60 * 1000;

export type ComposeRuntimeAppsDeps = {
  readonly resolveFiscalDocumentService?: CreateAppOptions["resolveFiscalDocumentService"];
  /** Provas externas da volta (B-LEG-M14-11). Ausente = o passo que depende dela é recusado. */
  readonly legacyRollbackEvidence?: LegacyRollbackEvidence;
  readonly sessionSecret?: string;
  readonly tenantId?: string;
  readonly logSecret?: string;
  readonly credentials?: AuthorityCredentialLoginPort;
  readonly accessLog?: PortalAccessLogRepository;
  readonly sessionStore?: AuthorityMobileSessionRepository;
  readonly antiAbuse?: AntiAbuse;
  readonly challengeStore?: ChallengeStore;
  readonly minLatencyMs?: number;
  readonly challengeTtlMs?: number;
  readonly lockThreshold?: number;
  readonly lockDurationMs?: number;
  readonly sessionTtlSeconds?: number;
  readonly scryptParams?: ScryptParams;
  readonly now?: () => number;
  readonly resolveRemovalService?: () => Promise<AuthorityRemovalService>;
  readonly resolveMyRequestsService?: () => Promise<AuthorityMyRequestsService>;
  readonly legacyImportRun?: Omit<LegacyImportRunDependencies, "resolveTarget"> & {
    readonly readCutoverApproval?: ReadApprovedCutoverLoad;
  };
};

async function buildAccessLog(deps: ComposeRuntimeAppsDeps): Promise<PortalAccessLogRepository> {
  if (deps.accessLog) return deps.accessLog;
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    return createPrismaPortalAccessLogRepository();
  }
  return new InMemoryPortalAccessLogRepository();
}

async function buildCredentials(deps: ComposeRuntimeAppsDeps): Promise<AuthorityCredentialLoginPort> {
  if (deps.credentials) return deps.credentials;
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaAuthorityCredentialRepository } = await import(
      "./modules/authority/authority-credential.repository.js"
    );
    return createPrismaAuthorityCredentialRepository();
  }
  return getMemoryAuthorityCredentialRepository();
}

async function buildSessionStore(deps: ComposeRuntimeAppsDeps): Promise<AuthorityMobileSessionRepository> {
  if (deps.sessionStore) return deps.sessionStore;
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { prisma } = await import("./database/prisma.js");
    return new PrismaAuthorityMobileSessionRepository(prisma);
  }
  return new InMemoryAuthorityMobileSessionRepository();
}

function composeMobileAuthServiceGetter(
  deps: ComposeRuntimeAppsDeps,
): (() => Promise<AuthorityMobileAuthServiceType>) | undefined {
  const secret = deps.sessionSecret ?? env.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET;
  if (!secret) return undefined;

  let instance: Promise<AuthorityMobileAuthServiceType> | undefined;
  return async () => {
    instance ??= (async () => {
      const [credentials, accessLog, sessionStore] = await Promise.all([
        buildCredentials(deps),
        buildAccessLog(deps),
        buildSessionStore(deps),
      ]);
      return new AuthorityMobileAuthService({
        tenantId: deps.tenantId ?? env.PORTAL_TENANT_ID,
        credentials,
        accessLog,
        antiAbuse: deps.antiAbuse ?? new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
        challengeStore: deps.challengeStore ?? new InMemoryChallengeStore(),
        sessionStore,
        logSecret: deps.logSecret ?? env.PORTAL_LOG_SECRET,
        sessionSecret: secret,
        minLatencyMs: deps.minLatencyMs ?? AUTHORITY_MIN_LATENCY_MS,
        challengeTtlMs: deps.challengeTtlMs ?? POW_DEFAULT_TTL_MS,
        lockThreshold: deps.lockThreshold ?? AUTHORITY_LOCK_THRESHOLD,
        lockDurationMs: deps.lockDurationMs ?? AUTHORITY_LOCK_DURATION_MS,
        sessionTtlSeconds: deps.sessionTtlSeconds,
        scryptParams: deps.scryptParams,
        now: deps.now,
      });
    })();
    return instance;
  };
}

export function composeRuntimeApps(
  coreSaasRuntime: ICoreSaasService,
  deps: ComposeRuntimeAppsDeps = {},
): { app: Express; portalApp: Express } {
  const getAuthorityMobileAuthService = composeMobileAuthServiceGetter(deps);
  const { readCutoverApproval, ...legacyImportRunOptions } = deps.legacyImportRun ?? {};
  const legacyImportRun: LegacyImportRunDependencies | undefined = env.CORE_SAAS_PERSISTENCE === "prisma" ? {
    async resolvePlatformDestination(session) {
      return session.sessionId && UUID_PATTERN.test(session.tenantId) ? session.tenantId : undefined;
    },
    ...legacyImportRunOptions,
    async resolveTarget() {
      const [{ prisma }, { createPrismaLegacyImportRunTarget }, { readApprovedCutoverLoad }] = await Promise.all([
        import("./database/prisma.js"),
        import("./modules/legacy-import/legacy-import-run-prisma.js"),
        import("./modules/legacy-import/cutover-admission-prisma.js"),
      ]);
      return createPrismaLegacyImportRunTarget(prisma, readCutoverApproval ?? readApprovedCutoverLoad);
    },
  } : undefined;
  // B-LEG-M14-11 · volta, antes e depois da abertura — serviço real composto só com persistência Prisma
  // (fail-closed: sem Prisma o resolver fica ausente e a rota responde 503). A alçada de plataforma
  // já é guardada pela rota (`platform:legacy-import:run` / `legacy_import:read`).
  const resolveLegacyRollbackService = env.CORE_SAAS_PERSISTENCE === "prisma"
    ? async () => {
      const [{ prisma }, { createPrismaLegacyRollbackService }, { createPrismaLegacyRollbackSources }, { withPrismaReconciliation }] = await Promise.all([
        import("./database/prisma.js"),
        import("./modules/legacy-import/rollback-prisma.repository.js"),
        import("./modules/legacy-import/rollback-authority-prisma.js"),
        import("./modules/legacy-import/rollback-fact-sources.js"),
      ]);
      const { revalidate, reopening, afterOpen, intake } = createPrismaLegacyRollbackSources({
        evidence: deps.legacyRollbackEvidence,
        maxWorkSeconds: env.LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS,
      });
      return createPrismaLegacyRollbackService(prisma, revalidate, reopening, withPrismaReconciliation(afterOpen), intake);
    }
    : undefined;
  const app = createApp(coreSaasRuntime, {
    getAuthorityMobileAuthService,
    resolveFiscalDocumentService: deps.resolveFiscalDocumentService,
    legacyImportRun,
    resolveLegacyRollbackService,
  });
  const portalApp = createPortalApp({
    authorityMobileRouter: createAuthorityMobileRouter(
      getAuthorityMobileAuthService,
      deps.resolveRemovalService,
      deps.resolveMyRequestsService,
    ),
  });
  return { app, portalApp };
}
