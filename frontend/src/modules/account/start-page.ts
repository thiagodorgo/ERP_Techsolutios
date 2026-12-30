// B-CONFIGURACOES-USUARIO — a "Tela inicial": a lista é o próprio menu da pessoa (mesmo cálculo do shell), e a escolha só
// vale enquanto a tela continuar nele. O servidor continua sendo a autoridade de acesso.
import { platformMenuGroups } from "../../navigation/platformNavigation";
import { buildSidebarNav, computeHiddenNavPaths } from "../../layouts/appSidebarNav";
import type { ReportNavigationMenu } from "../navigation/report-navigation.access";
import { adaptBackendNavigationMenu } from "../navigation/navigation.adapter";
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
  return (
    buildSidebarNav(user.roles ?? [], hidden, null, [], { ...user, menu })
      .map((group) => ({
        label: group.label,
        // O servidor só guarda caminho simples; atalho com filtro na rota fica de fora.
        items: group.items.filter((item) => !item.path.includes("?")).map((item) => ({ label: item.label, path: item.path })),
      }))
      .filter((group) => group.items.length > 0)
  );
}

/** O mesmo menu do servidor que o shell usa: a tela fora dele abriria em "acesso não autorizado". */
async function readMenu(context: AccountContext): Promise<ReportNavigationMenu> {
  const response = await getNavigationMenu(undefined, context);
  return {
    items: adaptBackendNavigationMenu(response),
    governedPaths: response.metadata?.governedPaths ?? [],
    enabledModules: response.metadata?.enabledModules ?? [],
  };
}

export function platformStartPageGroups(user: StartPageUser): readonly StartPageGroup[] {
  return platformMenuGroups({ roles: user.roles ?? [], permissions: user.permissions });
}

async function readChoice(context: AccountContext, user: StartPageUser, scope: "tenant" | "platform"): Promise<string | undefined> {
  const path = (await getAccountPreferences(context))?.startPage;
  if (!path) return undefined;
  const groups = scope === "platform" ? platformStartPageGroups(user) : startPageGroups(user, await readMenu(context));
  return groups.some((group) => group.items.some((item) => item.path === path)) ? path : undefined;
}

/** A escolha só vale enquanto o destino estiver no menu efetivo. */
export async function resolveStartRoute(
  context: AccountContext,
  user: StartPageUser,
  fallback: string,
  scope: "tenant" | "platform" = "tenant",
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const chosen = await Promise.race([
      readChoice(context, user, scope).catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), PREFERENCE_TIMEOUT_MS);
      }),
    ]);
    return chosen ?? fallback;
  } finally {
    clearTimeout(timer);
  }
}
