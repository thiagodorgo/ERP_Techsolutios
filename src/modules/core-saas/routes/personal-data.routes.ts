import type { Router } from "express";

import { requirePermission, requireTenantContext } from "../middleware/rbac.middleware.js";
import { personalDataStatusWithinReach } from "../services/personal-data.service.js";
import { handleAsyncRoute } from "./http.js";

export function registerPersonalDataRoutes(router: Router): void {
  router.get(
    "/personal-data-status",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const data = await personalDataStatusWithinReach(requireTenantContext(request));
      response.status(200).json({ data });
    }),
  );
}
