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
      const context = requireTenantContext(request);
      // CA-F11-6-Y5 · alçada real de escrita: as MESMAS pré-condições do PATCH abaixo (sessão JWT irrestrita,
      // identidade do contexto autenticado e `users.manage` pela permissão que esta requisição resolveu).
      // Não provou tudo → falso: a aptidão nunca substitui a conferência da escrita.
      const actor = request.actor;
      const writeAuthority = Boolean(
        actor && actor.authType === "jwt" && !actor.sessionScope
        && actor.tenantId === context.tenantId && actor.userId === context.userId
        && context.permissions.includes("users.manage"),
      );
      const data = await personalDataStatusWithinReach(context, writeAuthority);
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
