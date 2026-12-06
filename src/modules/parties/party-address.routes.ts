import { Router, type NextFunction, type Request, type Response } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { PartyAddressController } from "./party-address.controller.js";
import { createDefaultPartyAddressService, type PartyAddressServiceResolver } from "./party-address.service.js";
import { PartyError } from "./party.types.js";

export function createPartyAddressRouter(resolve: PartyAddressServiceResolver = createDefaultPartyAddressService) {
  const router = Router();
  const controller = new PartyAddressController(resolve);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.patch("/parties/:partyId/address", requirePermission("parties:update_address"), handleAsyncRoute(async (request, response) => {
    const result = await controller.update(request);
    response.status(200).json({ data: result.data });
  }));
  router.use("/parties", domainErrorHandler);
  return router;
}

function domainErrorHandler(error: unknown, _request: Request, response: Response, next: NextFunction) {
  if (error instanceof PartyError) { response.status(error.statusCode).json({ error: { code: error.code, reason: error.reason, message: error.message } }); return; }
  next(error);
}
