import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../../core-saas/routes/http.js";
import { FaqController, type FaqServiceResolver } from "./faq.controller.js";
import { createDefaultFaqService } from "./faq.service.js";

type ControllerResult = { readonly status?: number; readonly body?: unknown; readonly data?: unknown };

export const FAQ_PERMISSIONS = {
  read: "faq:read",
  manage: "faq:manage",
} as const;

export function createFaqRouter(resolveService: FaqServiceResolver = createDefaultFaqService): Router {
  const router = Router();
  const controller = new FaqController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/faq",
    requirePermission(FAQ_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/faq",
    requirePermission(FAQ_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/faq/:faqId",
    requirePermission(FAQ_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/faq/:faqId",
    requirePermission(FAQ_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}