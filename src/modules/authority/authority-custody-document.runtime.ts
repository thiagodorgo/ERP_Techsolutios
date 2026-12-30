import { env } from "../../config/env.js";
import { getMemoryAttachmentRepositoryForTests } from "../attachments/attachment.service.js";
import type { AttachmentRepository } from "../attachments/attachment.repository.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  createPrismaPortalAccessLogRepository,
  type PortalAccessLogRepository,
} from "../portal-shared/index.js";
import { getMemoryAuthorityCredentialRepository } from "./authority-credential.repository.js";
import {
  InMemoryAuthorityCustodyDocumentScopeRepository,
  PrismaAuthorityCustodyDocumentScopeRepository,
} from "./authority-custody-document.repository.js";
import { createDefaultAuthorityCurrentProcessAccess } from "./authority-portal-queue.service.js";
import { AuthorityCustodyDocumentService } from "./authority-custody-document.service.js";
import type { AuthorityCustodyDocumentScopeRepository } from "./authority-custody-document.types.js";
import type { AuthorityCredentialConsumptionReader } from "./authority-removal.repository.js";
import { getMemoryAuthorityRemovalRepositoryForTests } from "./authority-removal.runtime.js";

const MIN_LATENCY_MS = 200;
let singleton: Promise<AuthorityCustodyDocumentService> | undefined;

async function buildCredentials(): Promise<AuthorityCredentialConsumptionReader> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaAuthorityCredentialRepository } = await import("./authority-credential.repository.js");
    return createPrismaAuthorityCredentialRepository();
  }
  return getMemoryAuthorityCredentialRepository();
}

async function buildScope(): Promise<AuthorityCustodyDocumentScopeRepository> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { prisma } = await import("../../database/prisma.js");
    return new PrismaAuthorityCustodyDocumentScopeRepository(prisma);
  }
  return new InMemoryAuthorityCustodyDocumentScopeRepository(
    getMemoryAuthorityRemovalRepositoryForTests(),
    getMemoryImpoundRepositoryForTests(),
  );
}

async function buildAttachments(): Promise<AttachmentRepository> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaAttachmentRepository } = await import("../attachments/attachment-prisma.repository.js");
    return createPrismaAttachmentRepository();
  }
  return getMemoryAttachmentRepositoryForTests();
}

async function buildAccessLog(): Promise<PortalAccessLogRepository> {
  return env.CORE_SAAS_PERSISTENCE === "prisma"
    ? createPrismaPortalAccessLogRepository()
    : new InMemoryPortalAccessLogRepository();
}

export async function createDefaultAuthorityCustodyDocumentService(): Promise<AuthorityCustodyDocumentService> {
  singleton ??= (async () => {
    const [credentials, scope, attachments, accessLog, currentProcessAccess] = await Promise.all([
      buildCredentials(),
      buildScope(),
      buildAttachments(),
      buildAccessLog(),
      createDefaultAuthorityCurrentProcessAccess(),
    ]);
    return new AuthorityCustodyDocumentService({
      tenantId: env.PORTAL_TENANT_ID,
      credentials,
      currentProcessAccess,
      scope,
      attachments,
      accessLog,
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: env.PORTAL_LOG_SECRET,
      sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
      minLatencyMs: MIN_LATENCY_MS,
    });
  })();
  return singleton;
}

export function resetAuthorityCustodyDocumentRuntimeForTests(): void {
  singleton = undefined;
}
