import { Router, type Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { createPersistentRbacContextMiddleware, readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { titleOperationScreenDirections, titleRoutePermissions } from "../financial-titles/financial-title.access.js";
import { toFinancialTitleListDto } from "../financial-titles/financial-title.dto.js";
import { createDefaultFleetCardService, type FleetCardActor, type FleetCardService } from "./fleet-card.service.js";
import type { FleetCard } from "./fleet-card.types.js";

/** B-FROTA-INTERLIGADA F3 — cartões da frota e suas faturas. Sem permissão nova: quem lê contas a pagar vê, quem administra contas financeiras cadastra. */
export function createFleetCardRouter(resolveService: () => Promise<FleetCardService> = createDefaultFleetCardService): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  const readsPayables = requireAnyPermission(titleRoutePermissions("read"));

  router.get("/fleet-cards", readsPayables, handleAsyncRoute(async (request, response) => {
    const { items, canManage } = await (await resolveService()).list(actorOf(request));
    response.json({ items: items.map(toFleetCardDto), canManage });
  }));

  router.get("/fleet-cards/options", requirePermission("fuel_logs:read"), requirePermission("screen:fleet.fuel"), handleAsyncRoute(async (request, response) => {
    const items = await (await resolveService()).options(actorOf(request), request.query as Record<string, unknown>);
    response.json({ items: items.map((item) => ({ ...item, lastDigits: item.lastDigits ?? null })) });
  }));

  router.get("/fleet-cards/invoices", readsPayables, handleAsyncRoute(async (request, response) => {
    const { items, summary, total, limit, offset } = await (await resolveService()).listInvoices(actorOf(request), request.query as Record<string, unknown>);
    response.json({
      items: items.map((item) => ({ ...item, lastDigits: item.lastDigits ?? null, yardId: item.yardId ?? null, yardName: item.yardName ?? null })),
      summary,
      pagination: { limit, offset, total },
    });
  }));

  router.get("/fleet-cards/invoices/titles", readsPayables, handleAsyncRoute(async (request, response) => {
    const actor = actorOf(request);
    const result = await (await resolveService()).listInvoiceTitles(actor, request.query as Record<string, unknown>);
    response.json(toFinancialTitleListDto(result, actor.permissions.includes("parties:read_personal")));
  }));

  router.post("/fleet-cards", requirePermission("financial_accounts:create"), handleAsyncRoute(async (request, response) => {
    const card = await (await resolveService()).create(actorOf(request), (request.body ?? {}) as Record<string, unknown>);
    await audit(request, "fleet_card.created", card);
    response.status(201).json({ data: toFleetCardDto(card) });
  }));

  router.patch("/fleet-cards/:fleetCardId", requirePermission("financial_accounts:update"), handleAsyncRoute(async (request, response) => {
    const card = await (await resolveService()).update(actorOf(request), readRouteParam(request.params.fleetCardId), (request.body ?? {}) as Record<string, unknown>);
    await audit(request, "fleet_card.updated", card);
    response.json({ data: toFleetCardDto(card) });
  }));

  return router;
}

function actorOf(request: Request): FleetCardActor {
  const context = requireTenantContext(request);
  const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
  return { ...actor, screenedDirections: titleOperationScreenDirections(actor) } as FleetCardActor;
}

export function toFleetCardDto(card: FleetCard) {
  return {
    id: card.id, label: card.label, operatorName: card.operatorName, lastDigits: card.lastDigits ?? null,
    closingDay: card.closingDay, dueDay: card.dueDay, isActive: card.isActive,
    createdAt: card.createdAt.toISOString(), updatedAt: card.updatedAt.toISOString(),
  };
}

/** §2.8 — a trilha guarda as regras do cartão, nunca apelido nem finais. */
async function audit(request: Request, action: string, card: FleetCard): Promise<void> {
  await recordRequestAuditBestEffort(request, {
    action, resourceType: "fleet_card", resourceId: card.id, outcome: "success", severity: "info",
    metadata: { closingDay: card.closingDay, dueDay: card.dueDay, isActive: card.isActive },
  });
}
