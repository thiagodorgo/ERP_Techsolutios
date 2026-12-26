import { Router } from "express";

import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission } from "../../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../../core-saas/routes/http.js";
import { CEP_LOOKUP_PERMISSIONS } from "./cep.permissions.js";
import { CepService, createDefaultCepService } from "./cep.service.js";

type CepServiceResolver = () => Promise<CepService>;

export function createCepRouter(resolveService: CepServiceResolver = createDefaultCepService): Router {
  const router = Router();

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // Quem preenche endereço em alguma tela busca o CEP; basta uma das permissões dessas telas.
  router.get(
    "/geo/cep/:cep",
    requireAnyPermission(CEP_LOOKUP_PERMISSIONS),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService();
      const address = await service.lookupByCep(readRouteParam(request.params.cep));
      response.status(200).json({ data: address });
    }),
  );

  return router;
}
