import { Router } from "express";
import { getAuthenticatedActor } from "../auth/middleware/authenticated-actor.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { CepError, CepService } from "./cep.service.js";

export function createGeoRouter(service = new CepService()): Router {
  const router = Router();
  router.get("/geo/cep/:cep", handleAsyncRoute(async (request, response) => {
    // ENDERECO-E-CEP (item 1) — o CEP é serviço autenticado: sem JWT a rota recusa 401 antes de qualquer consulta.
    if (!getAuthenticatedActor(request)) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." } });
      return;
    }
    try {
      response.json({ data: await service.lookup(String(request.params.cep ?? "")) });
    } catch (error) {
      if (error instanceof CepError) {
        response.status(error.statusCode).json({ error: { code: "CEP_LOOKUP_FAILED", reason: error.reason, message: error.message } });
        return;
      }
      throw error;
    }
  }));
  return router;
}
