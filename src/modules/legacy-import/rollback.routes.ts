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
  finalizeWithMeasurement,
  readRollbackBatchId,
  readRollbackParams,
  type LegacyRollbackServiceResolver,
} from "./rollback.controller.js";
import {
  assertNoForbiddenRollbackField,
  sanitizeRollbackReason,
  validateRollbackClientActionId,
  validateRollbackRef,
} from "./rollback.validators.js";
import type { AfterOpenAction, BeforeOpenReopeningAction } from "./rollback.service.js";
import type { RollbackStamp } from "./rollback.repository.js";

export const LEGACY_ROLLBACK_PERMISSIONS = {
  read: "legacy_import:read",
  run: "platform:legacy-import:run",
} as const satisfies Record<string, Permission>;

const stamps = {
  platform: "PLATFORM_APPROVED",
  group: "GROUP_APPROVED",
  finance: "FINANCE_APPROVED",
} as const satisfies Record<string, RollbackStamp>;

/** Rota da volta. A escrita nasce recusada: sem o serviço resolvido, 409/503. */
export function createLegacyRollbackRouter(
  resolveService?: LegacyRollbackServiceResolver,
  options: { readonly resolveAuthorization?: PersistentAuthorizationResolver } = {},
): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware(options));

  router.post(
    "/legacy-import/batches/:batchId/rollback/requests",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    handleAsyncRoute(async (request, response) => {
      const actor = request.actor;
      if (!actor || !request.tenantContext?.roles.some(isPlatformRole)) {
        throw new CoreSaasError(403, "FORBIDDEN", "platform_role_required", "Acesso não permitido.");
      }
      const body = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new TypeError("legacy_rollback_invalid_request");
      assertNoForbiddenRollbackField(body, ["expectedPhase", "reasonCode", "reasonNote", "clientActionId"]);
      if (body.expectedPhase !== "BEFORE_OPEN" && body.expectedPhase !== "AFTER_OPEN") {
        throw new TypeError("legacy_rollback_invalid_phase");
      }
      const batchId = readRollbackBatchId(request);
      const service = await resolveService?.();
      if (!service?.requestRollback) return sendError(response, 503, "legacy_rollback_unavailable");
      const result = await service.requestRollback(actor.tenantId, batchId, body.expectedPhase, {
        actorUserId: actor.userId,
        clientActionId: validateRollbackClientActionId(body.clientActionId),
        ...sanitizeRollbackReason(body.reasonCode, body.reasonNote),
      });
      sendResult(response, { data: result }, 200);
    }),
  );

  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/approvals",
    handleAsyncRoute(async (request, response) => {
      const actor = request.actor;
      if (!actor) throw new CoreSaasError(403, "FORBIDDEN", "session_required", "Acesso não permitido.");
      const body = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new TypeError("legacy_rollback_invalid_request");
      assertNoForbiddenRollbackField(body, ["kind", "reasonCode", "reasonNote", "clientActionId"]);
      if (typeof body.kind !== "string" || !Object.hasOwn(stamps, body.kind)) {
        throw new TypeError("legacy_rollback_invalid_stamp");
      }
      const stamp = stamps[body.kind as keyof typeof stamps];
      if (stamp === "PLATFORM_APPROVED" &&
          (!request.tenantContext?.roles.some(isPlatformRole) ||
          !request.tenantContext.permissions.includes(LEGACY_ROLLBACK_PERMISSIONS.run))) {
        throw new CoreSaasError(403, "FORBIDDEN", "platform_approval_required", "Acesso não permitido.");
      }
      const { batchId, rollbackId } = readRollbackParams(request);
      const service = await resolveService?.();
      if (!service?.approveRollback) return sendError(response, 503, "legacy_rollback_unavailable");
      const result = await service.approveRollback(actor.tenantId, batchId, rollbackId, stamp, {
        actorUserId: actor.userId,
        clientActionId: validateRollbackClientActionId(body.clientActionId),
        ...sanitizeRollbackReason(body.reasonCode, body.reasonNote),
      });
      sendResult(response, { data: result });
    }),
  );

  router.get(
    "/legacy-import/rollback/current",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.read),
    requirePermission("screen:tenant.legacyRollback"),
    handleAsyncRoute(async (request, response) => {
      const actor = request.actor;
      if (!actor) throw new CoreSaasError(403, "FORBIDDEN", "session_required", "Acesso não permitido.");
      const service = await resolveService?.();
      if (!service?.readCurrent) return sendError(response, 503, "legacy_rollback_unavailable");
      const current = await service.readCurrent(actor.tenantId, actor.userId);
      if (current === null) return sendResult(response, { data: null });
      const { operationsUnavailable, ...data } = current;
      const mayOperate = request.tenantContext?.roles.some(isPlatformRole) === true &&
        request.tenantContext.permissions.includes(LEGACY_ROLLBACK_PERMISSIONS.run);
      sendResult(response, { data: { ...data, operationsUnavailableForOperator: mayOperate && operationsUnavailable } });
    }),
  );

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
      assertNoForbiddenRollbackField(body, ["reasonCode", "reasonNote", "clientActionId"]);
      const reason = sanitizeRollbackReason(body.reasonCode, body.reasonNote);
      const service = await resolveService?.();
      if (!service) return sendError(response, 503, "legacy_rollback_unavailable");
      const result = await service.executeBeforeOpen(actor.tenantId, batchId, rollbackId, {
        actorUserId: actor.userId,
        reasonCode: reason.reasonCode,
        reasonNote: reason.reasonNote,
        clientActionId: body.clientActionId === undefined ? undefined : validateRollbackClientActionId(body.clientActionId),
      });
      sendResult(response, { data: result }, 200);
    }),
  );

  const advanceBeforeOpen = (eventType: BeforeOpenReopeningAction["eventType"]) =>
    handleAsyncRoute(async (request, response) => {
      const actor = request.actor;
      if (!actor) throw new CoreSaasError(403, "FORBIDDEN", "session_required", "Acesso não permitido.");
      if (eventType !== "LEGACY_REOPEN_AUTHORIZED" && !request.tenantContext?.roles.some(isPlatformRole)) {
        throw new CoreSaasError(403, "FORBIDDEN", "platform_role_required", "Acesso não permitido.");
      }
      const { batchId, rollbackId } = readRollbackParams(request);
      const body = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new TypeError("legacy_rollback_invalid_request");
      }
      const reasonFields = ["reasonCode", "reasonNote", "clientActionId"];
      const requiresConfirmation = eventType === "LEGACY_REOPEN_CONFIRMED";
      assertNoForbiddenRollbackField(body, requiresConfirmation ? [...reasonFields, "confirmationRef"] : reasonFields);
      const action: BeforeOpenReopeningAction = requiresConfirmation
        ? { eventType, confirmationRef: validateRollbackRef(body.confirmationRef, "confirmation_ref") }
        : { eventType };
      const service = await resolveService?.();
      if (!service?.advanceBeforeOpen) return sendError(response, 503, "legacy_rollback_unavailable");
      const result = await service.advanceBeforeOpen(actor.tenantId, batchId, rollbackId, action, {
        actorUserId: actor.userId,
        clientActionId: validateRollbackClientActionId(body.clientActionId),
        ...sanitizeRollbackReason(body.reasonCode, body.reasonNote),
      });
      sendResult(response, { data: result });
    });

  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/authorize-legacy-reopen",
    advanceBeforeOpen("LEGACY_REOPEN_AUTHORIZED"),
  );
  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/confirm-legacy-reopen",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    advanceBeforeOpen("LEGACY_REOPEN_CONFIRMED"),
  );
  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/finalize-before-open",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    advanceBeforeOpen("FINALIZED"),
  );

  const executeAfterOpen = (eventType: AfterOpenAction["eventType"]) =>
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
      const fields = ["reasonCode", "reasonNote", "clientActionId"];
      assertNoForbiddenRollbackField(body, eventType === "REENTRY_CONFIRMED" ? [...fields, "destinationRef"] : fields);
      const action: AfterOpenAction = eventType === "REENTRY_CONFIRMED" ? {
        eventType, factRef: validateRollbackRef(request.params.eventId, "event_ref"),
        destinationRef: validateRollbackRef(body.destinationRef, "destination_ref"),
      } : { eventType };
      const service = await resolveService?.();
      const execute = service?.executeAfterOpen?.bind(service);
      if (!execute) return sendError(response, 503, "legacy_rollback_unavailable");
      const context = {
        actorUserId: actor.userId,
        clientActionId: validateRollbackClientActionId(body.clientActionId),
        ...sanitizeRollbackReason(body.reasonCode, body.reasonNote),
      };
      const run = () => execute(actor.tenantId, batchId, rollbackId, action, context);
      const remeasure = service?.remeasureReconciliation?.bind(service, actor.tenantId, batchId, rollbackId, actor.userId);
      const result = await (eventType === "FINALIZED" ? finalizeWithMeasurement(run, remeasure) : run());
      sendResult(response, { data: result });
    });

  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/freeze-after-open",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    executeAfterOpen("WRITES_FROZEN"),
  );
  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/capture-after-open",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    executeAfterOpen("EVENTS_CAPTURED"),
  );
  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/events/:eventId/confirm-reentry",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    executeAfterOpen("REENTRY_CONFIRMED"),
  );
  router.post(
    "/legacy-import/batches/:batchId/rollback/:rollbackId/finalize-after-open",
    requirePermission(LEGACY_ROLLBACK_PERMISSIONS.run),
    executeAfterOpen("FINALIZED"),
  );

  return router;
}

function sendError(response: Response, status: number, code: string): void {
  response.status(status).json({ error: { code, message: code } });
}

function sendResult(response: Response, result: { readonly data: unknown }, status = 200): void {
  response.status(status).json({ data: result.data });
}