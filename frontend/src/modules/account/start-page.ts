// B-CONFIGURACOES-USUARIO — a "Tela inicial": a lista é o próprio menu da pessoa (mesmo cálculo do shell), e a escolha só
// vale enquanto a tela continuar nele. O servidor continua sendo a autoridade de acesso.
import { buildSidebarNav, computeHiddenNavPaths } from "../../layouts/appSidebarNav";
import { getAccountPreferences, type AccountContext } from "./account.service";

export type StartPageGroup = { readonly label: string; readonly items: readonly { readonly label: string; readonly path: string }[] };

export type StartPageUser = {
  readonly roles?: readonly string[];
  readonly permissions: readonly string[];
  readonly backendRoles?: readonly string[];
};

type Menu = {
  readonly items: readonly { readonly path: string; readonly status?: string }[];
  readonly governedPaths: readonly string[];
};

const NO_MENU: Menu = { items: [], governedPaths: [] };
const PREFERENCE_TIMEOUT_MS = 3_000;

export function startPageGroups(user: StartPageUser, menu: Menu = NO_MENU): readonly StartPageGroup[] {
  const hidden = computeHiddenNavPaths(menu.items, menu.governedPaths, user.permissions, user.backendRoles);
  return (
    buildSidebarNav(user.roles ?? [], hidden)
      .map((group) => ({
        label: group.label,
        // O servidor só guarda caminho simples; atalho com filtro na rota fica de fora.
        items: group.items.filter((item) => !item.path.includes("?")).map((item) => ({ label: item.label, path: item.path })),
      }))
      .filter((group) => group.items.length > 0)
  );
}

export async function resolveStartRoute(context: AccountContext, user: StartPageUser, fallback: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const preferred = await Promise.race([
    getAccountPreferences(context).then((preferences) => preferences?.startPage, () => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), PREFERENCE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  const allowed = startPageGroups(user).some((group) => group.items.some((item) => item.path === preferred));
  return preferred && allowed ? preferred : fallback;
}
