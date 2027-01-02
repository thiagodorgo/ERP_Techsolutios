import type { NextFunction, Request, Response } from "express";

import { resolveRequestActor } from "../../auth/middleware/authenticated-actor.middleware.js";
import type { RequestActor } from "../../auth/types/auth.types.js";
import {
  canonicalizePermission,
  isValidRole,
  resolvePermissionsForRoles,
  uniquePermissions,
  type Permission,
  type Role,
} from "../permissions/catalog.js";
import type { AuthenticatedActor as CoreAuthenticatedActor } from "../types/core-saas.types.js";

declare module "express-serve-static-core" {
  interface Request {
    tenantContext?: CoreAuthenticatedActor;
  }
}

export function tenantContextMiddleware(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  const actor = resolveRequestActor(request);

  if (actor?.authType === "legacy_headers" && !allowsLegacyTenantHeaders()) {
    sendForbidden(
      response,
      "legacy_headers_disabled",
      "Legacy authentication headers are disabled outside development and test.",
    );
    return;
  }

  const explicitPermissions =
    actor?.authType === "legacy_headers" &&
    readHeader(request, "x-permissions") !== undefined;

  request.tenantContext = createTenantContextFromRequestActor(actor, explicitPermissions);

  next();
}

export function createTenantContextFromRequestActor(
  actor: RequestActor | null,
  explicitPermissions = false,
): CoreAuthenticatedActor {
  const roles = parseRoles(actor?.roles ?? []);
  const permissions = resolveEffectivePermissions(
    roles,
    parsePermissions(actor?.authType === "legacy_headers" ? actor.permissions : []),
    actor?.authType === "legacy_headers" && explicitPermissions,
  );

  return {
    tenantId: actor?.tenantId ?? "",
    userId: actor?.userId ?? "anonymous",
    roles,
    permissions,
    explicitPermissions: actor?.authType === "legacy_headers" && explicitPermissions,
  };
}

function resolveEffectivePermissions(
  roles: readonly Role[],
  requestedPermissions: readonly Permission[],
  explicitPermissions: boolean,
): Permission[] {
  const rolePermissions = permissionsOfRoles(roles);

  if (!explicitPermissions) {
    return rolePermissions;
  }

  const requestedPermissionSet = new Set(requestedPermissions);

  return uniquePermissions(
    rolePermissions.filter((permission) => requestedPermissionSet.has(permission)),
  );
}

// Conta pura sobre o catálogo em código, refeita dezenas de vezes por pedido. Cada chamada recebe a sua cópia. O teto só
// existe para lista de papéis repetida ou embaralhada não crescer sem fim.
const permissionsByRoles = new Map<string, readonly Permission[]>();
const PERMISSIONS_BY_ROLES_MAX = 500;

function permissionsOfRoles(roles: readonly Role[]): Permission[] {
  const key = roles.join(",");
  let permissions = permissionsByRoles.get(key);

  if (!permissions) {
    permissions = resolvePermissionsForRoles(roles);
    if (permissionsByRoles.size >= PERMISSIONS_BY_ROLES_MAX) permissionsByRoles.clear();
    permissionsByRoles.set(key, permissions);
  }

  return [...permissions];
}

function parseRoles(values: readonly string[]): Role[] {
  return values
    .filter(isValidRole)
    .map((role) => role.toLowerCase() as Role);
}

function parsePermissions(values: readonly string[]): Permission[] {
  return values
    .map(canonicalizePermission)
    .filter((permission): permission is Permission => permission !== undefined);
}

function readHeader(request: Request, headerName: string): string | undefined {
  const value = request.header(headerName);

  return value?.trim() || undefined;
}

function allowsLegacyTenantHeaders(): boolean {
  const nodeEnv = process.env.NODE_ENV?.trim().toLowerCase();

  return !nodeEnv || nodeEnv === "development" || nodeEnv === "test";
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
