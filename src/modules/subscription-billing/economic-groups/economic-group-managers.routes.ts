import { Router, type Request } from "express";

import { SubscriptionBillingError } from "../plans/plan-types.js";
import { parseGroupManagerBody } from "./economic-group-managers.service.js";
import { handleAsyncRoute, readRouteParam } from "../../core-saas/routes/http.js";
import { requirePlatformPermission, resolvePlatformWriteContext } from "../../platform/platform-permissions.js";
import { createDefaultEconomicGroupManagersService } from "./economic-group-managers.factory.js";
import type { GroupManager } from "./economic-group-managers.repository.js";

export function createEconomicGroupManagersPlatformRouter(): Router {
  const router = Router();

  router.get("/economic-groups/:groupId/managers", requirePlatformPermission("platform:billing:read"), handleAsyncRoute(async (request, response) => {
    const service = await createDefaultEconomicGroupManagersService();
    response.status(200).json({ data: (await service.list(readRouteParam(request.params.groupId))).map(dto) });
  }));

  router.post("/economic-groups/:groupId/managers", resolvePlatformWriteContext, requirePlatformPermission("platform:users:create_admin"), handleAsyncRoute(async (request, response) => {
    const service = await createDefaultEconomicGroupManagersService();
    const actor = actorOf(request);
    const selection = parseGroupManagerBody(request.body);
    const manager = await service.grant({
      groupId: readRouteParam(request.params.groupId),
      actorUserId: actor.userId,
      ...(selection ? { selection } : {}),
    });
    response.status(201).json({ data: dto(manager) });
  }));

  router.delete("/economic-groups/:groupId/managers/:managerId", resolvePlatformWriteContext, requirePlatformPermission("platform:users:create_admin"), handleAsyncRoute(async (request, response) => {
    const service = await createDefaultEconomicGroupManagersService();
    await service.revoke(readRouteParam(request.params.groupId), readRouteParam(request.params.managerId), actorOf(request).userId);
    response.status(204).end();
  }));

  return router;
}

function dto(manager: GroupManager) { return { managerId: manager.id, grantedAt: manager.grantedAt.toISOString(), accounts: manager.accounts }; }
function actorOf(request: Request) {
  if (!request.actor?.userId) {
    throw new SubscriptionBillingError(403, "SUBSCRIPTION_BILLING_GROUP_MANAGER", "platform_actor_required", "Authenticated platform actor is required.");
  }
  return request.actor;
}
