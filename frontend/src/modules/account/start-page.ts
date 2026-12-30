// B-CONFIGURACOES-USUARIO — a "Tela inicial": a lista é o próprio menu da pessoa (mesmo cálculo do shell), e a escolha só
// vale enquanto a tela continuar nele. O servidor continua sendo a autoridade de acesso.
import { openableNav } from "../../components/command-palette/logic";
import { buildSidebarNav, computeHiddenNavPaths } from "../../layouts/appSidebarNav";
import type { ReportNavigationMenu } from "../navigation/report-navigation.access";
import { adaptBackendNavigationMenu } from "../navigation/navigation.adapter";
import type { BackendNavigationMenuResponse } from "../navigation/navigation.types";
import { getNavigationMenu } from "../navigation/navigation.service";
import { getAccountPreferences, type AccountContext } from "./account.service";

export type StartPageGroup = { readonly label: string; readonly items: readonly { readonly label: string; readonly path: string }[] };

export type StartPageUser = {
  readonly roles?: readonly string[];
  readonly permissions: readonly string[];
  readonly backendRoles?: readonly string[];
};

const NO_MENU: ReportNavigationMenu = { items: [], governedPaths: [], enabledModules: [] };
const PREFERENCE_TIMEOUT_MS = 3_000;

export function startPageGroups(user: StartPageUser, menu: ReportNavigationMenu = NO_MENU): readonly StartPageGroup[] {
  const hidden = computeHiddenNavPaths(menu.items, menu.governedPaths, user.permissions, user.backendRoles);
  const session = { ...user, menu };
  const nav = buildSidebarNav(user.roles ?? [], hidden, null, [], session);
  return (
    openableNav(nav, (permission) => user.permissions.includes(permission), session)
      .map((group) => ({
        label: group.label,
        // O servidor só guarda caminho simples; atalho com filtro na rota fica de fora.
        items: group.items.filter((item) => !item.path.includes("?")).map((item) => ({ label: item.label, path: item.path })),
      }))
      .filter((group) => group.items.length > 0)
  );
}

/** O mesmo menu do servidor que o shell usa: a tela fora dele abriria em "acesso não autorizado". */
function readMenu(response: BackendNavigationMenuResponse): ReportNavigationMenu {
  return {
    items: adaptBackendNavigationMenu(response),
    governedPaths: response.metadata?.governedPaths ?? [],
    enabledModules: response.metadata?.enabledModules ?? [],
    allowedScreenIds: response.metadata?.allowedScreenIds,
    screenRoutes: response.metadata?.screenRoutes,
  };
}

/** O menu só é pedido a quem escolheu uma tela inicial. */
async function readChoice(context: AccountContext) {
  const path = (await getAccountPreferences(context))?.startPage;
  if (!path) return undefined;
  const response = await getNavigationMenu(undefined, context);
  return {
    path,
    menu: readMenu(response),
    allowedScreenPermissions: response.metadata?.allowedScreenPermissions ?? [],
  };
}

/** A preferência só vale para tela que a pessoa pode abrir; sem preferência, sem acesso ou sem resposta, a do perfil. */
export async function resolveStartRoute(context: AccountContext, user: StartPageUser, fallback: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const chosen = await Promise.race([
    readChoice(context).catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), PREFERENCE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!chosen) return fallback;
  const permissions = [
    ...user.permissions.filter((permission) => !permission.startsWith("screen:")),
    ...chosen.allowedScreenPermissions,
  ];
  const allowed = startPageGroups({ ...user, permissions }, chosen.menu)
    .some((group) => group.items.some((item) => item.path === chosen.path));
  return allowed ? chosen.path : fallback;
}
