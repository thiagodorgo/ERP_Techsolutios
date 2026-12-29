import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { createDefaultLegacyPayoutHistoryService, type LegacyPayoutHistoryService } from "./legacy-payout-history.service.js";
import { parseEmptyLegacyPayoutQuery, parseLegacyPayoutId, parseLegacyPayoutListInput } from "./legacy-payout-history.validators.js";

export type LegacyPayoutHistoryServiceResolver = () => Promise<LegacyPayoutHistoryService>;

export class LegacyPayoutHistoryController {
  constructor(private readonly resolveService: LegacyPayoutHistoryServiceResolver = createDefaultLegacyPayoutHistoryService) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const input = parseLegacyPayoutListInput(request.query);
    const { groups, total, nextCursor } = await (await this.resolveService()).list(actor, input);
    return { data: groups, meta: { nextCursor, total } };
  }

  async get(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyLegacyPayoutQuery(request.query);
    const groupId = parseLegacyPayoutId(readRouteParam(request.params.groupId));
    return { data: await (await this.resolveService()).get(actor, groupId) };
  }
}
