import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  mergeOrganizationProfileInput,
  toOrganizationProfileDto,
} from "../subscription-billing/billing-profile/billing-profile.js";
import { createDefaultStatementRuntime } from "../subscription-billing/statements/statement.factory.js";
import { TenantSettingController, type TenantSettingServiceResolver } from "./tenant-setting.controller.js";
import { createDefaultTenantSettingService } from "./tenant-setting.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const TENANT_SETTING_PERMISSIONS = {
  read: "tenant_settings:read",
  update: "tenant_settings:update",
} as const;

export function createTenantSettingsRouter(
  resolveService: TenantSettingServiceResolver = createDefaultTenantSettingService,
): Router {
  const router = Router();
  const controller = new TenantSettingController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/tenant-settings/organization-profile",
    requirePermission(TENANT_SETTING_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      const tenantId = request.tenantContext?.tenantId ?? "";
      const { billingProfiles } = await createDefaultStatementRuntime();
      response.status(200).json({ data: toOrganizationProfileDto(await billingProfiles.find(tenantId)) });
    }),
  );

  router.put(
    "/tenant-settings/organization-profile",
    requirePermission(TENANT_SETTING_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      const tenantId = request.tenantContext?.tenantId ?? "";
      const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
      const { billingProfiles, audit } = await createDefaultStatementRuntime();
      const current = await billingProfiles.find(tenantId);
      const saved = await billingProfiles.upsert(tenantId, mergeOrganizationProfileInput(current, body), new Date());
      await audit.record({
        tenantId,
        actorId: request.actor?.userId ?? null,
        action: "subscription_billing_profile.updated",
        entityId: saved.id,
        metadata: { source: "organization_settings" },
      });
      response.status(200).json({ data: toOrganizationProfileDto(saved) });
    }),
  );

  router.get(
    "/tenant-settings",
    requirePermission(TENANT_SETTING_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.get(
    "/tenant-settings/:key",
    requirePermission(TENANT_SETTING_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.put(
    "/tenant-settings/:key",
    requirePermission(TENANT_SETTING_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.upsert(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
