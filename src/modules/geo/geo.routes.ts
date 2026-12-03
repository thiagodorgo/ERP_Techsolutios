import { Router } from "express";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { CepError, CepService } from "./cep.service.js";

export function createGeoRouter(service = new CepService()): Router {
  const router = Router();
  router.get("/geo/cep/:cep", handleAsyncRoute(async (request, response) => {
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
