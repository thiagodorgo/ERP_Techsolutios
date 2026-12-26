import { Router } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { createDefaultYardGroupService, type YardGroup, type YardGroupService } from "./yard-group.service.js";

type YardGroupServiceResolver = () => Promise<YardGroupService>;

// B-CADASTROS-COMPLETOS (F3) — grupo de pátios: GET (listar), POST (criar) e PATCH (renomear/desativar).
// SEM rota de apagar (desativação lógica). Permissões reusa a família yard (zero chave nova — T13).
export function createYardGroupRouter(resolveService: YardGroupServiceResolver = createDefaultYardGroupService): Router {
  const router = Router();

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/yard-groups",
    requirePermission("yard:read"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService();
      const groups = await service.list(requireTenantContext(request));
      response.json({ data: groups.map(toYardGroupDto) });
    }),
  );

  router.post(
    "/yard-groups",
    requirePermission("yard:create"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService();
      const group = await service.create(requireTenantContext(request), (request.body ?? {}) as Record<string, unknown>);
      response.status(201).json({ data: toYardGroupDto(group) });
    }),
  );

  router.patch(
    "/yard-groups/:groupId",
    requirePermission("yard:update"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveService();
      const group = await service.update(
        requireTenantContext(request),
        readRouteParam(request.params.groupId),
        (request.body ?? {}) as Record<string, unknown>,
      );
      response.json({ data: toYardGroupDto(group) });
    }),
  );

  return router;
}

// §allowlist: tenant_id NUNCA é exposto (resolvido pelo ator autenticado).
function toYardGroupDto(group: YardGroup) {
  return {
    id: group.id,
    name: group.name,
    active: group.active,
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
  };
}