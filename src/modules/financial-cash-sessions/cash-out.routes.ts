import { Router } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { CashOutPaymentService } from "./cash-out-payment.service.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";

export type CashOutServiceResolver = () => Promise<Pick<CashOutPaymentService, "register">>;

/** Não montar no app até a F2 instalar a permissão definitiva e suas concessões. */
export function createCashOutRouter(resolveService: CashOutServiceResolver = defaultService): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  // A chave literal ainda não existe no catálogo nesta F1: o cast não concede nada e o portão falha fechado.
  router.post("/yard-cash-sessions/:cashSessionId/cash-outs",
    requirePermission("charging:settle"),
    requirePermission("screen:impound_settlement"),
    requirePermission("charging:cash_out" as Permission), // CASH_OUT_REGISTER_GATE
    handleAsyncRoute(async (request, response) => {
      const sessionId = readRouteParam(request.params.cashSessionId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
        throw new FinancialCashSessionError(400, "invalid_cash_session_id", "Caixa inválido.");
      }
      const result = await (await resolveService()).register(requireTenantContext(request), sessionId, (request.body ?? {}) as Record<string, unknown>);
      response.status(result.status === "pending" ? 202 : 201).json({ data: { id: result.id, status: result.status, entry: result.entryId ? { id: result.entryId } : null } });
    }),
  );
  return router;
}

let servicePromise: Promise<CashOutPaymentService> | undefined;
function defaultService(): Promise<CashOutPaymentService> {
  servicePromise ??= Promise.all([
    import("../../database/prisma.js"),
    import("./financial-cash-session-prisma.repository.js"),
  ]).then(([database, repository]) => new CashOutPaymentService(new repository.PrismaCashOutPaymentUow(database.prisma)));
  return servicePromise;
}
