import type { Router } from "express";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import type { ProviderRouteExecutor } from "./provider.routes.js";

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
