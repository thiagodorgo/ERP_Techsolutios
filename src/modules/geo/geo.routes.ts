import { Router } from "express";

import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { CepService } from "./cep.service.js";
import type { CepProvider } from "./cep.types.js";
import { ViaCepProvider } from "./via-cep.provider.js";

export type CepProviderResolver = () => CepProvider;

// B-LEG-M12-11 — GET /geo/cep/:cep autenticado (emenda ENDERECO-E-CEP). Qualquer ator autenticado
// consulta o CEP; o provedor default é o ViaCEP e os testes injetam um provedor falso.
export function createGeoRouter(resolveProvider: CepProviderResolver = () => new ViaCepProvider()): Router {
  const router = Router();
  // B-LEG-M12-11 — uma ÚNICA instância de CepService por router: o cache em memória do serviço
  // precisa atravessar requisições (A-02 da conferência); criar a instância dentro do handler fazia
  // cada requisição consultar o ViaCEP de novo.
  const service = new CepService(resolveProvider());
  router.use(tenantContextMiddleware);

  router.get(
    "/geo/cep/:cep",
    handleAsyncRoute(async (request, response) => {
      const actor = request.tenantContext;
      if (!actor?.userId || actor.userId === "anonymous") {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", message: "Authentication required." },
        });
        return;
      }

      const address = await service.lookup(readRouteParam(request.params.cep));
      response.status(200).json({ data: address });
    }),
  );

  return router;
}
