import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../../core-saas/routes/http.js";
import { GeographicCodeController, type GeographicCodeServiceResolver } from "./geographic-code.controller.js";
import { createDefaultGeographicCodeService } from "./geographic-code.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const GEOGRAPHIC_CODE_PERMISSIONS = {
  read: "geographic:read",
  manage: "geographic:manage",
} as const;

export function createGeographicCodeRouter(
  resolveService: GeographicCodeServiceResolver = createDefaultGeographicCodeService,
): Router {
  const router = Router();
  const controller = new GeographicCodeController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/geographic-codes",
    requirePermission(GEOGRAPHIC_CODE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/geographic-codes",
    requirePermission(GEOGRAPHIC_CODE_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/geographic-codes/:codeId",
    requirePermission(GEOGRAPHIC_CODE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/geographic-codes/:codeId",
    requirePermission(GEOGRAPHIC_CODE_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}