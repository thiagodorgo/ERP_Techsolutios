import type { Request, Response, Router } from "express";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import type { ProviderStore } from "./provider-store.js";

type Execute = (
  request: Request, response: Response, status: number, work: (store: ProviderStore) => Promise<unknown>,
) => Promise<void>;

export function registerProviderAssignmentRoutes(router: Router, execute: Execute): void {
  router.get("/provider-assignments", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.withAssignments("provider_connections:read",
      service => service.listAssignments(req.query)));
  }));
  router.post("/provider-assignments", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.withAssignments("provider_connections:manage",
      service => service.assignYards(req.body)));
  }));
  router.post("/provider-assignments/end", handleAsyncRoute(async (req, res) => {
    await execute(req, res, 200, store => store.withAssignments("provider_connections:manage",
      service => service.endAssignments(req.body)));
  }));
}
