import { Router, type NextFunction, type Request, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { resolveRequestActor } from "../../auth/middleware/authenticated-actor.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../../core-saas/routes/http.js";
import { CepService, createDefaultCepService } from "./cep.service.js";

type CepServiceResolver = () => Promise<CepService>;

export function createCepRouter(resolveService: CepServiceResolver = createDefaultCepService): Router {
  const router = Router();

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // SEM PERMISSÃO DE PERFIL, por decisão do dono (D-DONO-2612-CEP-POR-TELA): a busca é liberada pela TELA; quem vê a
  // tela que cadastra endereço usa a busca. É dado público e só leitura; exige pessoa autenticada em uma organização.
  router.get(
    "/geo/cep/:cep",
    requireSignedInOrganization,
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService();
      const address = await service.lookupByCep(readRouteParam(request.params.cep));
      response.status(200).json({ data: address });
    }),
  );

  return router;
}

function requireSignedInOrganization(request: Request, response: Response, next: NextFunction): void {
  if (!resolveRequestActor(request)) {
    response.status(401).json({ error: { code: "UNAUTHORIZED", reason: "authentication_required", message: "Entre no sistema para continuar." } });
    return;
  }
  if (!request.tenantContext?.tenantId) {
    response.status(403).json({ error: { code: "FORBIDDEN", reason: "tenant_required", message: "Tenant context is required." } });
    return;
  }
  next();
}
