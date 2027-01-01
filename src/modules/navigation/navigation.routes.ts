import { Router } from "express";
import { organizationShowsVehicles } from "../field-location/vehicle-position-access.js";

import { canReachWholeOrganization } from "../core-saas/access-scope/user-target-reach.js";
import { resolveRequestActor } from "../auth/middleware/authenticated-actor.middleware.js";
import {
  createPersistentRbacContextMiddleware,
  readDeniedPermissions,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser, isNavigationScope } from "./navigation.service.js";
import { composeEffectiveScreenPermissions, getAllowedScreenIds, getNavigationScreenRoutes } from "./screen-access.registry.js";
import type { NavigationScope } from "./navigation.types.js";

type NavigationRouterOptions = {
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
  readonly showsVehicles?: (tenantId: string) => Promise<boolean>;
  readonly reachesWholeOrganization?: typeof canReachWholeOrganization;
};

export function createNavigationRouter(
  service?: ICoreSaasService,
  options: NavigationRouterOptions = {},
): Router {
  const router = Router();

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware({
    resolveAuthorization: options.resolveAuthorization,
    allowPlatformControlPlaneContext: true,
  }));

  router.get(
    "/menu",
    handleAsyncRoute(async (request, response) => {
      const actor = resolveRequestActor(request);

      if (!actor) {
        response.status(401).json({
          error: {
            code: "AUTHENTICATION_REQUIRED",
            message: "Authentication is required to resolve navigation menu.",
          },
        });
        return;
      }

      const scope = parseScope(request.query.scope);
      const tenantContext = request.tenantContext;
      const resolvedTenantId = tenantContext?.tenantId || actor.tenantId;
      const tenantId = resolvedTenantId === "platform" ? undefined : resolvedTenantId;
      const enabledModules = await resolveEnabledModules(service, tenantId);
      const roles = tenantContext?.roles ?? actor.roles;
      const deniedPermissions = readDeniedPermissions(tenantContext);
      let permissions = composeEffectiveScreenPermissions(
        tenantContext?.permissions ?? [],
        enabledModules,
        deniedPermissions,
      );
      if (!tenantId || !await (options.showsVehicles ?? organizationShowsVehicles)(tenantId).catch(() => false)) {
        permissions = permissions.filter((key) => key !== "screen:telemetry.rastreamento" && key !== "screen:telemetry.quilometragem");
      }
      const userId = actor.userId;
      const requiresOrganizationReach = permissions.includes("authority_units:read")
        || permissions.includes("legacy_import:read");
      const organizationWide = tenantId && userId && requiresOrganizationReach
        ? await (options.reachesWholeOrganization ?? canReachWholeOrganization)(tenantId, userId).catch(() => false)
        : false;
      const menu = getMenuForCurrentUser({
        organizationWide,
        userId: actor.userId,
        tenantId,
        roles,
        permissions,
        deniedPermissions,
        enabledModules,
        ...(scope ? { scope } : {}),
      });

      response.status(200).json({
        data: menu,
        metadata: {
          generatedAt: new Date().toISOString(),
          ...(scope ? { scope } : {}),
          groups: [...new Set(menu.map((item) => item.group))],
          // Ω-ACESSO — conjunto governado pelo registry, para o gating dinâmico do sidebar.
          governedPaths: getGovernedNavigationPaths(),
          enabledModules: normalizeModuleKeys(enabledModules),
          allowedScreenIds: getAllowedScreenIds(permissions, enabledModules ?? []),
          screenRoutes: getNavigationScreenRoutes(deniedPermissions),
          // B-TELAS-PERMISSAO-POR-USUARIO-b — as CHAVES de tela efetivas (`screen:*`), já com deny aplicado e a
          // derivação por módulo+ação. É o que a web usa para decidir `can("screen:X")`: os ids de
          // `allowedScreenIds` não são bijeção com as chaves que as guardas antigas usam (ex.: `screen:billing_catalog`
          // → id `registry.serviceCatalog`; `screen:impound_settlement` sem id próprio). Sem bypass de administrador.
          effectivePermissions: [...permissions],
          allowedScreenPermissions: permissions.filter((permission) => permission.startsWith("screen:")),
        },
      });
    }),
  );

  return router;
}

function parseScope(queryValue: unknown): NavigationScope | undefined {
  const value = typeof queryValue === "string" ? queryValue.trim() : "";

  return value && isNavigationScope(value) ? value : undefined;
}

// B-SAN3-18 (P3) — `undefined` (sem serviço, sem organização, ator de plataforma ou leitura que falhou) agora quer dizer
// NEGAR: `filterNavigationByTenantModules` o trata como lista vazia, e só o núcleo e as entradas de plataforma aparecem.
// Antes, `undefined` liberava todos os itens de módulo (`P-NAV-MODULOS-NAO-RESOLVIDOS-LIBERA-MENU`).
async function resolveEnabledModules(
  service: ICoreSaasService | undefined,
  tenantId: string | undefined,
): Promise<readonly string[] | undefined> {
  if (!service || !tenantId || tenantId === "platform") {
    return undefined;
  }

  try {
    const tenant = await service.getTenantForActor(tenantId, tenantId);
    return tenant.modules;
  } catch {
    return undefined;
  }
}
