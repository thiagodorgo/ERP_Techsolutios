import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  readRollbackParams,
  type LegacyRollbackServiceResolver,
} from "./rollback.controller.js";
import {
  sanitizeRollbackReason,
  validateRollbackRef,
} from "./rollback.validators.js";

export const LEGACY_ROLLBACK_PERMISSIONS = {
  read: "legacy_import:read",
  run: "platform:legacy-import:run",
} as const satisfies Record<string, Permission>;

/** Rota da volta. A escrita nasce recusada: sem o serviço resolvido, 409/503. */
export function createLegacyRollbackRouter(resolveService?: LegacyRollbackServiceResolver): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/legacy-import/batches/:batchId/rollback/:rollbackId",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService?.();
      if (!service) return sendError(response, 503, "legacy_rollback_unavailable");
      const { batchId, rollbackId } = readRollbackParams(request);
      const tenantId = request.actor!.tenantId;
      const state = await service.readState(tenantId, batchId, rollbackId);
      sendResult(response, { data: state });
    }),
  );

  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService?.();
      if (!service) return sendError(response, 503, "legacy_rollback_unavailable");
      const { batchId, rollbackId } = readRollbackParams(request);
      const tenantId = request.actor!.tenantId;
      const reason = sanitizeRollbackReason(request.body?.reasonCode, request.body?.reasonNote);
      validateRollbackRef(rollbackId, "rollback_id");
      const result = await service.executeBeforeOpen(tenantId, batchId, rollbackId, {
        actorUserId: request.actor!.userId,
        reasonCode: reason.reasonCode,
        reasonNote: reason.reasonNote,
      });
      sendResult(response, { data: result }, 200);
    }),
  );

  return router;
}

function sendError(response: Response, status: number, code: string): void {
  response.status(status).json({ error: { code, message: code } });
}

function sendResult(response: Response, result: { readonly data: unknown }, status = 200): void {
  response.status(status).json({ data: result.data });
}