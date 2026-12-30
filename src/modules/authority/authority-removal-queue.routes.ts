import { Router, type RequestHandler } from "express";

import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireScreen, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { AuthorityRemovalQueueController, type AuthorityRemovalQueueServiceResolver } from "./authority-removal-queue.controller.js";
import { createDefaultAuthorityRemovalQueueService } from "./authority-removal-queue.service.js";
import { triagePhotoReadHandler } from "./authority-removal-photo-read.js";
import { AuthorityRemovalQueueError } from "./authority-removal-queue.types.js";

export const AUTHORITY_REMOVAL_PERMISSIONS = {
  read: "authority_removals:read",
  receive: "authority_removals:receive",
  claim: "work_orders:claim",
} as const;

type ControllerResult = { readonly body?: unknown; readonly data?: unknown };

// Pedidos de remoção enviados pelos órgãos: a fila, a triagem, o aceite e a junção. Toda rota recorta por pátio.
export function createAuthorityRemovalQueueRouter(
  resolveService: AuthorityRemovalQueueServiceResolver = createDefaultAuthorityRemovalQueueService,
  resolveAuthorization?: PersistentAuthorizationResolver,
): Router {
  const router = Router();
  const controller = new AuthorityRemovalQueueController(resolveService);
  const requireQueueScreen = requireScreen("screen:patios.authorityRemovals");

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware({ resolveAuthorization }));

  router.get("/authority-removals", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.read), requireQueueScreen, send((request) => controller.list(request)));
  // Antes das rotas com id: "preferences" não é um pedido.
  router.get("/authority-removals/preferences", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.read), requireQueueScreen, send((request) => controller.getPreference(request)));
  router.put("/authority-removals/preferences", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.read), requireQueueScreen, send((request) => controller.savePreference(request)));
  router.get("/authority-removals/claims", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.claim), send((request) => controller.listClaims(request)));
  router.get("/authority-removals/:callId", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.read), requireQueueScreen, send((request) => controller.get(request)));
  router.get("/authority-removals/:callId/handoff", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.read), requireQueueScreen, send((request) => controller.handoff(request)));
  router.get("/authority-removals/:callId/options", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.receive), requireQueueScreen, send((request) => controller.options(request)));
  const readPhoto = triagePhotoReadHandler(requireTenantContext);
  router.get("/authority-removals/:callId/photos", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.receive), requireQueueScreen, readPhoto);
  router.get("/authority-removals/:callId/photos/:photoRef", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.receive), requireQueueScreen, readPhoto);
  router.patch("/authority-removals/:callId/triage", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.receive), requireQueueScreen, send((request) => controller.triage(request)));
  router.post("/authority-removals/:callId/receive", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.receive), requireQueueScreen, send((request) => controller.receive(request)));
  router.post("/authority-removals/:callId/claim", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.claim), send((request) => controller.claim(request)));
  router.post("/authority-removals/:callId/merge", requirePermission(AUTHORITY_REMOVAL_PERMISSIONS.receive), requireQueueScreen, send((request) => controller.merge(request)));

  return router;
}

// O erro da triagem leva detalhe (o que falta, o pedido repetido, o estado novo); os demais seguem o tratamento comum.
function send(handler: (request: Parameters<RequestHandler>[0]) => Promise<ControllerResult>): RequestHandler {
  return handleAsyncRoute(async (request, response) => {
    try {
      const result = await handler(request);
      response.status(200).json(result.body ?? { data: result.data });
    } catch (error) {
      if (!(error instanceof AuthorityRemovalQueueError)) throw error;
      response.status(error.statusCode).json({
        error: { code: error.code, reason: error.reason, message: error.message, ...error.details },
      });
    }
  });
}
