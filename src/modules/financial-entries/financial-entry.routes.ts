import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { FinancialEntryController, type FinancialEntryServiceResolver } from "./financial-entry.controller.js";
import { createDefaultFinancialEntryService } from "./financial-entry.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const FINANCIAL_ENTRY_PERMISSIONS = {
  read: "financial_entries:read",
  create: "financial_entries:create",
  update: "financial_entries:update",
  reverse: "financial_entries:reverse",
} as const;

export function createFinancialEntryRouter(
  resolveService: FinancialEntryServiceResolver = createDefaultFinancialEntryService,
): Router {
  const router = Router();
  const controller = new FinancialEntryController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/financial-entries",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  // B-SAN3-12a (§4.4) — a política de DESFAZER conciliação calculada PARA O ATOR (a tela só molda). Rota de 2
  // segmentos registrada ANTES de `/financial-entries/:financialEntryId` (senão o `:id` a capturaria → 400).
  router.get(
    "/financial-entries/reconciliation-policy",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reconciliationPolicy(request));
    }),
  );

  // B-SAN3-12a (§4.5) — agregado do extrato somado no servidor, buckets no fuso do negócio. Mesma regra de ordem.
  router.get(
    "/financial-entries/aggregate",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.aggregate(request));
    }),
  );

  router.get(
    "/financial-accounts/:financialAccountId/posting-yards",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.postingYards(request));
    }),
  );

  router.post(
    "/financial-entries",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/financial-entries/:financialEntryId",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/financial-entries/:financialEntryId",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  // DELETE lógico usa a permissão de update (não é remoção física — é mutação de estado via deleted_at).
  router.delete(
    "/financial-entries/:financialEntryId",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.delete(request));
    }),
  );

  // ESTORNO — cria um contra-lançamento; a chave própria conserva os titulares de update na migração 03b.
  router.post(
    "/financial-entries/:financialEntryId/reverse",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.reverse),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reverse(request));
    }),
  );

  // RECONCILE (Ω4-5) — conciliação bancária (mutação de estado do lançamento): reusa a permissão de update
  // (não cria permissão nova). Path de 3 segmentos, PATCH → não colide com PATCH /financial-entries/:id
  // (2 segmentos) nem com POST .../reverse.
  router.patch(
    "/financial-entries/:financialEntryId/reconcile",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reconcile(request));
    }),
  );

  // LIQUIDAÇÃO — pagar/receber é LANÇAR caixa contra um título: permissão de create. Path próprio (não
  // colide com o router de financial-titles: /financial-titles/:id/pay tem 3 segmentos, POST).
  router.post(
    "/financial-titles/:financialTitleId/pay",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.create, { screenByTitleDirection: true }),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.payTitle(request));
    }),
  );

  // SALDO computado da conta (SOMADO no backend). Path próprio (não colide com o router de
  // financial-accounts: /financial-accounts/:id/balance tem 3 segmentos).
  router.get(
    "/financial-accounts/:financialAccountId/balance",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.balance(request));
    }),
  );

  // B-LEG-M04-04 (F1) — extrato da conta com saldo_corrente_cents por linha + abertura/fechamento/saldo da
  // conta + totais (SOMADO no backend). Mesmo padrão do balance: 3 segmentos, permissão de leitura.
  router.get(
    "/financial-accounts/:financialAccountId/statement",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.statement(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
