import { Router, type Response } from "express";

import { getAuthenticatedActor } from "../auth/middleware/authenticated-actor.middleware.js";
import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  LegacyImportIssuesController,
  type LegacyImportIssuesServiceResolver,
} from "./legacy-import-issues.controller.js";
import { requireLegacyImportRun } from "./legacy-import-run.routes.js";
import { createLegacyUserReactivationRouter } from "./legacy-user-reactivation.routes.js";
import { isUuid } from "./reconciliation.service.js";

export const LEGACY_IMPORT_ISSUE_PERMISSIONS = {
  read: "legacy_import:read",
  resolve: "legacy_import:hold_resolve",
  screen: "legacy_import:read_holds",
} as const satisfies Record<string, Permission>;

export function createLegacyImportIssuesRouter(
  resolveService?: LegacyImportIssuesServiceResolver,
  resolveAuthorization?: PersistentAuthorizationResolver,
): Router {
  const router = Router();
  const controller = new LegacyImportIssuesController(resolveService);
  router.use(createLegacyUserReactivationRouter({ resolveAuthorization }));
  router.post(
    "/legacy-import/holds/:issueId/complete",
    (request, response, next) => {
      const actor = getAuthenticatedActor(request);
      if (!actor || !isUuid(actor.tenantId)) {
        response.status(403).json({
          error: { code: "FORBIDDEN", reason: "legacy_import_organization_required", message: "Acesso não permitido." },
        });
        return;
      }
      next();
    },
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware({ resolveAuthorization }),
    requireLegacyImportRun,
    requirePermission(LEGACY_IMPORT_ISSUE_PERMISSIONS.resolve),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.completeYard(request))),
  );
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get(
    "/legacy-import/issues",
    requirePermission(LEGACY_IMPORT_ISSUE_PERMISSIONS.read),
    requirePermission(LEGACY_IMPORT_ISSUE_PERMISSIONS.screen),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.list(request))),
  );
  router.post(
    "/legacy-import/issues/:issueId/resolve",
    requirePermission(LEGACY_IMPORT_ISSUE_PERMISSIONS.read),
    requirePermission(LEGACY_IMPORT_ISSUE_PERMISSIONS.screen),
    requirePermission(LEGACY_IMPORT_ISSUE_PERMISSIONS.resolve),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.resolveIssue(request))),
  );
  return router;
}

function sendResult(response: Response, result: { readonly data: unknown; readonly summary?: unknown; readonly view?: unknown }): void {
  response.status(200).json({
    data: result.data,
    ...(result.summary === undefined ? {} : { summary: result.summary }),
    ...(result.view === undefined ? {} : { view: result.view }),
  });
}
