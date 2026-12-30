import { env } from "../../config/env.js";
import { createDefaultImpoundService, getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { createDefaultPresentationService, getMemoryPresentationRepositoryForTests } from "../impound/impound.presentation.service.js";
import { getMemoryReleaseRepositoryForTests } from "../release/release.service.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  createPrismaPortalAccessLogRepository,
} from "../portal-shared/index.js";
import { getMemoryAuthorityCredentialRepository } from "./authority-credential.repository.js";
import { getMemoryAuthorityRemovalRepositoryForTests } from "./authority-removal.runtime.js";
import { InMemoryAuthorityReleaseApprovalRepository, PrismaAuthorityReleaseApprovalRepository } from "./authority-release-approval.repository.js";
import { createDefaultAuthorityCurrentProcessAccess } from "./authority-portal-queue.service.js";
import { AuthorityRepairPhotoService } from "./authority-repair-photo.service.js";

const MIN_LATENCY_MS = 200;
let singleton: Promise<AuthorityRepairPhotoService> | undefined;

export async function createDefaultAuthorityRepairPhotoService(): Promise<AuthorityRepairPhotoService> {
  singleton ??= (async () => {
    const currentProcessAccess = await createDefaultAuthorityCurrentProcessAccess();
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      const [{ prisma }, credentials, impound, presentations] = await Promise.all([
        import("../../database/prisma.js"),
        import("./authority-credential.repository.js").then((module) => module.createPrismaAuthorityCredentialRepository()),
        createDefaultImpoundService(),
        createDefaultPresentationService(),
      ]);
      return new AuthorityRepairPhotoService({
        tenantId: env.PORTAL_TENANT_ID,
        credentials,
        currentProcessAccess,
        approvals: new PrismaAuthorityReleaseApprovalRepository(prisma),
        presentations,
        impound,
        accessLog: await createPrismaPortalAccessLogRepository(),
        antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
        logSecret: env.PORTAL_LOG_SECRET,
        sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
        minLatencyMs: MIN_LATENCY_MS,
      });
    }
    return new AuthorityRepairPhotoService({
      tenantId: env.PORTAL_TENANT_ID,
      credentials: getMemoryAuthorityCredentialRepository(),
      currentProcessAccess,
      approvals: new InMemoryAuthorityReleaseApprovalRepository(
        getMemoryAuthorityRemovalRepositoryForTests(),
        getMemoryImpoundRepositoryForTests(),
        getMemoryReleaseRepositoryForTests(),
      ),
      presentations: getMemoryPresentationRepositoryForTests(),
      impound: await createDefaultImpoundService(),
      accessLog: new InMemoryPortalAccessLogRepository(),
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: env.PORTAL_LOG_SECRET,
      sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
      minLatencyMs: MIN_LATENCY_MS,
    });
  })();
  return singleton;
}

export function resetAuthorityRepairPhotoRuntimeForTests(): void {
  singleton = undefined;
}
