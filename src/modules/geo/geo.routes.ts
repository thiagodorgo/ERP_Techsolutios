import { Router } from "express";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { ADDRESS_SUGGESTION_PERMISSIONS, AUTOCOMPLETE_MIN_CHARS, createDefaultAddressSuggestionsService, type AddressSuggestionsService } from "./address-suggestions.service.js";

export function createGeoRouter(suggestions: AddressSuggestionsService = createDefaultAddressSuggestionsService()): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get("/geo/address-suggestions", requireAnyPermission(ADDRESS_SUGGESTION_PERMISSIONS), handleAsyncRoute(async (request, response) => {
    const query = request.query.q;
    if (typeof query !== "string" || query.length < AUTOCOMPLETE_MIN_CHARS) {
      response.status(400).json({ error: { code: "INVALID_QUERY", reason: "query_too_short" } });
      return;
    }
    if (query.length > 200) {
      response.status(400).json({ error: { code: "INVALID_QUERY", reason: "query_too_long" } });
      return;
    }
    response.json({ data: await suggestions.suggest(requireTenantContext(request).tenantId, query) });
  }));
  return router;
}
