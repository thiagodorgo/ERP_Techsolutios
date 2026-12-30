import { Router } from "express";

import { canReadUserTarget, isSamePerson } from "../access-scope/user-access-scope.js";
import { resolveUsersReach } from "../access-scope/user-target-reach.js";
import { requirePermission, requireTenantContext } from "../middleware/rbac.middleware.js";
import type { ICoreSaasService } from "../services/core-saas-service.interface.js";
import { handleAsyncRoute, readRouteParam } from "./http.js";

export function createRolesRouter(service: ICoreSaasService): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission("roles.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const roles = await service.listRoles();
      if (request.query.include !== "userCounts" || !actor.permissions.includes("users.read")) {
        response.status(200).json({ data: roles });
        return;
      }

      const users = await service.listUsersForTenant(actor.tenantId);
      const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: users.map(({ id }) => id) });
      const userCounts = new Map<string, number>();
      for (const user of users) {
        if (!canReadUserTarget(reach.actorScope, reach.scopeOf(user.id), isSamePerson(user.id, actor.userId))) continue;
        for (const role of new Set(user.roles)) userCounts.set(role, (userCounts.get(role) ?? 0) + 1);
      }
      response.status(200).json({
        data: roles.map((role) => ({ ...role, userCount: userCounts.get(role.role) ?? 0 })),
      });
    }),
  );

  router.get(
    "/:role",
    requirePermission("roles.manage"),
    handleAsyncRoute(async (request, response) => {
      response.status(200).json({
        data: await service.getRoleDefinition(readRouteParam(request.params.role)),
      });
    }),
  );

  return router;
}
