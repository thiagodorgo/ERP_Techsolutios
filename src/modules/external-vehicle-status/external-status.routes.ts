import express, { type Router } from "express";

import { env } from "../../config/env.js";
import { InMemoryPortalAccessLogRepository, PrismaPortalAccessLogRepository } from "../portal-shared/portal-access-log.repository.js";
import { PrismaExternalCredentialRepository } from "./external-credential.repository.js";
import { createExternalStatusAuthenticator, type ExternalCredentialReader } from "./external-status.auth.js";
import { PrismaExternalStatusRepository } from "./external-status.repository.js";
import { errorResult, ExternalStatusService, type ExternalStatusServiceOptions } from "./external-status.service.js";

type ExternalStatusRouterOptions = ExternalStatusServiceOptions & { credentials: ExternalCredentialReader };

export function createExternalStatusRouter(options?: ExternalStatusRouterOptions): Router {
  const router = express.Router();
  const parseJson = express.json({ limit: "16kb" });
  const runtime = options && buildRuntime(options);

  router.post("/vehicle-status", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
      const { authenticate, service } = (runtime ?? await defaultRuntime());
      const credential = await authenticate(request);
      const result = await service.query(credential, request.socket.remoteAddress ?? "", () =>
        new Promise((resolve) => {
          parseJson(request, response, (error?: unknown) => resolve(error ? undefined : request.body));
        }),
      );
      response.status(result.status).json(result.body);
    } catch {
      const result = errorResult(500, "internal_error");
      response.status(result.status).json(result.body);
    }
  });
  return router;
}

function buildRuntime(options: ExternalStatusRouterOptions) {
  return {
    authenticate: createExternalStatusAuthenticator(options.tenantId, options.credentials),
    service: new ExternalStatusService(options),
  };
}

let sharedRuntime: Promise<ReturnType<typeof buildRuntime>> | undefined;

function defaultRuntime() {
  return (sharedRuntime ??= loadDefaultOptions().then(buildRuntime));
}

async function loadDefaultOptions(): Promise<ExternalStatusRouterOptions> {
  const tenantId = env.PORTAL_TENANT_ID;
  const logSecret = env.PORTAL_LOG_SECRET;
  if (!tenantId || env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return {
      tenantId,
      logSecret,
      credentials: { async findForAuthentication() { return null; } },
      repository: { async findOrder() { return null; }, async findYard() { return null; } },
      accessLog: new InMemoryPortalAccessLogRepository(),
    };
  }

  const { prisma } = await import("../../database/prisma.js");
  return {
    tenantId,
    logSecret,
    credentials: new PrismaExternalCredentialRepository(prisma),
    repository: new PrismaExternalStatusRepository(prisma),
    accessLog: new PrismaPortalAccessLogRepository(prisma),
  };
}
