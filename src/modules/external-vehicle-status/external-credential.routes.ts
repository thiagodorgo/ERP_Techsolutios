import { Router } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireRole } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { ExternalCredentialController, type ExternalCredentialServiceResolver } from "./external-credential.controller.js";
import { createDefaultExternalCredentialService } from "./external-credential.service.js";

export function createExternalCredentialRouter(
  resolveService: ExternalCredentialServiceResolver = createDefaultExternalCredentialService,
): Router {
  const router = Router();
  const controller = new ExternalCredentialController(resolveService);

  router.use("/external-consultation-credentials", tenantContextMiddleware, createPersistentRbacContextMiddleware());
  router.get(
    "/external-consultation-credentials",
    requirePermission("authority_credentials:manage"),
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      response.json({ data: await controller.list(request) });
    }),
  );
  router.post(
    "/external-consultation-credentials",
    requirePermission("authority_credentials:manage"),
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const data = await controller.issue(request);
      response.set("Cache-Control", "no-store").status(201).json({ data });
    }),
  );
  router.post(
    "/external-consultation-credentials/:credentialId/revoke",
    requirePermission("authority_credentials:manage"),
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      response.json({ data: await controller.revoke(request) });
    }),
  );
  return router;
}
