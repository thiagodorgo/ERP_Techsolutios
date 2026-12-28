import { Router, type Request } from "express";
import { z } from "zod";

import { resolveRequestActor } from "../auth/middleware/authenticated-actor.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { requirePlatformPermission } from "../platform/platform-permissions.js";
import { normalizePercentage } from "./payout-shares.js";
import { readPublishedPlatformMarginRules } from "./payout-platform-margin-prisma.repository.js";
import {
  createPayoutPlatformMarginReader,
  type PayoutPlatformMarginRuleView,
} from "./payout-platform-margin.service.js";
import { PayoutError } from "./payout.types.js";

export interface PayoutPlatformMarginRouteService {
  listRules(organizationId: string): Promise<readonly PayoutPlatformMarginRuleView[]>;
  createDraft(input: {
    organizationId: string;
    actorId: string;
    percentage: string;
    effectiveFrom: Date;
    reason: string;
  }): Promise<PayoutPlatformMarginRuleView>;
  activate(input: {
    organizationId: string;
    ruleId: string;
    actorId: string;
    contractConfirmed: true;
  }): Promise<PayoutPlatformMarginRuleView>;
}

const draftSchema = z.object({
  percentage: z.string(),
  effective_from: z.union([z.string().date(), z.string().datetime({ offset: true })])
    .transform((value) => new Date(value))
    .pipe(z.date()),
  reason: z.string().trim().min(1).max(500),
}).strict();

const activationSchema = z.object({
  contract_confirmed: z.unknown(),
}).strict();

export function createPayoutPlatformMarginRouter(
  service: Omit<PayoutPlatformMarginRouteService, "listRules"> & Partial<Pick<PayoutPlatformMarginRouteService, "listRules">>,
  readCurrentRules = createPayoutPlatformMarginReader(readPublishedPlatformMarginRules),
): Router {
  const router = Router();
  const rules = "/organizations/:organizationId/payout-margin-rules";
  const requireWrite = requirePlatformPermission("platform:billing:manage");

  router.get(
    rules,
    requirePlatformPermission("platform:billing:read"),
    handleAsyncRoute(async (request, response) => {
      const organizationId = readRouteParam(request.params.organizationId);
      const result = await (service.listRules ? service.listRules(organizationId) : readCurrentRules(organizationId));
      response.status(200).json({ data: result.map(toRuleDto) });
    }),
  );

  router.post(
    rules,
    requireWrite,
    handleAsyncRoute(async (request, response) => {
      const parsed = draftSchema.safeParse(request.body);
      if (!parsed.success) throw invalidBody();

      const result = await service.createDraft({
        organizationId: readRouteParam(request.params.organizationId),
        actorId: requireActorId(request),
        percentage: normalizePercentage(parsed.data.percentage),
        effectiveFrom: parsed.data.effective_from,
        reason: parsed.data.reason,
      });
      response.status(201).json({ data: toRuleDto(result) });
    }),
  );

  router.post(
    `${rules}/:ruleId/activate`,
    requireWrite,
    handleAsyncRoute(async (request, response) => {
      const parsed = activationSchema.safeParse(request.body);
      if (!parsed.success) throw invalidBody();
      if (parsed.data.contract_confirmed !== true) {
        throw new PayoutError(422, "contract_approval_required", "Confirm contract approval to activate the margin rule.");
      }

      const result = await service.activate({
        organizationId: readRouteParam(request.params.organizationId),
        ruleId: readRouteParam(request.params.ruleId),
        actorId: requireActorId(request),
        contractConfirmed: true,
      });
      response.status(200).json({ data: toRuleDto(result) });
    }),
  );

  return router;
}

function requireActorId(request: Request): string {
  const actorId = resolveRequestActor(request)?.userId;
  if (!actorId) throw new CoreSaasError(403, "FORBIDDEN", "platform_actor_required", "Platform actor is required.");
  return actorId;
}

function invalidBody(): PayoutError {
  return new PayoutError(422, "invalid_request", "Invalid payout margin request.");
}

function toRuleDto(rule: PayoutPlatformMarginRuleView) {
  return {
    id: rule.id,
    version: rule.version,
    status: rule.status,
    percentage: rule.percentage,
    effective_from: rule.effectiveFrom,
    effective_to: rule.effectiveTo,
    reason: rule.reason,
    contract_approved_at: rule.contractApprovedAt,
  };
}
