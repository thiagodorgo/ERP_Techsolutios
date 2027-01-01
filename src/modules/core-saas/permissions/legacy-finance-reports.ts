import { ROLE_PERMISSIONS, type Role } from "./catalog.js";

// D-DONO-0101 — o Financeiro do sistema antigo recebeu Cheques e Contas. As duas chaves de relatório que a tela de Contas
// pede também abrem outros relatórios; para quem as tem SÓ por este perfil, elas valem apenas em Contas. Cada um dos outros
// continua como era: abre quando a tela dele é concedida à pessoa.
const ROLE: Role = "legacy_finance";
const REPORT_KEYS: ReadonlySet<string> = new Set(["reports:read", "reports:money:read"]);
const ACCOUNTS = /^\/api\/v1\/reports\/(?:financial-titles(?:\/export)?|exports\/[^/]+|scopes)\/?$/i;
const GRANTED_SCREENS: readonly (readonly [RegExp, string])[] = [
  [/^\/api\/v1\/reports\/monthly-authority-information(?:\/.*)?$/i, "screen:reports.monthlyAuthority"],
  [/^\/api\/v1\/reports\/payment-receipts(?:\/.*)?$/i, "screen:reports.paymentReceipts"],
  [/^\/api\/v1\/reports\/stock(?:\/.*)?$/i, "screen:reports.stock"],
  [/^\/api\/v1\/reports\/billing(?:\/.*)?$/i, "screen:reports.billing"],
];
const ACCOUNTS_MENU_ITEM = "reports.financialTitles";

type Actor = { readonly roles?: readonly string[]; readonly permissions: readonly string[] };

/** Verdadeiro para quem tem a chave só por este perfil. Outro perfil que já a dá mantém o alcance dele. */
export function holdsReportKeyOnlyForAccounts(roles: readonly string[] | undefined, key: string): boolean {
  return REPORT_KEYS.has(key) && !!roles?.includes(ROLE) && !roles.some((role) =>
    role !== ROLE && (ROLE_PERMISSIONS[role as Role] as readonly string[] | undefined)?.includes(key));
}

/** A chave de relatório vale nesta operação? */
export function reportKeyApplies(actor: Actor, key: string, path: string): boolean {
  if (!holdsReportKeyOnlyForAccounts(actor.roles, key)) return true;
  return ACCOUNTS.test(path) || GRANTED_SCREENS.some(([pattern, screen]) => pattern.test(path) && actor.permissions.includes(screen));
}

/** Valores em dinheiro fora de Contas (margem por veículo, termo do arrematante). */
export function seesReportMoney(actor: Actor): boolean {
  return actor.permissions.includes("reports:money:read") && !holdsReportKeyOnlyForAccounts(actor.roles, "reports:money:read");
}

export function reportMenuItemAllowed(
  actor: Actor,
  item: { readonly id: string; readonly requiredPermissions: readonly string[]; readonly requiredAllPermissions?: readonly string[] },
): boolean {
  const keys = [...item.requiredPermissions, ...(item.requiredAllPermissions ?? [])];
  return item.id === ACCOUNTS_MENU_ITEM || actor.permissions.includes(`screen:${item.id}`)
    || !keys.some((key) => holdsReportKeyOnlyForAccounts(actor.roles, key));
}
