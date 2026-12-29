import type { Request, Response, Router } from "express";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import type { ProviderChangeRequestsService } from "./provider-change-requests.service.js";

type ChangeStore = { withChangeRequests<T>(work: (service: ProviderChangeRequestsService) => Promise<T>): Promise<T> };
type Execute = (
  request: Request, response: Response, status: number | (() => number), work: (store: ChangeStore) => Promise<unknown>,
) => Promise<void>;

export function registerProviderChangeRequestRoutes(router: Router, execute: Execute): void {
  router.get("/provider-change-requests", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.withChangeRequests(service => service.list(req.query)));
  }));
  router.post("/provider-change-requests", handleAsyncRoute(async (req, res) => {
    // 201 no primeiro envio; 200 quando a mesma ação do cliente é repetida.
    let status = 201;
    await execute(req, res, () => status, async store => {
      const { replayed, request } = await store.withChangeRequests(service => service.create(req.body));
      if (replayed) status = 200;
      return request;
    });
  }));
  router.post("/provider-change-requests/:requestId/confirm", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.withChangeRequests(
      service => service.confirm(readRouteParam(req.params.requestId), req.body)));
  }));
  router.post("/provider-change-requests/:requestId/cancel", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.withChangeRequests(
      service => service.cancel(readRouteParam(req.params.requestId), req.body)));
  }));
}
