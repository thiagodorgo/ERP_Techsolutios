import type { Router } from "express";

import { requirePermission, requireTenantContext } from "../middleware/rbac.middleware.js";
import { completePersonalDataWithinReach, personalDataStatusWithinReach } from "../services/personal-data.service.js";
import { CoreSaasError } from "../types/core-saas.types.js";
import { handleAsyncRoute, readRouteParam } from "./http.js";

export function registerPersonalDataRoutes(router: Router): void {
  router.get(
    "/personal-data-status",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const data = await personalDataStatusWithinReach(requireTenantContext(request));
      response.status(200).json({ data });
    }),
  );

  router.patch(
    "/:userId/personal-data",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const context = requireTenantContext(request);
      const actor = request.actor;
      if (!actor || actor.authType !== "jwt" || actor.tenantId !== context.tenantId || actor.userId !== context.userId) {
        throw new CoreSaasError(401, "UNAUTHORIZED", "authentication_required", "Authentication required.");
      }
      if (actor.sessionScope) {
        const reason = actor.sessionScope === "password_change" ? "password_change_required" : "personal_data_restricted";
        throw new CoreSaasError(403, "FORBIDDEN", reason, "An unrestricted session is required.");
      }
      const data = await completePersonalDataWithinReach(context, readRouteParam(request.params.userId), request.body);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );
}
