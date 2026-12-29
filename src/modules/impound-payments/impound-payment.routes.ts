import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { ImpoundPaymentController, type ImpoundPaymentServiceResolver } from "./impound-payment.controller.js";
import { createDefaultImpoundPaymentService } from "./impound-payment.service.js";
import { M03_POWER_PERMISSIONS, M03_SCREEN_PERMISSIONS } from "../charging/m03-access.contract.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
};

// B-PATIO-REC-01 (v3 §6.1) — cobrança on-line da taxa de pátio. Montado como o charge.routes.ts.
// charging:online_payment = gerar a cobrança (mesma distribuição de charging:settle: gestão + admins; nunca operator).
// impound:read           = ler a cobrança viva e o histórico do processo (leitura da custódia).
// Cancelar, devolver, classificar e as demais ações nascem no REC-02a/REC-02b. Paths de 3 segmentos sem colisão com o
// impound (/events, /verify, /spot, …), o charging (/charges…) nem o release (/release…).
export const IMPOUND_PAYMENT_PERMISSIONS = {
  read: M03_POWER_PERMISSIONS.readPayment,
  create: "charging:online_payment",
} as const;

export function createImpoundPaymentRouter(
  resolveService: ImpoundPaymentServiceResolver = createDefaultImpoundPaymentService,
  resolveAuthorization?: PersistentAuthorizationResolver,
): Router {
  const router = Router();
  const controller = new ImpoundPaymentController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware(resolveAuthorization ? { resolveAuthorization } : {}));

  router.get(
    "/impound-processes/:processId/online-payment",
    requirePermission(IMPOUND_PAYMENT_PERMISSIONS.read),
    requirePermission(M03_SCREEN_PERMISSIONS.onlinePayment),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getLive(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/online-payments",
    requirePermission(IMPOUND_PAYMENT_PERMISSIONS.read),
    requirePermission(M03_SCREEN_PERMISSIONS.onlinePayment),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/online-payment",
    requirePermission(IMPOUND_PAYMENT_PERMISSIONS.create),
    requirePermission(M03_SCREEN_PERMISSIONS.onlinePayment),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/online-payment/reissue",
    requirePermission(IMPOUND_PAYMENT_PERMISSIONS.create),
    requirePermission(M03_SCREEN_PERMISSIONS.onlinePayment),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request, true));
    }),
  );
  router.post(
    "/impound-processes/:processId/online-payment/requery",
    requirePermission(M03_POWER_PERMISSIONS.requeryPayment),
    requirePermission(M03_SCREEN_PERMISSIONS.onlinePayment),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.requery(request));
    }),
  );

  router.get(
    "/impound-payments/held",
    requirePermission(IMPOUND_PAYMENT_PERMISSIONS.read),
    requirePermission(M03_SCREEN_PERMISSIONS.onlinePayment),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listHeld(request));
    }),
  );
  router.post(
    "/impound-processes/:id/online-payments/:intentId/apply-held",
    requirePermission("charging:settle"),
    requirePermission(M03_SCREEN_PERMISSIONS.settlement),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.applyHeld(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? {});
}
