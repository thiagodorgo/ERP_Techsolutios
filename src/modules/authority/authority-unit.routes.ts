import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { AuthorityUnitController, type AuthorityUnitServiceResolver } from "./authority-unit.controller.js";
import { createDefaultAuthorityUnitService } from "./authority-unit.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// B-LEG-M09-02 — RBAC das unidades (§5.1/§5.3, permissões JÁ EXISTENTES do catálogo — nenhuma criada):
// `authority_units:read` → admins + 7 papéis legacy de leitura; `authority_units:create`/`:update` →
// admins + legacy_unit_manager + legacy_unit_authority_manager. manager/operator AUSENTES (sem decisão
// escrita do dono para incluí-los — §5.1 PROIBIDO).
export const AUTHORITY_UNIT_PERMISSIONS = {
  read: "authority_units:read",
  create: "authority_units:create",
  update: "authority_units:update",
} as const;

export function createAuthorityUnitRouter(
  resolveService: AuthorityUnitServiceResolver = createDefaultAuthorityUnitService,
): Router {
  const router = Router();
  const controller = new AuthorityUnitController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/authority-units",
    requirePermission(AUTHORITY_UNIT_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );
  router.post(
    "/authority-units",
    requirePermission(AUTHORITY_UNIT_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );
  router.get(
    "/authority-units/:unitId",
    requirePermission(AUTHORITY_UNIT_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );
  router.get(
    "/authority-units/:unitId/yards",
    requirePermission(AUTHORITY_UNIT_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listUnitYards(request));
    }),
  );
  router.put(
    "/authority-units/:unitId/yards",
    requirePermission(AUTHORITY_UNIT_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.replaceUnitYards(request));
    }),
  );
  // PATCH único: edição de campos E desativação lógica (is_active=false no corpo — A-4). Não há DELETE.
  router.patch(
    "/authority-units/:unitId",
    requirePermission(AUTHORITY_UNIT_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
