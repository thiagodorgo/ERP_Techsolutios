import type { NextFunction, Request, Response } from "express";

import { recordRequestAuditBestEffort } from "../audit/audit-request-context.js";
import { resolvePermissionsForRoles, type Permission, type Role } from "../permissions/catalog.js";
import type { AuthenticatedActor } from "../types/core-saas.types.js";
import {
  SCREEN_ACCESS_CATALOG,
  deriveScreenPermissions,
  screenMatchesPath,
  screensForOperation,
  type ScreenAccessEntry,
} from "../../navigation/screen-access.registry.js";
import { readDeniedPermissions } from "./persistent-rbac-context.middleware.js";

// B-GRV-TELA-OPERACAO-PATIO (F1) — EXCEÇÃO NOMEADA: as quatro rotas de /tariffs seguem fechadas para quem só tem a
// permissão por perfil do sistema antigo (na prática, os dois perfis de gestor de unidade). Motivo: `tariff.service.ts`
// não confere a filial, e o gestor da filial A alteraria o preço da filial B. Quem retira esta lista é a F02b (o recorte
// das tarifas, B-SEG-RECORTE-PATIO), no mesmo PR do recorte. Guarda: T-TOP-07 em b-grv-tela-operacao-regra.test.ts.
const TARIFF_OPERATIONS_WITHOUT_BRANCH_SCOPE: ReadonlySet<string> = new Set([
  "GET /api/v1/tariffs",
  "POST /api/v1/tariffs",
  "GET /api/v1/tariffs/:tariffid",
  "PATCH /api/v1/tariffs/:tariffid",
]);

const ALL_SCREEN_MODULES: readonly string[] = [...new Set(SCREEN_ACCESS_CATALOG.flatMap((screen) => screen.modules))];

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

    // B-GRV-TELA-OPERACAO-PATIO (F1) — a tela só é conferida DEPOIS da permissão, e só para quem tem perfil do sistema
    // antigo. O caminho informado pelo navegador (`X-Screen-Path`) não entra na decisão: basta ter uma das telas ligadas.
    if (tenantContext.roles.some(isLegacyRole)) {
      const routeTemplate = request.route?.path === undefined ? undefined : String(request.route.path);
      const operationPath = `${request.baseUrl}${routeTemplate ?? request.path}`;
      const operationScreens = screensForOperation(request.method, operationPath, {
        routeTemplate: routeTemplate !== undefined,
      });
      const held =
        (operationScreens.length === 0 || holdsLinkedScreen(tenantContext, permissions, operationScreens)) &&
        !isTariffWithoutBranchScope(tenantContext, permissions, request.method, operationPath);
      if (!held) {
        await recordPermissionDenied(
          request,
          permissions,
          "screen_permission_required",
          operationScreens.map((screen) => screen.id),
        );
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

function isLegacyRole(role: Role): boolean {
  return role.startsWith("legacy_");
}

function holdsLinkedScreen(
  actor: AuthenticatedActor,
  permissions: readonly Permission[],
  operationScreens: readonly ScreenAccessEntry[],
): boolean {
  const granted: readonly string[] = actor.permissions;
  const denied: readonly string[] = readDeniedPermissions(actor);

  // Tela ligada desligada NOMINALMENTE pelo administrador: vale a conta de sempre (a tela tem de listar a ação, e telas
  // que dividem o mesmo caminho respondem pela primeira). Sem isso, desligar Contas a Receber deixaria de barrar o que
  // Contas a Pagar também lista. O alcance do desligamento é pergunta do dono (F2); até lá ele não encolhe.
  if (operationScreens.some((screen) => denied.includes(screen.permission))) {
    return operationScreens.some((page) => {
      const answering = operationScreens.find(
        (screen) => screenMatchesPath(screen, page.path) && listsAnyAction(screen, permissions),
      );
      return answering !== undefined && granted.includes(answering.permission);
    });
  }

  if (operationScreens.some((screen) => granted.includes(screen.permission))) return true;

  // Perfis somam: o papel que não é do sistema antigo não recebe chaves de tela gravadas; o padrão dele é o mesmo que o
  // menu deriva da ação. Vale só para a permissão que vem DESSE papel: a de um perfil do antigo continua pedindo a tela
  // dele. As telas de Frota ficam fora (só por concessão nominal, em `deriveScreenPermissions`).
  if (actor.explicitPermissions) return false;
  const modern = accessFromModernRoles(actor);
  if (!permissions.some((permission) => modern.permissions.has(permission))) return false;
  return operationScreens.some((screen) => modern.screens.has(screen.permission));
}

function listsAnyAction(screen: ScreenAccessEntry, permissions: readonly Permission[]): boolean {
  return screen.actionPermissions.length === 0
    || permissions.some((permission) => screen.actionPermissions.includes(permission));
}

type ModernAccess = { readonly permissions: ReadonlySet<string>; readonly screens: ReadonlySet<string> };

// Por requisição: a chave é o contexto do ator, que nasce em cada uma. Rota com dois portões faz a conta uma vez só.
const modernAccessByActor = new WeakMap<AuthenticatedActor, ModernAccess>();

function accessFromModernRoles(actor: AuthenticatedActor): ModernAccess {
  const known = modernAccessByActor.get(actor);
  if (known) return known;
  const modernRoles = actor.roles.filter((role) => !isLegacyRole(role));
  const fromRoles = new Set<string>(modernRoles.length > 0 ? resolvePermissionsForRoles(modernRoles) : []);
  const permissions = actor.permissions.filter((permission) => fromRoles.has(permission));
  const access = {
    permissions: new Set<string>(permissions),
    screens: new Set(permissions.length > 0 ? deriveScreenPermissions(permissions, ALL_SCREEN_MODULES) : []),
  };
  modernAccessByActor.set(actor, access);
  return access;
}

function isTariffWithoutBranchScope(
  actor: AuthenticatedActor,
  permissions: readonly Permission[],
  method: string,
  operationPath: string,
): boolean {
  if (!TARIFF_OPERATIONS_WITHOUT_BRANCH_SCOPE.has(`${method.toUpperCase()} ${operationPath.toLowerCase()}`)) return false;
  const modern = accessFromModernRoles(actor);
  return !permissions.some((permission) => modern.permissions.has(permission));
}

function recordPermissionDenied(
  request: Request,
  permissions: readonly Permission[],
  reason: string,
  screens?: readonly string[],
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
      ...(screens ? { screens } : {}),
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
