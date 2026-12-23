import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { FinancialSettlementController, type FinancialSettlementServiceResolver } from "./financial-settlement.controller.js";
import { createDefaultFinancialSettlementService } from "./financial-settlement.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// B-LEG-M04-03a (§5.1) — o portão da lista de liquidações é a chave de LEITURA de lançamento: nenhuma
// permissão nova nasce na 03a (a chave do estorno é da fatia 03b). O recorte de lado (canActOnTitle)
// roda no serviço — o backend é a autoridade final; a classe de módulo (finance) fica no gate.
export const FINANCIAL_SETTLEMENT_PERMISSIONS = {
  read: "financial_entries:read",
} as const;

export function createFinancialSettlementRouter(
  resolveService: FinancialSettlementServiceResolver = createDefaultFinancialSettlementService,
): Router {
  const router = Router();
  const controller = new FinancialSettlementController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // GET /financial-settlements?view=received|paid — Recebidos (financeiro-008) e Pagos (financeiro-012).
  // O caminho COMPLETO vive dentro do router: o mount no app.ts é em "/api/v1" (emenda em-m0403a-q4-870,
  // passo 8 corrigido).
  router.get(
    "/financial-settlements",
    requirePermission(FINANCIAL_SETTLEMENT_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}