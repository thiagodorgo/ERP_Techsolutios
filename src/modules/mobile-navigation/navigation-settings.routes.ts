import { Router } from "express";
import { resolveRequestActor } from "../auth/middleware/authenticated-actor.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { requirePlatformPermission, resolvePlatformWriteContext } from "../platform/platform-permissions.js";
import { assertNavigationPlatformAdmin, createDefaultNavigationSettings, type NavigationSettingsService } from "./navigation-settings.js";
import { NavigationError } from "./navigation.types.js";

export function createNavigationSettingsRouter(resolveSettings: () => Promise<NavigationSettingsService> = createDefaultNavigationSettings): Router {
  const router = Router();
  const middleware = [tenantContextMiddleware, resolvePlatformWriteContext];
  router.get("/mobile-navigation", ...middleware, requirePlatformPermission("platform:modules:manage"), handleAsyncRoute(async (request, response) => {
    const actor = request.tenantContext ?? resolveRequestActor(request);
    if (!actor) throw new NavigationError(403, "platform_admin_required");
    response.setHeader("Cache-Control", "no-store");
    response.json({ data: await (await resolveSettings()).list(actor) });
  }));
  router.put("/mobile-navigation/:groupId", ...middleware, requirePlatformPermission("platform:modules:manage"), handleAsyncRoute(async (request, response) => {
    const actor = request.tenantContext ?? resolveRequestActor(request);
    if (!actor) throw new NavigationError(403, "platform_admin_required");
    assertNavigationPlatformAdmin(actor);
    const groupId = readRouteParam(request.params.groupId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId)) throw new NavigationError(400, "invalid_group_id");
    response.json({ data: await (await resolveSettings()).change(actor, groupId, request.body) });
  }));
  return router;
}
