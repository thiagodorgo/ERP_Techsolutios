import { Router } from "express";

import { resolveRequestActor } from "../auth/middleware/authenticated-actor.middleware.js";
import {
  createPersistentRbacContextMiddleware,
  readDeniedPermissions,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser, isNavigationScope } from "./navigation.service.js";
import { deriveScreenPermissions } from "./screen-access.registry.js";
import type { NavigationScope } from "./navigation.types.js";
import type { Permission } from "../core-saas/permissions/catalog.js";

type NavigationRouterOptions = {
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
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
      const basePermissions = tenantContext?.permissions ?? [];
      // M-01 (B-TELAS-PERMISSAO-POR-USUARIO-a) — a prática de produção que o resolvedor persistente
      // não consegue injetar (persistent-rbac-context.middleware.ts fica fora do PERMITIDO): funde o
      // padrão de tela derivado de módulo + ação ao conjunto efetivo, respeitando o deny individual
      // vigente (`readDeniedPermissions`). A catraca de módulo/ação segue no `getMenuForCurrentUser`.
      const deniedPermissions = new Set(readDeniedPermissions(tenantContext));
      const permissions = [...new Set([
        ...basePermissions,
        ...deriveScreenPermissions(basePermissions, enabledModules)
          .filter((permission) => !deniedPermissions.has(permission as Permission)),
      ])];
      const menu = getMenuForCurrentUser({
        userId: actor.userId,
        tenantId,
        roles,
        permissions,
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
