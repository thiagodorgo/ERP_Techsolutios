import { Router, type NextFunction, type Request, type Response } from "express";

import { getAuthenticatedActor } from "../auth/middleware/authenticated-actor.middleware.js";
import type { AuthenticatedActor as SessionActor } from "../auth/types/auth.types.js";
import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireRole, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { parseLegacyImportRunInput, type LegacyImportRunInput } from "./legacy-import-run-input.js";

export type LegacyImportRunOperation = (
  actor: AuthenticatedActor,
  body: LegacyImportRunInput,
  response: Response,
  session: SessionActor,
) => void | Promise<void>;

type LegacyImportRunRouterOptions = {
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
};

const platformPermission = "platform:legacy-import:run";
const requirePlatformKey = requirePermission(platformPermission);
const requireOrganizationRole = requireRole("tenant_admin");
const requireOrganizationKey = requirePermission("legacy_import:run");

export function requireLegacyImportRun(request: Request, response: Response, next: NextFunction) {
  const context = request.tenantContext;
  if (getAuthenticatedActor(request) && context?.tenantId) {
    // Perfis acumulados podem satisfazer a autorização por qualquer um dos dois ramos.
    if (context.roles.includes("platform_admin") &&
        (context.permissions.includes(platformPermission) || !context.roles.includes("tenant_admin"))) {
      return requirePlatformKey(request, response, next);
    }

    if (context.tenantId !== "platform") {
      return requireOrganizationRole(request, response, () => {
        void requireOrganizationKey(request, response, next).catch(next);
      });
    }
  }

  response.status(403).json({
    error: {
      code: "FORBIDDEN",
      reason: "legacy_import_run_required",
      message: "Acesso não permitido.",
    },
  });
}

export function createLegacyImportRunRouter(
  run: LegacyImportRunOperation,
  options: LegacyImportRunRouterOptions = {},
): Router {
  const router = Router();
  router.post(
    "/legacy-import/run",
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware({
      ...options,
      allowPlatformControlPlaneContext: true,
    }),
    requireLegacyImportRun,
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const session = getAuthenticatedActor(request)!;
      const input = parseLegacyImportRunInput(request.body);
      await run(actor, input, response, session);
    }),
  );
  return router;
}
