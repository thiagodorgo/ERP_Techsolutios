import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  LegacyImportIssuesController,
  type LegacyImportIssuesServiceResolver,
} from "./legacy-import-issues.controller.js";

export const LEGACY_IMPORT_ISSUE_PERMISSIONS = {
  read: "legacy_import:read",
  resolve: "legacy_import:hold_resolve",
  screen: "legacy_import:read_holds",
} as const satisfies Record<string, Permission>;

export function createLegacyImportIssuesRouter(resolveService?: LegacyImportIssuesServiceResolver): Router {
  const router = Router();
  const controller = new LegacyImportIssuesController(resolveService);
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

function sendResult(response: Response, result: { readonly data: unknown; readonly summary?: unknown }): void {
  response.status(200).json({ data: result.data, ...(result.summary === undefined ? {} : { summary: result.summary }) });
}
