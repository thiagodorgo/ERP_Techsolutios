import { Router, type Request, type Response } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { registerProviderAssignmentRoutes } from "./provider-assignments.routes.js";
import { registerProviderChangeConfirmerRoutes, sendConfirmerRefusal } from "./provider-change-confirmers.routes.js";
import { registerProviderChangeRequestRoutes } from "./provider-change-requests.routes.js";
import { ProviderStore } from "./provider-store.js";

async function execute(request: Request, response: Response, status: number | (() => number), work: (store: ProviderStore) => Promise<unknown>, confirmerRoute = false) {
  if (request.actor?.authType !== "jwt" || !request.tenantContext?.tenantId) {
    if (confirmerRoute) {
      sendConfirmerRefusal(response, 403, request.method === "POST" ? "group_manager_required" : "permission_required");
    } else {
      response.status(403).json({ error: "forbidden" });
    }
    return;
  }
  const actor = requireTenantContext(request);
  const { prisma } = await import("../../database/prisma.js");
  try {
    const result = await work(new ProviderStore(prisma, actor));
    response.status(typeof status === "number" ? status : status()).json(result);
  } catch (error) {
    if (error instanceof Error && "status" in error && typeof error.status === "number"
        && [403, 404, 409, 422, 503].includes(error.status) && /^[a-z_]+$/.test(error.message)) {
      if (confirmerRoute && (error.status === 403 || error.status === 409)) {
        const reason = request.method === "GET" && error.message === "forbidden" ? "permission_required" : error.message;
        sendConfirmerRefusal(response, error.status, reason);
      } else {
        response.status(error.status).json({ error: error.message });
      }
      return;
    }
    response.status(500).json({ error: "provider_storage_error" });
  }
}

export type ProviderRouteExecutor = typeof execute;

export function createProviderRouter() {
  const router = Router();
  router.use("/provider-connections", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, tenantContextMiddleware, createPersistentRbacContextMiddleware());
  router.use("/provider-assignments", tenantContextMiddleware, createPersistentRbacContextMiddleware());
  router.use("/provider-change-requests", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, tenantContextMiddleware, createPersistentRbacContextMiddleware());
  registerProviderAssignmentRoutes(router, execute);
  router.use("/provider-change-confirmers", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, tenantContextMiddleware, createPersistentRbacContextMiddleware());
  registerProviderChangeConfirmerRoutes(router, (req, res, status, work) => execute(req, res, status, work, true));
  registerProviderChangeRequestRoutes(router, execute);
  router.get("/provider-connections", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.list(req.query.includeAuthority === "1"));
  }));
  router.post("/provider-connections", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 201, store => store.create(req.body ?? {}));
  }));
  router.put("/provider-connections/:connectionId/credentials", handleAsyncRoute(async (req, res) => {
    res.set("Cache-Control", "no-store");
    await execute(req, res, 200, store => store.rotate(readRouteParam(req.params.connectionId), req.body ?? {}));
  }));
  router.post("/provider-connections/:connectionId/webhook-key", handleAsyncRoute(async (req, res) => {
    const connectionId = readRouteParam(req.params.connectionId);
    const body = req.body ?? {};
    if (Object.hasOwn(body, "confirmationId")) {
      await execute(req, res, 200, store => store.confirmWebhookKey(connectionId, body.confirmationId));
      return;
    }
    await execute(req, res, 201, store => store.rotateWebhookKey(connectionId));
  }));
  router.post("/provider-connections/:connectionId/activate", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.activate(readRouteParam(req.params.connectionId)));
  }));
  router.post("/provider-connections/:connectionId/default", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.setDefault(readRouteParam(req.params.connectionId)));
  }));
  router.post("/provider-connections/:connectionId/retire", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.retire(readRouteParam(req.params.connectionId), req.body?.reason));
  }));
  return router;
}
