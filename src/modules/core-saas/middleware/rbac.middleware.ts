import type { NextFunction, Request, Response } from "express";

import { recordRequestAuditBestEffort } from "../audit/audit-request-context.js";
import { resolvePermissionsForRoles, type Permission, type Role } from "../permissions/catalog.js";
import { dossierKeyApplies } from "../permissions/finance-dossier-reader.js";
import { reportKeyApplies } from "../permissions/legacy-finance-reports.js";
import { FINANCE_SUBSCREEN_READ } from "../permissions/legacy-access.catalog.js";
import type { AuthenticatedActor } from "../types/core-saas.types.js";
import { canActOnTitle } from "../../financial-titles/financial-title.access.js";
import type { FinancialTitleDirection } from "../../financial-titles/financial-title.types.js";
import {
  ARCHIVE_SUMMARY,
  ARCHIVE_SUMMARY_SCREENS,
  COST_CENTER_OPTIONS,
  FINANCIAL_ACCOUNT_ACTION_CONSUMERS,
  FINANCIAL_ACCOUNT_LIST,
  FINANCIAL_ARCHIVE_SCREEN_PARAM,
  LEGACY_PAYOUT_HISTORY_LIST,
  SCREEN_ACCESS_CATALOG,
  deriveScreenPermissions,
  screenMatchesPath,
  screensAnswerAlone,
  screensForOperation,
  type ScreenAccessEntry,
} from "../../navigation/screen-access.registry.js";
import { readDeniedPermissions } from "./persistent-rbac-context.middleware.js";

const ALL_SCREEN_MODULES: readonly string[] = [...new Set(SCREEN_ACCESS_CATALOG.flatMap((screen) => screen.modules))];
const ACCOUNT_TITLE_SCREENS: Readonly<Partial<Record<string, FinancialTitleDirection>>> = {
  "finance.receivables": "receivable",
  "finance.payables": "payable",
};

type PermissionOptions = {
  readonly hasOrganizationReach?: (actor: AuthenticatedActor) => Promise<boolean>;
  readonly screenByTitleDirection?: boolean;
};

export function requirePermission(permission: Permission, options?: PermissionOptions) {
  return requireAnyPermission([permission], options);
}

export function requireAnyPermission(permissions: readonly Permission[], options?: PermissionOptions) {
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

    const routeTemplate = request.route?.path === undefined ? undefined : String(request.route.path);
    const operationPath = `${request.baseUrl}${routeTemplate ?? request.path}`;
    const hasPermission = permissions.some((permission) => tenantContext.permissions.includes(permission)
      && (permission !== "impound:read" || dossierKeyApplies(tenantContext.roles, request.method, operationPath))
      && reportKeyApplies(tenantContext, permission, operationPath));

    if (!hasPermission) {
      await recordPermissionDenied(request, permissions, "permission_required");
      sendForbidden(
        response,
        "permission_required",
        `One of these permissions is required: ${permissions.join(", ")}.`,
      );
      return;
    }

    const lookupOptions = { routeTemplate: routeTemplate !== undefined };
    // O HEAD implícito executa o mesmo handler e passa pelos mesmos portões da leitura.
    const operationMethod = request.method === "HEAD" && request.route?.methods?.get && !request.route.methods.head
      ? "GET" : request.method;
    let operationScreens = screensForOperation(operationMethod, operationPath, lookupOptions);
    const operation = `${operationMethod} ${operationPath.toLowerCase()}`;
    const denied = readDeniedPermissions(tenantContext);

    // A projeção do acervo tem um destino próprio, escolhido pelo mesmo valor que o controlador valida.
    const archiveSummaryScreen = operation === ARCHIVE_SUMMARY && typeof request.query.screen === "string"
      && Object.hasOwn(ARCHIVE_SUMMARY_SCREENS, request.query.screen)
      ? ARCHIVE_SUMMARY_SCREENS[request.query.screen]
      : undefined;
    if (operation === ARCHIVE_SUMMARY) {
      operationScreens = operationScreens.filter(({ id }) => id === archiveSummaryScreen);
    }

    // Leituras antigas compartilhadas continuam com a permissão da rota. Uma negação explícita
    // impede a leitura se nenhuma outra tela consumidora válida atender ao pedido.
    if (operation === COST_CENTER_OPTIONS || (operation === ARCHIVE_SUMMARY && archiveSummaryScreen !== "finance.archive")) {
      const affected = operationScreens.some(({ gatePermissions }) => gatePermissions.some((key) =>
        denied.some((permission) => permission === key)));
      if (affected && !operationScreens.some((screen) => hasReadScreen(tenantContext, screen))) {
        await recordPermissionDenied(request, permissions, "screen_permission_required", operationScreens.map(({ id }) => id));
        sendForbidden(response, "screen_permission_required", "A classified screen permission is required for this operation.");
        return;
      }
      next();
      return;
    }

    // Repasse aceita os filtros da lista. Só o acesso pelo dossiê exige o filtro de processo.
    if (operation === LEGACY_PAYOUT_HISTORY_LIST) {
      const selected = usesProcessDetailForLegacyPayoutHistory(request) ? "patios.processDetail" : "finance.payouts";
      operationScreens = operationScreens.filter(({ id }) => id === selected);
    }

    // As duas rotas do acervo também atendem outras telas. O parâmetro seleciona
    // a projeção financeira, e somente a concessão dessa tela autoriza a projeção.
    if (operationScreens.some(({ id }) => id === "finance.archive")) {
      const financialProjection = request.query.screen === FINANCIAL_ARCHIVE_SCREEN_PARAM;
      operationScreens = operationScreens.filter(({ id }) => (id === "finance.archive") === financialProjection);
    }

    if (operationScreens.some(({ permission }) => Object.hasOwn(FINANCE_SUBSCREEN_READ, permission))) {
      const granted: readonly string[] = tenantContext.permissions;
      const titleActor = { ...tenantContext, deniedPermissions: readDeniedPermissions(tenantContext) };
      const deniedKeys: readonly string[] = denied;
      const modernOnly = tenantContext.roles.every((role) => !isLegacyRole(role));
      const accountList = operation === FINANCIAL_ACCOUNT_LIST;
      const held = operationScreens.some((screen) => {
        const grantedScreen = screen.gatePermissions.some((key) => granted.includes(key) && !deniedKeys.includes(key));
        if (operationScreens.length === 1) return grantedScreen;
        if (screen.id === "reports.financialTitles") return hasReadScreen(tenantContext, screen);
        if (!screen.actionPermissions.some((key) => granted.includes(key))) return false;
        const direction = ACCOUNT_TITLE_SCREENS[screen.id];
        if (accountList && direction && !canActOnTitle(titleActor, "read", direction)) return false;
        // Cheques abre pela ação também para perfis legados.
        const opensByAction = modernOnly || (accountList && screen.id === "finance.cheques");
        return grantedScreen || (opensByAction && !Object.hasOwn(FINANCE_SUBSCREEN_READ, screen.permission) &&
          !deniedKeys.includes(screen.permission));
      });
      if (!held && !(accountList && await holdsAccountActionConsumer(titleActor, options))) {
        await recordPermissionDenied(request, permissions, "screen_permission_required", operationScreens.map(({ id }) => id));
        sendForbidden(response, "screen_permission_required", "A classified screen permission is required for this operation.");
        return;
      }
      next();
      return;
    }

    // B-GRV-TELA-OPERACAO-PATIO (F1) — as demais telas vinculadas seguem a regra dos perfis antigos.
    if (tenantContext.roles.some(isLegacyRole)) {
      // Telas que respondem sozinhas: a que foi negada sai da conta e decide a que sobrou. Sem nenhuma, 403.
      // As rotas de título verificam o lado efetivo no serviço. Aqui ainda se exige uma tela ligada.
      const decidingScreens = options?.screenByTitleDirection || screensAnswerAlone(operationMethod, operationPath)
        ? operationScreens.filter((screen) => !readDeniedPermissions(tenantContext).some((key) => key === screen.permission))
        : operationScreens;
      const held = options?.screenByTitleDirection && decidingScreens.length < operationScreens.length
        ? decidingScreens.some((screen) => tenantContext.permissions.some((key) => key === screen.permission))
        : operationScreens.length === 0 || holdsLinkedScreen(tenantContext, permissions, decidingScreens);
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

// A tela em si, para as rotas que só existem nela (B-LEG-M07-07). Diferente de `requirePermission("screen:...")`: papel que
// não é do sistema antigo não recebe chave de tela gravada, e a dele decorre da ação, como no menu. Negada pelo
// administrador, a tela fecha para qualquer papel. `appliesTo` deixa de fora o pedido que vem de dentro de outra tela.
export function requireScreen(screenPermission: Permission, appliesTo: (request: Request) => boolean = () => true) {
  return requireScreenWith(screenPermission, holdsScreen, appliesTo);
}

// Credenciais e criação de Reboques exigem concessão da tela no RBAC efetivo.
export function requireGrantedScreen(screenPermission: Permission) {
  return requireScreenWith(screenPermission, (actor, permission) =>
    actor.permissions.includes(permission) && !readDeniedPermissions(actor).includes(permission),
  );
}

function requireScreenWith(
  screenPermission: Permission,
  holds: (actor: AuthenticatedActor, permission: Permission) => boolean,
  appliesTo: (request: Request) => boolean = () => true,
) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const actor = request.tenantContext;
    if (!appliesTo(request) || (actor?.tenantId && holds(actor, screenPermission))) {
      next();
      return;
    }
    await recordPermissionDenied(request, [screenPermission], "screen_permission_required", [screenPermission]);
    sendForbidden(response, "screen_permission_required", "A classified screen permission is required for this operation.");
  };
}

export function usesProcessDetailForLegacyPayoutHistory(request: Request): boolean {
  const actor = request.tenantContext;
  return request.query.processId !== undefined && !!actor && !holdsScreen(actor, "screen:finance.payouts");
}

function hasReadScreen(actor: AuthenticatedActor, screen: ScreenAccessEntry): boolean {
  if (screen.id === "reports.financialTitles" &&
    !(actor.permissions.includes("reports:read") && actor.permissions.includes("reports:money:read"))) return false;
  return screen.gatePermissions.some((key) => holdsScreen(actor, key as Permission));
}

function holdsScreen(actor: AuthenticatedActor, screenPermission: Permission): boolean {
  if (readDeniedPermissions(actor).includes(screenPermission)) return false;
  if (actor.permissions.includes(screenPermission)) return true;
  if (actor.explicitPermissions) return false;
  return actor.roles.some(isLegacyRole)
    ? accessFromModernRoles(actor).screens.has(screenPermission)
    : deriveScreenPermissions(actor.permissions, ALL_SCREEN_MODULES).includes(screenPermission);
}

async function holdsAccountActionConsumer(
  actor: AuthenticatedActor & { readonly deniedPermissions: readonly Permission[] },
  options: PermissionOptions | undefined,
): Promise<boolean> {
  const granted: readonly string[] = actor.permissions;
  const denied: readonly string[] = actor.deniedPermissions;
  const consumers = FINANCIAL_ACCOUNT_ACTION_CONSUMERS.filter((consumer) =>
    consumer.actions.every((key) => granted.includes(key) && !denied.includes(key)) &&
    (!("titleDirection" in consumer) || canActOnTitle(actor, "read", consumer.titleDirection)),
  );
  if (consumers.some(({ organizationWide }) => !organizationWide)) return true;
  return consumers.length > 0 && (await options?.hasOrganizationReach?.(actor)) === true;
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
