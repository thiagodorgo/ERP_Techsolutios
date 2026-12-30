import { Router, type Response } from "express";

import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { isPlatformRole, type Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import {
  readRollbackParams,
  type LegacyRollbackServiceResolver,
} from "./rollback.controller.js";
import {
  assertNoForbiddenRollbackField,
  sanitizeRollbackReason,
} from "./rollback.validators.js";

export const LEGACY_ROLLBACK_PERMISSIONS = {
  read: "legacy_import:read",
  run: "platform:legacy-import:run",
} as const satisfies Record<string, Permission>;

/** Rota da volta. A escrita nasce recusada: sem o serviço resolvido, 409/503. */
export function createLegacyRollbackRouter(
  resolveService?: LegacyRollbackServiceResolver,
  options: { readonly resolveAuthorization?: PersistentAuthorizationResolver } = {},
): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware(options));

  router.get(
    "/legacy-import/batches/:batchId/rollback/:rollbackId",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      if (!request.actor) throw new CoreSaasError(403, "FORBIDDEN", "session_required", "Acesso não permitido.");
      const { batchId, rollbackId } = readRollbackParams(request);
      const service = await resolveService?.();
      if (!service) return sendError(response, 503, "legacy_rollback_unavailable");
      const state = await service.readState(request.actor.tenantId, batchId, rollbackId);
      sendResult(response, { data: state });
    }),
  );

  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    handleAsyncRoute(async (request, response) => {
      const actor = request.actor;
      if (!actor || !request.tenantContext?.roles.some(isPlatformRole)) {
        throw new CoreSaasError(403, "FORBIDDEN", "platform_role_required", "Acesso não permitido.");
      }
      const { batchId, rollbackId } = readRollbackParams(request);
      const body = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new TypeError("legacy_rollback_invalid_request");
      }
      assertNoForbiddenRollbackField(body, ["reasonCode", "reasonNote"]);
      const reason = sanitizeRollbackReason(body.reasonCode, body.reasonNote);
      const service = await resolveService?.();
      if (!service) return sendError(response, 503, "legacy_rollback_unavailable");
      const result = await service.executeBeforeOpen(actor.tenantId, batchId, rollbackId, {
        actorUserId: actor.userId,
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
