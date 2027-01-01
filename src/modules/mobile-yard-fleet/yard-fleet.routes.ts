import { Router } from "express";
import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { assertYardFleetActor, readYardFleet } from "./yard-fleet.repository.js";

export function createMobileYardFleetRouter(options: {
  read?: typeof readYardFleet;
  resolveAuthorization?: PersistentAuthorizationResolver;
} = {}): Router {
  const router = Router();
  router.get("/", tenantContextMiddleware,
    createPersistentRbacContextMiddleware({ resolveAuthorization: options.resolveAuthorization }),
    handleAsyncRoute(async (request, response) => {
      const actor = request.tenantContext;
      if (!actor?.tenantId || !actor.userId || actor.userId === "anonymous") {
        throw new CoreSaasError(403, "FORBIDDEN", "tenant_required", "Acesso ao canal do pátio não permitido.");
      }
      assertYardFleetActor(actor);
      const yard = request.query.yard_id;
      if (yard !== undefined && (typeof yard !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(yard))) {
        throw new CoreSaasError(400, "INVALID_REQUEST", "invalid_yard_id", "Pátio inválido.");
      }
      response.setHeader("Cache-Control", "private, no-store");
      response.json({ data: await (options.read ?? readYardFleet)(actor, yard) });
    }));
  return router;
}
