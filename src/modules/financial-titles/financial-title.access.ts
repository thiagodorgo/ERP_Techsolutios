import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import { SCREEN_ACCESS_CATALOG, screenMatchesPath } from "../navigation/screen-access.registry.js";
import {
  FINANCIAL_TITLE_DIRECTIONS,
  FinancialTitleError,
  type FinancialTitleDirection,
} from "./financial-title.types.js";

// B-LEG-M04-02a (§3.1) — a regra ÚNICA de decisão por lado, num lugar só. A chave geral
// `financial_titles:<ação>` vale para os dois lados; a de lado vale só para o seu. A negação individual
// VIGENTE vence as duas: negar só um lado a quem tem a geral não tiraria nada se a regra não a lesse.
// `deniedPermissions` vem do resolvedor persistente (negações vigentes, já descontadas da lista efetiva);
// ausente = lista vazia (modo memória). Direção fora do domínio é recusada.

export const FINANCIAL_TITLE_ACTIONS = ["read", "create", "update", "delete"] as const;
export type FinancialTitleAction = (typeof FINANCIAL_TITLE_ACTIONS)[number];

export type TitleAccessActor = {
  readonly permissions: readonly Permission[];
  readonly deniedPermissions?: readonly Permission[];
  readonly screenedDirections?: readonly FinancialTitleDirection[];
};

const TITLE_SCREEN_IDS = { receivable: "finance.receivables", payable: "finance.payables" } as const;
const titleScreens = SCREEN_ACCESS_CATALOG.filter(
  (screen) => screen.id === TITLE_SCREEN_IDS.receivable || screen.id === TITLE_SCREEN_IDS.payable,
);

export function titleOperationScreenDirections(actor: TitleAccessActor & { readonly roles: readonly Role[] }): readonly FinancialTitleDirection[] | undefined {
  const legacyDirections = titleScreenDirections(actor, undefined, true);
  if (legacyDirections !== undefined) return legacyDirections;

  const denied = actor.deniedPermissions;
  if (!denied?.some((key) => key === "screen:finance.receivables" || key === "screen:finance.payables")) return undefined;
  return FINANCIAL_TITLE_DIRECTIONS.filter((direction) => !denied.includes(`screen:${TITLE_SCREEN_IDS[direction]}`));
}

export function titleScreenDirections(
  actor: TitleAccessActor & { readonly roles: readonly Role[] },
  path: string | undefined,
  requiresLegacyScreen: boolean,
): readonly FinancialTitleDirection[] | undefined {
  const screen = path === undefined ? undefined : titleScreens.find((candidate) => screenMatchesPath(candidate, path));
  const legacy = actor.roles.some((role) => role.startsWith("legacy_"));
  const complementsOnly = actor.roles.every((role) => role === "legacy_complement_manage_financial_titles");
  const enforceScreen = legacy && (requiresLegacyScreen || !complementsOnly || screen !== undefined);
  if (!enforceScreen && screen === undefined) return undefined;
  return FINANCIAL_TITLE_DIRECTIONS.filter((direction) => {
    const id = TITLE_SCREEN_IDS[direction];
    if (screen && screen.id !== id) return false;
    const key = `screen:${id}` as const;
    return !enforceScreen || (actor.permissions.includes(key) && !actor.deniedPermissions?.includes(key));
  });
}

const GENERAL_PERMISSIONS = {
  read: "financial_titles:read",
  create: "financial_titles:create",
  update: "financial_titles:update",
  delete: "financial_titles:delete",
} as const satisfies Record<FinancialTitleAction, Permission>;

const SIDE_PERMISSIONS = {
  receivable: {
    read: "financial_receivables:read",
    create: "financial_receivables:create",
    update: "financial_receivables:update",
    delete: "financial_receivables:delete",
  },
  payable: {
    read: "financial_payables:read",
    create: "financial_payables:create",
    update: "financial_payables:update",
    delete: "financial_payables:delete",
  },
} as const satisfies Record<FinancialTitleDirection, Record<FinancialTitleAction, Permission>>;

export function titleGeneralPermission(action: FinancialTitleAction): Permission {
  return GENERAL_PERMISSIONS[action];
}

export function titleSidePermission(action: FinancialTitleAction, direction: string): Permission | undefined {
  return SIDE_PERMISSIONS[direction as FinancialTitleDirection]?.[action];
}

/** As chaves que o portão da rota aceita para a ação: a geral OU qualquer um dos lados. */
export function titleRoutePermissions(action: FinancialTitleAction): readonly Permission[] {
  return [GENERAL_PERMISSIONS[action], ...FINANCIAL_TITLE_DIRECTIONS.map((direction) => SIDE_PERMISSIONS[direction][action])];
}

export function canActOnTitle(actor: TitleAccessActor, action: FinancialTitleAction, direction: string): boolean {
  const side = titleSidePermission(action, direction);
  if (side === undefined || (actor.screenedDirections && !actor.screenedDirections.some((item) => item === direction))) return false;

  const denied = new Set(actor.deniedPermissions ?? []);
  if (denied.has(side)) return false;
  if (actor.permissions.includes(side)) return true;

  const general = GENERAL_PERMISSIONS[action];
  return actor.permissions.includes(general) && !denied.has(general);
}

/** Os lados que o ator pode nesta ação — o recorte da lista (itens E total) sai daqui. */
export function allowedTitleDirections(actor: TitleAccessActor, action: FinancialTitleAction): readonly FinancialTitleDirection[] {
  return FINANCIAL_TITLE_DIRECTIONS.filter((direction) => canActOnTitle(actor, action, direction));
}

export function assertTitleScreen(actor: TitleAccessActor, direction?: string): void {
  const screened = actor.screenedDirections;
  const titleSide = FINANCIAL_TITLE_DIRECTIONS.find((side) => side === direction);
  if (screened && (screened.length === 0 || (titleSide !== undefined && !screened.includes(titleSide)))) {
    throw new FinancialTitleError(403, "FORBIDDEN", "screen_permission_required",
      "A classified screen permission is required for this operation.");
  }
}

export function directionForbiddenError(): FinancialTitleError {
  return new FinancialTitleError(
    403,
    "FINANCIAL_TITLE_FORBIDDEN",
    "direction_forbidden",
    "The actor is not allowed to act on this side of the financial titles.",
  );
}

export function assertTitleDirection(actor: TitleAccessActor, action: FinancialTitleAction, direction: string): void {
  if (!canActOnTitle(actor, action, direction)) {
    throw directionForbiddenError();
  }
}
