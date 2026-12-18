import { env } from "../../config/env.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  createPrismaPortalAccessLogRepository,
  type PortalAccessLogRepository,
} from "../portal-shared/index.js";
import { getMemoryAuthorityCredentialRepository } from "./authority-credential.repository.js";
import { createDefaultNotificationEdictService } from "../reports/notification-edict.service.js";
import { AuthorityReportService } from "./authority-report.service.js";

// B-LEG-M13-05a — wiring DEFAULT do edital mensal no portal da autoridade (memory×prisma pelo mesmo env-gate das
// demais fatias). O tenant vem do BINDING de deploy (env.PORTAL_TENANT_ID); anti-abuso + access log usam
// dependências de runtime equivalentes às filas (persistentes em Prisma, isoladas em memória). Secret da SESSÃO = o PRÓPRIO do authority. O serviço
// do relatório (NotificationEdictService) é o singleton compartilhado com o console ERP — a MESMA allowlist e o
// MESMO documento, sem reimplementar nem fatia do braço de leitura.

const AUTHORITY_REPORT_MIN_LATENCY_MS = 200; // piso constante das leituras (normaliza timing)

let singleton: Promise<AuthorityReportService> | undefined;

async function buildAccessLog(): Promise<PortalAccessLogRepository> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    return createPrismaPortalAccessLogRepository();
  }
  return new InMemoryPortalAccessLogRepository();
}

async function buildCredentials() {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaAuthorityCredentialRepository } = await import("./authority-credential.repository.js");
    return createPrismaAuthorityCredentialRepository();
  }
  return getMemoryAuthorityCredentialRepository();
}

async function buildUnits() {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaAuthorityUnitRepository } = await import("./authority-unit.repository.js");
    return createPrismaAuthorityUnitRepository();
  }
  const { getMemoryAuthorityUnitRepository } = await import("./authority-unit.repository.js");
  return getMemoryAuthorityUnitRepository();
}

export async function createDefaultAuthorityReportService(): Promise<AuthorityReportService> {
  singleton ??= (async () => {
    const [accessLog, credentials, units, edicts] = await Promise.all([
      buildAccessLog(),
      buildCredentials(),
      buildUnits(),
      createDefaultNotificationEdictService(),
    ]);
    return new AuthorityReportService({
      tenantId: env.PORTAL_TENANT_ID,
      credentials,
      units,
      accessLog,
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: env.PORTAL_LOG_SECRET,
      sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
      minLatencyMs: AUTHORITY_REPORT_MIN_LATENCY_MS,
      edicts,
    });
  })();
  return singleton;
}

export function resetAuthorityReportRuntimeForTests(): void {
  singleton = undefined;
}
