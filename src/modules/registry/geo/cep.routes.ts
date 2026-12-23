import { Router } from "express";

import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../../core-saas/routes/http.js";
import { CepService, createDefaultCepService } from "./cep.service.js";

type CepServiceResolver = () => Promise<CepService>;

export function createCepRouter(resolveService: CepServiceResolver = createDefaultCepService): Router {
  const router = Router();

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/geo/cep/:cep",
    requirePermission("geographic:read"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService();
      const address = await service.lookupByCep(readRouteParam(request.params.cep));
      response.status(200).json({ data: address });
    }),
  );

  return router;
}
