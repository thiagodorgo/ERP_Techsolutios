import { Router } from "express";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { CepError, CepService } from "./cep.service.js";
import { createDefaultAddressSuggestionsService, type AddressSuggestionsService } from "./address-suggestions.service.js";

export function createGeoRouter(service = new CepService(), suggestions: AddressSuggestionsService = createDefaultAddressSuggestionsService()): Router {
  const router = Router();
  router.get("/geo/address-suggestions", tenantContextMiddleware, createPersistentRbacContextMiddleware(), requireAnyPermission(["work_orders:create", "work_orders:update"]), handleAsyncRoute(async (request, response) => {
    const query = request.query.q;
    if (typeof query !== "string" || query.length < 4 || query.length > 200) {
      response.status(400).json({ error: { code: "INVALID_QUERY" } });
      return;
    }
    response.json({ data: await suggestions.suggest(requireTenantContext(request).tenantId, query) });
  }));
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
