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

  request.tenantContext = createTenantContextFromRequestActor(actor, explicitPermissions, request);

  next();
}

export function createTenantContextFromRequestActor(
  actor: RequestActor | null,
  explicitPermissions = false,
  request?: Request,
): CoreAuthenticatedActor {
  const roles = parseRoles(actor?.roles ?? []);
  const permissions = resolveEffectivePermissions(
    roles,
    parsePermissions(actor?.authType === "legacy_headers" ? actor.permissions : []),
    actor?.authType === "legacy_headers" && explicitPermissions,
    request,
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
  request: Request | undefined,
): Permission[] {
  const rolePermissions = permissionsOfRoles(roles, request);

  if (!explicitPermissions) {
    return rolePermissions;
  }

  const requestedPermissionSet = new Set(requestedPermissions);

  return uniquePermissions(
    rolePermissions.filter((permission) => requestedPermissionSet.has(permission)),
  );
}

// A mesma conta se repetia dezenas de vezes por pedido, uma em cada roteador. Ela vale só para os mesmos papéis DESTE pedido:
// nada fica guardado entre pedidos, e permissão dada ou retirada vale já no seguinte. Cada chamada recebe a sua cópia.
const permissionsByRequest = new WeakMap<Request, { readonly roles: string; readonly permissions: readonly Permission[] }>();

function permissionsOfRoles(roles: readonly Role[], request: Request | undefined): Permission[] {
  if (!request) {
    return resolvePermissionsForRoles(roles);
  }

  const key = roles.join(",");
  let cached = permissionsByRequest.get(request);

  if (cached?.roles !== key) {
    cached = { roles: key, permissions: resolvePermissionsForRoles(roles) };
    permissionsByRequest.set(request, cached);
  }

  return [...cached.permissions];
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
