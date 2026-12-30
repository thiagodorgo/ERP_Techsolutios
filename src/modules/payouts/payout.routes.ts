import { Router, type Request, type Response } from "express";
import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { FiscalError } from "../fiscal/fiscal.types.js";
import { YardError } from "../yard/yard.types.js";
import { rejectPlatformIdentities } from "./payout-platform-identity.js";
import { PayoutLedgerController, type PayoutLedgerResolver, type PayoutReconciliationResolver, type PayoutHoldReleaseResolver, createDefaultPayoutHoldService, createDefaultPayoutReconciliationService } from "./payout-ledger.controller.js";
import { PayoutController, PayoutWriteController, type PayoutServiceResolver } from "./payout.controller.js";
import { PayoutError } from "./payout.types.js";

export const PAYOUT_PERMISSIONS = { read: "payouts:read", manageRules: "payouts:manage_rules" } as const;

export function createPayoutRouter(
  resolvePayout?: PayoutServiceResolver,
  resolveLedger?: PayoutLedgerResolver,
  resolveAuthorization?: PersistentAuthorizationResolver,
  resolveReconciliation?: PayoutReconciliationResolver,
  resolveHold?: PayoutHoldReleaseResolver,
): Router {
  const router = Router();
  const controller = new PayoutController(resolvePayout);
  const ledger = new PayoutLedgerController(resolveLedger, resolveReconciliation);
  const write = new PayoutWriteController(
    resolveReconciliation ?? createDefaultPayoutReconciliationService,
    resolveHold ?? createDefaultPayoutHoldService,
  );
  // A pilha é limitada ao prefixo desta superfície: não intercepta outras rotas da API.
  router.use("/payouts/yards/:yardId", tenantContextMiddleware, createPersistentRbacContextMiddleware(), rejectPlatformIdentities);
  function handler(action: (request: Request) => Promise<unknown>, status = 200) {
    return handleAsyncRoute(async (request: Request, response: Response) => {
      try {
        response.status(status).json(await action(request));
      } catch (error) {
        if ((error instanceof PayoutError || error instanceof YardError || error instanceof FiscalError) && error.statusCode === 404) {
          throw new PayoutError(404, "not_found", "Payout resource was not found.");
        }
        throw error;
      }
    });
  }
  router.get("/payouts/yards/:yardId/recipients", requirePermission(PAYOUT_PERMISSIONS.read), handler((request) => controller.listRecipients(request)));
  router.post("/payouts/yards/:yardId/recipients", requirePermission(PAYOUT_PERMISSIONS.manageRules), handler((request) => controller.createRecipient(request), 201));
  router.post("/payouts/yards/:yardId/recipients/:recipientId/confirm-account", requirePermission(PAYOUT_PERMISSIONS.manageRules), handler((request) => controller.confirmRecipient(request)));
  router.get("/payouts/yards/:yardId/rules", requirePermission(PAYOUT_PERMISSIONS.read), handler((request) => controller.getRule(request)));
  router.get("/payouts/yards/:yardId/rules/history", requirePermission(PAYOUT_PERMISSIONS.read), handler((request) => controller.listRuleHistory(request)));
  router.get("/payouts/yards/:yardId/tax-profile", requirePermission(PAYOUT_PERMISSIONS.read), handler((request) => controller.listYardTaxProfile(request)));
  router.post("/payouts/yards/:yardId/tax-profile", requirePermission(PAYOUT_PERMISSIONS.manageRules), handler((request) => controller.createYardTaxProfileDraft(request), 201));
  router.post("/payouts/yards/:yardId/rules", requirePermission(PAYOUT_PERMISSIONS.manageRules), handler((request) => controller.createRule(request), 201));
  router.post("/payouts/yards/:yardId/rules/:ruleId/activate", requirePermission(PAYOUT_PERMISSIONS.manageRules), handler((request) => controller.activateRule(request)));
  // Leitura dos repasses da organização; `yards` acima tem um segmento a mais e nunca cai em `:payoutId`.
  const ledgerAccess = [
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware(resolveAuthorization ? { resolveAuthorization } : {}),
    rejectPlatformIdentities,
    requirePermission(PAYOUT_PERMISSIONS.read),
    requirePermission("screen:finance.payouts"),
  ];
  router.get("/payouts", ...ledgerAccess, handler((request) => ledger.list(request)));
  router.get("/payouts/summary", ...ledgerAccess, handler((request) => ledger.summary(request)));
  router.get("/payouts/reconciliation/:intentId", ...ledgerAccess, handler((request) => ledger.reconciliation(request)));
  router.get("/payouts/:payoutId", ...ledgerAccess, handler((request) => ledger.get(request)));
  // B-LEG-M05-03 F3 escrita — retorno oficial à mão, solicitação de release e confirmação de
  // caso de devolução. `payouts:reconcile` no backend; escopo de organização/pátio no serviço.
  const payoutWriteAccess = [
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware(resolveAuthorization ? { resolveAuthorization } : {}),
    rejectPlatformIdentities,
    requirePermission("payouts:reconcile"),
  ];
  router.post("/payouts/charges/:chargeId/refunds", ...payoutWriteAccess, handleAsyncRoute(async (request, response) => {
    const view = await write.requestRefund(request);
    response.status(view.replay ? 200 : 202).json(view);
  }));
  router.post("/payouts/holds/:holdId/releases", ...payoutWriteAccess, handleAsyncRoute(async (request, response) => {
    response.status(201).json(await write.releaseHold(request));
  }));
  router.post("/payouts/duplicate-refund-cases/:caseId/confirm", ...payoutWriteAccess, handleAsyncRoute(async (request, response) => {
    response.status(200).json(await write.confirmDuplicateRefundCase(request));
  }));
  router.post("/payouts/reconciliation/:intentId", ...payoutWriteAccess, handleAsyncRoute(async (request, response) => {
    const view = await write.reconcileIntent(request);
    // Conferência pendente responde 202; replay/registro respondem 200.
    response.status(view.state === "needs_review" ? 202 : 200).json(view);
  }));
  return router;
}
