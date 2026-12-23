import type { Request } from "express";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { PartyAddressServiceResolver } from "./party-address.service.js";

export class PartyAddressController {
  constructor(private readonly resolve: PartyAddressServiceResolver) {}
  async update(request: Request) {
    const service = await this.resolve();
    return { data: await service.update(requireTenantContext(request), readRouteParam(request.params.partyId), request.body as Record<string, unknown>) };
  }
}
