import type { Response, Router } from "express";
import { handleAsyncRoute, readRouteParam, sendRouteError } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import type { ProviderRouteExecutor } from "./provider.routes.js";

export function sendConfirmerRefusal(response: Response, status: 403 | 409, reason: string): void {
  const forbidden = status === 403;
  sendRouteError(response, new CoreSaasError(status, forbidden ? "FORBIDDEN" : "CONFLICT", reason,
    forbidden ? "Forbidden." : "Conflict."));
}

export function registerProviderChangeConfirmerRoutes(router: Router, execute: ProviderRouteExecutor) {
  router.get("/provider-change-confirmers", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.listConfirmers(req.query.status));
  }));
  router.post("/provider-change-confirmers", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 201, store => store.designateConfirmer(req.body ?? {}));
  }));
  router.post("/provider-change-confirmers/:confirmerId/revoke", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.revokeConfirmer(readRouteParam(req.params.confirmerId), req.body ?? {}));
  }));
}
