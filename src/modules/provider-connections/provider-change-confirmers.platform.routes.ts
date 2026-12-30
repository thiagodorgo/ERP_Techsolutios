import { Router, type Request, type RequestHandler, type Response } from "express";
import { withTenantRls } from "../../database/rls.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { requirePlatformPermission, resolvePlatformWriteContext } from "../platform/platform-permissions.js";
import { rejectWrite } from "./credential-write.js";
import { confirmerRepository } from "./provider-change-confirmers-prisma.repository.js";
import { sendConfirmerRefusal } from "./provider-change-confirmers.routes.js";
import type { ConfirmerAuthority } from "./provider-change-confirmers.repository.js";
import { confirmerId, ProviderChangeConfirmersService } from "./provider-change-confirmers.service.js";

async function execute(
  request: Request, response: Response, status: number,
  work: (service: ProviderChangeConfirmersService, actor: ConfirmerAuthority) => Promise<unknown>,
) {
  if (request.actor?.authType !== "jwt") {
    sendConfirmerRefusal(response, 403, "platform_actor_required");
    return;
  }
  const actor: ConfirmerAuthority = { basis: "platform", userId: request.actor.userId };
  try {
    const tenantId = confirmerId(readRouteParam(request.params.tenantId), "organization_not_found");
    const { prisma } = await import("../../database/prisma.js");
    const result = await withTenantRls(prisma, tenantId, async tx => {
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
      if (!tenant) return rejectWrite("organization_not_found", 404);
      return work(new ProviderChangeConfirmersService(confirmerRepository(tx, tenantId)), actor);
    });
    response.status(status).json(result);
  } catch (error) {
    if (error instanceof Error && "status" in error && typeof error.status === "number" &&
        [403, 404, 409, 422].includes(error.status) && /^[a-z_]+$/.test(error.message)) {
      if (error.status === 403 || error.status === 409) {
        sendConfirmerRefusal(response, error.status, error.message);
      } else {
        response.status(error.status).json({ error: error.message });
      }
      return;
    }
    throw error;
  }
}

export function createPlatformProviderChangeConfirmerRouter() {
  const router = Router();
  // Por rota, e não numa camada `use`: sob /platform toda camada com caminho começa pela permissão (plat-perm-censo).
  const noStore: RequestHandler = (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); };
  router.get("/tenants/:tenantId/provider-change-confirmers", noStore, requirePlatformPermission("platform:tenants:read"), handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, service => service.list(req.query.status));
  }));
  router.post("/tenants/:tenantId/provider-change-confirmers", noStore, resolvePlatformWriteContext, requirePlatformPermission("platform:users:create_admin"), handleAsyncRoute(async (req, res) => {
    await execute(req, res, 201, (service, actor) => service.designate(actor, req.body ?? {}));
  }));
  router.post("/tenants/:tenantId/provider-change-confirmers/:confirmerId/revoke", noStore, resolvePlatformWriteContext, requirePlatformPermission("platform:users:create_admin"), handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, (service, actor) => service.revoke(actor, readRouteParam(req.params.confirmerId), req.body ?? {}));
  }));
  return router;
}
