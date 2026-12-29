import type { NextFunction, Request, Response } from "express";

import { resolveRequestActor } from "../auth/middleware/authenticated-actor.middleware.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { normalizeRole, PLATFORM_ROLES, type Permission } from "../core-saas/permissions/catalog.js";
import { createTenantContextFromRequestActor } from "../core-saas/middleware/tenant-context.middleware.js";

export const PLATFORM_PERMISSIONS = [
  // SUPERADA por D-COBRANCA-ASSINATURA-FRANQUIA; órfãs até limpeza, sem apagar a tabela permissions.
  "platform:cloud-charge-rules:read",
  "platform:cloud-charge-rules:write",
  "platform:cloud-charges:read",
  "platform:cloud-charges:calculate",
  "platform:cloud-cost-allocation:read",
  "platform:cloud-cost-allocation:run",
  "platform:cloud-costs:read",
  "platform:cloud-costs:import",
  "platform:cloud-usage:read",
  "platform:dashboard:read",
  "platform:tenants:read",
  "platform:tenants:create",
  "platform:tenants:update",
  "platform:tenants:suspend",
  "platform:modules:manage",
  "platform:users:create_admin",
  "platform:audit:read",
  "platform:health:read",
  "platform:billing:read",
  "platform:billing:manage",
  "platform:payout-share:manage",
  "platform:billing:settle",
  "platform:billing-providers:manage",
] as const satisfies readonly Permission[];

export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

const platformPermissionSet = new Set<string>(PLATFORM_PERMISSIONS);
// Ciclo 2 (R-B-O6R-01-ciclo1, B-3) — a autoridade sobre "qual papel é de plataforma" tem UMA
// fonte: ROLE_AUTHORITY, via PLATFORM_ROLES do catálogo. O literal independente que vivia aqui
// foi apagado; o guard 10a (tests/core-saas-role-authority.test.ts) reprova se ele voltar.
const platformRoles = new Set<string>(PLATFORM_ROLES);

// B-PLAT-PERMISSAO (item 72 do portão) — o portão expõe a permissão que confere numa propriedade só leitura do handler,
// para que o censo (scripts/plat-perm-censo.mjs, tests/plat-perm-censo.test.ts) a leia sem depender do comportamento.
export type PlatformGate = ((request: Request, response: Response, next: NextFunction) => void) & {
  readonly platformPermission: PlatformPermission;
};

// B-PLAT-PERMISSAO (item 72 do portão) — a regra: passa só quem tem um papel de plataforma E a permissão pedida no
// efetivo (o catálogo do papel, ou a interseção com `x-permissions` no cabeçalho legado). Falta qualquer um → 403
// `platform_permission_required`, falha fechada. Antes, qualquer papel de plataforma passava em qualquer rota.
const platformWriteContexts = new WeakSet<Request>();
const resolvePersistentContext = createPersistentRbacContextMiddleware();

export function resolvePlatformWriteContext(request: Request, response: Response, next: NextFunction): Promise<void> {
  return resolvePersistentContext(request, response, () => {
    if (request.actor && request.tenantContext?.userId === request.actor.userId) {
      platformWriteContexts.add(request);
    }
    next();
  });
}

export function requirePlatformPermission(permission: PlatformPermission): PlatformGate {
  const handler = (request: Request, response: Response, next: NextFunction): void => {
    const actor = resolveRequestActor(request);

    if (!actor) {
      sendForbidden(response, "platform_actor_required", "Platform actor is required.");
      return;
    }

    if (actor.authType === "legacy_headers" && !allowsLegacyPlatformHeaders()) {
      sendForbidden(
        response,
        "platform_legacy_headers_disabled",
        "Legacy platform headers are disabled outside development and test.",
      );
      return;
    }

    const persisted = platformWriteContexts.has(request) ? request.tenantContext : undefined;
    const normalizedRoles = (persisted?.roles ?? actor.roles).map(normalizeRole);
    const hasPlatformRole = normalizedRoles.some((role) => platformRoles.has(role));
    // A mesma função de interseção do tenantContextMiddleware; a LEITURA do cabeçalho é mais estrita aqui: `x-permissions`
    // presente = explícito, mesmo vazio ou só espaços (vazio = sem permissão → 403; Emenda 2 §3, fail-closed).
    const explicitPermissions = actor.authType === "legacy_headers" && request.header("x-permissions") !== undefined;
    const context = createTenantContextFromRequestActor({ ...actor, roles: normalizedRoles }, explicitPermissions);
    const hasPermission = (persisted ?? context).permissions.includes(permission);

    if (!hasPlatformRole || !hasPermission) {
      sendForbidden(response, "platform_permission_required", `Permission ${permission} is required.`);
      return;
    }

    next();
  };
  Object.defineProperty(handler, "platformPermission", { value: permission, enumerable: true, writable: false, configurable: false });
  return handler as PlatformGate;
}

export function requirePlatformAdmin() {
  return requirePlatformPermission("platform:tenants:read");
}

export function isPlatformPermission(value: string): value is PlatformPermission {
  return platformPermissionSet.has(value);
}

function sendForbidden(response: Response, reason: string, message: string): void {
  response.status(403).json({
    error: {
      code: "FORBIDDEN",
      reason,
      message,
    },
  });
}

function allowsLegacyPlatformHeaders(): boolean {
  const nodeEnv = process.env.NODE_ENV?.trim().toLowerCase();

  return !nodeEnv || nodeEnv === "development" || nodeEnv === "test";
}
