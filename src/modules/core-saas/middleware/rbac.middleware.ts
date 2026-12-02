import type { NextFunction, Request, Response } from "express";

import { recordRequestAuditBestEffort } from "../audit/audit-request-context.js";
import type { Permission, Role } from "../permissions/catalog.js";
import { screenMatchesPath, screensForOperation } from "../../navigation/screen-access.registry.js";

export function requirePermission(permission: Permission) {
  return requireAnyPermission([permission]);
}

export function requireAnyPermission(permissions: readonly Permission[]) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const tenantContext = request.tenantContext;

    if (!tenantContext?.tenantId) {
      await recordPermissionDenied(request, permissions, "tenant_required");
      sendForbidden(
        response,
        "tenant_required",
        "Tenant context is required.",
      );
      return;
    }

    if (tenantContext.roles.length === 0) {
      await recordPermissionDenied(request, permissions, "role_required");
      sendForbidden(response, "role_required", "Role is required.");
      return;
    }

    const hasPermission = permissions.some((permission) => tenantContext.permissions.includes(permission));

    if (!hasPermission) {
      await recordPermissionDenied(request, permissions, "permission_required");
      sendForbidden(
        response,
        "permission_required",
        `One of these permissions is required: ${permissions.join(", ")}.`,
      );
      return;
    }

    const legacyProfile = tenantContext.roles.some((role) => role.startsWith("legacy_"));
    const operationScreens = legacyProfile
      ? screensForOperation(request.method, `${request.baseUrl}${String(request.route?.path ?? request.path)}`)
      : [];
    if (operationScreens.length > 0) {
      const screenPath = request.header("x-screen-path")?.trim() ?? "";
      const selectedScreen = operationScreens.find(
        (screen) => screenMatchesPath(screen, screenPath) && permissions.some(
          (permission) => screen.actionPermissions.length === 0 || screen.actionPermissions.includes(permission),
        ),
      );
      if (!selectedScreen || !tenantContext.permissions.includes(selectedScreen.permission)) {
        await recordPermissionDenied(request, permissions, "screen_permission_required");
        sendForbidden(
          response,
          "screen_permission_required",
          "A classified screen permission is required for this operation.",
        );
        return;
      }
    }

    next();
  };
}

export function requireRole(role: Role) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const tenantContext = request.tenantContext;

    if (!tenantContext?.tenantId) {
      await recordPermissionDenied(request, [], "tenant_required");
      sendForbidden(response, "tenant_required", "Tenant context is required.");
      return;
    }

    if (!tenantContext.roles.includes(role)) {
      await recordPermissionDenied(request, [], "role_required");
      sendForbidden(response, "role_required", `Role is required: ${role}.`);
      return;
    }

    next();
  };
}

export function requireTenantContext(request: Request) {
  const tenantContext = request.tenantContext;

  if (!tenantContext?.tenantId) {
    throw new Error("Tenant context is required after RBAC middleware.");
  }

  return tenantContext;
}

function recordPermissionDenied(
  request: Request,
  permissions: readonly Permission[],
  reason: string,
): Promise<void> {
  return recordRequestAuditBestEffort(request, {
    action: "permission.denied",
    resourceType: "http_route",
    resourceId: `${request.method} ${request.path}`,
    outcome: "denied",
    severity: "warning",
    metadata: {
      reason,
      requiredPermissions: permissions,
      roles: request.tenantContext?.roles ?? [],
      permissions: request.tenantContext?.permissions ?? [],
    },
  });
}

function sendForbidden(
  response: Response,
  reason: string,
  message: string,
): void {
  response.status(403).json({
    error: {
      code: "FORBIDDEN",
      reason,
      message,
    },
  });
}
