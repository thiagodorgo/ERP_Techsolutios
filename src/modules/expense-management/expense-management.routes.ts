import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { ExpenseManagementController, type ExpenseManagementServiceResolver } from "./expense-management.controller.js";
import { createDefaultExpenseManagementService } from "./expense-management.service.js";
import { registerExpenseReceiptRoutes } from "./expense-receipt.routes.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const EXPENSE_MANAGEMENT_PERMISSIONS = {
  reportRead: "expense_report:read",
  reportReadOwn: "expense_report:read_own",
  reportCreate: "expense_report:create",
  reportUpdate: "expense_report:update",
  reportSubmit: "expense_report:submit",
  approveManager: "expense_report:approve_manager",
  approveFinance: "expense_report:approve_finance",
  returnReport: "expense_report:return",
  rejectReport: "expense_report:reject",
  policyRead: "expense_policy:read",
  policyWrite: "expense_report:approve_finance",
  syncWrite: "expense_sync:write",
} as const;

export function createExpenseManagementRouter(
  resolveService: ExpenseManagementServiceResolver = createDefaultExpenseManagementService,
): Router {
  const router = Router();
  const controller = new ExpenseManagementController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // B-RDV-COMPROVANTE (§G.3) — upload/leitura do comprovante do item de despesa. Registrado ANTES
  // das rotas de relatório para o path com /receipt não cair em handlers mais genéricos.
  registerExpenseReceiptRoutes(router);

  router.get(
    "/expense-policies",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.policyRead),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listPolicies(request));
    }),
  );

  const canWritePolicy = [
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.policyRead),
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.policyWrite),
  ];
  router.post(
    "/expense-policies",
    ...canWritePolicy,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.writePolicy(request));
    }),
  );
  router.patch(
    "/expense-policies/:policyId",
    ...canWritePolicy,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.writePolicy(request, readRouteParam(request.params.policyId)));
    }),
  );

  router.get(
    "/expense-categories",
    requireAnyPermission([
      EXPENSE_MANAGEMENT_PERMISSIONS.policyRead,
      EXPENSE_MANAGEMENT_PERMISSIONS.reportRead,
      EXPENSE_MANAGEMENT_PERMISSIONS.reportReadOwn,
      EXPENSE_MANAGEMENT_PERMISSIONS.reportCreate,
    ]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listCategories(request));
    }),
  );

  router.get(
    "/expense-reports",
    requireAnyPermission([
      EXPENSE_MANAGEMENT_PERMISSIONS.reportRead,
      EXPENSE_MANAGEMENT_PERMISSIONS.reportReadOwn,
    ]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listReports(request));
    }),
  );

  router.post(
    "/expense-reports",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportCreate),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createReport(request));
    }),
  );

  router.get(
    "/expense-reports/:reportId",
    requireAnyPermission([
      EXPENSE_MANAGEMENT_PERMISSIONS.reportRead,
      EXPENSE_MANAGEMENT_PERMISSIONS.reportReadOwn,
    ]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getReport(request));
    }),
  );

  router.patch(
    "/expense-reports/:reportId",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportUpdate),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.updateReport(request));
    }),
  );

  router.post(
    "/expense-reports/:reportId/items",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportUpdate),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.addItem(request));
    }),
  );

  router.post(
    "/expense-reports/:reportId/submit",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportSubmit),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.submitReport(request));
    }),
  );

  router.post(
    "/expense-reports/:reportId/manager-approval",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportRead),
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.approveManager),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.approveReportAsManager(request));
    }),
  );

  router.post(
    "/expense-reports/:reportId/return",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportRead),
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.returnReport),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.decideReport(request, "return"));
    }),
  );

  router.post(
    "/expense-reports/:reportId/rejection",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportRead),
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.rejectReport),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.decideReport(request, "reject"));
    }),
  );

  router.post(
    "/expense-reports/:reportId/finance-approval",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.reportRead),
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.approveFinance),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.decideReport(request, "approve_finance"));
    }),
  );

  router.post(
    "/mobile/sync/expense-actions",
    requirePermission(EXPENSE_MANAGEMENT_PERMISSIONS.syncWrite),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.syncExpenseActions(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
