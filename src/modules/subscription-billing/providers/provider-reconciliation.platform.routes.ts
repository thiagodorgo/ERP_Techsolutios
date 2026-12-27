import { Router, type Request } from "express";

import { resolveRequestActor } from "../../auth/middleware/authenticated-actor.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../../core-saas/routes/http.js";
import { requirePlatformPermission } from "../../platform/platform-permissions.js";
import type { ProviderReconciliation } from "./provider-reconciliation.repository.js";
import { createDefaultProviderReconciliationService } from "./provider-reconciliation.service.js";

const actorId = (request: Request) => resolveRequestActor(request)?.userId ?? null;

export function createProviderReconciliationPlatformRouter(): Router {
  const router = Router();
  router.get(
    "/reconciliations",
    requirePlatformPermission("platform:billing:read"),
    handleAsyncRoute(async (_request, response) => {
      const service = await createDefaultProviderReconciliationService();
      response.status(200).json({ data: (await service.list()).map(toDto) });
    }),
  );
  router.get(
    "/reconciliations/:id",
    requirePlatformPermission("platform:billing:read"),
    handleAsyncRoute(async (request, response) => {
      const service = await createDefaultProviderReconciliationService();
      response.status(200).json({ data: toDto(await service.get(readRouteParam(request.params.id))) });
    }),
  );
  router.post(
    "/reconciliations/:id/decision",
    requirePlatformPermission("platform:billing:settle"),
    handleAsyncRoute(async (request, response) => {
      const service = await createDefaultProviderReconciliationService();
      const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
      response.status(200).json({ data: toDto(await service.decide(readRouteParam(request.params.id), actorId(request), body.note)) });
    }),
  );
  return router;
}

function toDto(row: ProviderReconciliation) {
  return {
    id: row.id,
    provider: row.provider,
    ledgerId: row.ledgerId,
    tenantId: row.tenantId,
    yardId: row.yardId,
    intentId: row.intentId,
    settlementId: row.feeBasis?.settlementId ?? null,
    providerChargeId: row.feeBasis?.providerChargeId ?? null,
    providerIntentId: row.feeBasis?.providerIntentId ?? null,
    platformAdjustmentCents: row.platformAdjustmentCents ?? null,
    platformPositionCents: row.platformPositionCents ?? null,
    feeLabel: row.actualProviderFeeCents === null ? "Tarifa real pendente" : null,
    evidenceStatus: row.feeBasis?.conflicts.length || row.legacyConflicts?.length ? "review" : row.feeBasis ? "linked" : "legacy",
    expectedProviderFeeCents: row.expectedProviderFeeCents,
    actualProviderFeeCents: row.actualProviderFeeCents,
    differenceCents: row.differenceCents,
    reason: row.reason,
    status: row.status,
    openedAt: row.openedAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}
