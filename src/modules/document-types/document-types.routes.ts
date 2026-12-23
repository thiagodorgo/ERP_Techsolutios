import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { DocumentTypeController, type DocumentTypeServiceResolver } from "./document-types.controller.js";
import { createDefaultDocumentTypeService } from "./document-types.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// B-LEG-M12-03 — permissão própria do cadastro de formas de pagamento: read/manage = FIN/GEST
// (finance + manager) e os admins por herança do catálogo.
export const DOCUMENT_TYPE_PERMISSIONS = {
  read: "document_types:read",
  manage: "document_types:manage",
} as const;

export function createDocumentTypeRouter(
  resolveService: DocumentTypeServiceResolver = createDefaultDocumentTypeService,
): Router {
  const router = Router();
  const controller = new DocumentTypeController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/document-types",
    requirePermission(DOCUMENT_TYPE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/document-types",
    requirePermission(DOCUMENT_TYPE_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/document-types/:documentTypeId",
    requirePermission(DOCUMENT_TYPE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/document-types/:documentTypeId",
    requirePermission(DOCUMENT_TYPE_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
