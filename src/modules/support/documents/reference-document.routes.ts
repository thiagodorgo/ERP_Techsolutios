import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../../core-saas/routes/http.js";
import { ReferenceDocumentController, type ReferenceDocumentServiceResolver } from "./reference-document.controller.js";
import { createDefaultReferenceDocumentService } from "./reference-document.service.js";

type ControllerResult = { readonly status?: number; readonly body?: unknown; readonly data?: unknown };

export const REFERENCE_DOCUMENT_PERMISSIONS = {
  read: "faq:read",
} as const;

export function createReferenceDocumentRouter(
  resolveService: ReferenceDocumentServiceResolver = createDefaultReferenceDocumentService,
): Router {
  const router = Router();
  const controller = new ReferenceDocumentController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // Manuais são documentos ESTÁTICOS do acervo (decisão 4 = C): só leitura, sem rota de escrita.
  router.get(
    "/reference-documents",
    requirePermission(REFERENCE_DOCUMENT_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.get(
    "/reference-documents/:documentId",
    requirePermission(REFERENCE_DOCUMENT_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}