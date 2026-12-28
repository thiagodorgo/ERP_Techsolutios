import { Router, type Request, type Response } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { YardError } from "../yard/yard.types.js";
import { rejectPlatformIdentities } from "./payout-platform-identity.js";
import { PayoutController, type PayoutServiceResolver } from "./payout.controller.js";
import { PayoutError } from "./payout.types.js";

export const PAYOUT_PERMISSIONS = { read: "payouts:read", manageRules: "payouts:manage_rules" } as const;

export function createPayoutRouter(resolvePayout?: PayoutServiceResolver): Router {
  const router = Router();
  const controller = new PayoutController(resolvePayout);
  // A pilha é limitada ao prefixo desta superfície: não intercepta outras rotas da API.
  router.use("/payouts/yards/:yardId", tenantContextMiddleware, createPersistentRbacContextMiddleware(), rejectPlatformIdentities);
  function handler(action: (request: Request) => Promise<unknown>, status = 200) {
    return handleAsyncRoute(async (request: Request, response: Response) => {
      try {
        response.status(status).json(await action(request));
      } catch (error) {
        if ((error instanceof PayoutError || error instanceof YardError) && error.statusCode === 404) {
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
  router.post("/payouts/yards/:yardId/rules", requirePermission(PAYOUT_PERMISSIONS.manageRules), handler((request) => controller.createRule(request), 201));
  router.post("/payouts/yards/:yardId/rules/:ruleId/activate", requirePermission(PAYOUT_PERMISSIONS.manageRules), handler((request) => controller.activateRule(request)));
  return router;
}
