import { Router, type Response } from "express";
import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { ProcessPartyController, type ProcessPartyServiceResolver } from "./process-party.controller.js";
import { createDefaultProcessPartyService } from "./process-party.service.js";

// B-LEG-M08-03 — pessoas do processo (dossiê). impound:read lê (mascarado sem parties:read_personal);
// impound:update registra/encerra papel. O backend é a autoridade; a máscara é do servidor (D5).
export function createProcessPartyRouter(
  resolve: ProcessPartyServiceResolver = createDefaultProcessPartyService,
  resolveAuthorization?: PersistentAuthorizationResolver,
) {
  const r = Router(), c = new ProcessPartyController(resolve);
  const routeContext = [
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware({ resolveAuthorization }),
  ] as const;

  r.get("/impound-processes/:processId/parties", ...routeContext, requirePermission("impound:read"), handleAsyncRoute(async (q, s) => send(s, await c.list(q))));
  r.get("/impound-processes/:processId/parties/insights", ...routeContext, requirePermission("impound:read"), handleAsyncRoute(async (q, s) => send(s, await c.insights(q))));
  r.post("/impound-processes/:processId/parties", ...routeContext, requirePermission("impound:update"), handleAsyncRoute(async (q, s) => send(s, await c.register(q))));
  r.post("/impound-processes/:processId/parties/:roleId/end", ...routeContext, requirePermission("impound:update"), handleAsyncRoute(async (q, s) => send(s, await c.end(q))));
  return r;
}

function send(res: Response, result: { status?: number; data?: unknown }) {
  res.status(result.status ?? 200).json({ data: result.data });
}
