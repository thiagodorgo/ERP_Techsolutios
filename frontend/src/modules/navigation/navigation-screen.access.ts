import { matchPath } from "react-router-dom";

import type { ReportNavigationMenu } from "./report-navigation.access";

/** A lista efetiva precisa oferecer ao menos um destino da organização. */
export function hasOrganizationNavigation(menu: ReportNavigationMenu): boolean {
  const hasMetadata = menu.hasMetadata ?? (menu.governedPaths.length > 0 || !!menu.screenRoutes?.length);
  return hasMetadata && menu.items.some(({ status }) => status !== "planned");
}

/** A rota ou aba mais específica decide. Rotas com parâmetros não substituem um caminho literal. */
export function navigationScreenAllows(menu: ReportNavigationMenu, path: string): boolean {
  if (!hasOrganizationNavigation(menu)) return false;

  const [pathname = "/", search] = path.split("?", 2);
  const query = new URLSearchParams(search);
  let best = -1;
  let allowed = false;

  for (const screen of menu.screenRoutes ?? []) {
    for (const route of screen.paths) {
      const [pattern = "/", filter] = route.split("?", 2);
      if (!matchPath(pattern, pathname)) continue;
      const matchesQuery = [...new URLSearchParams(filter)].every(([key, value]) => {
        const current = query.get(key);
        return current === value || (key === "aba" && value === "extrato" && current === "ext");
      });
      if (!matchesQuery) continue;

      const rank = pattern.split("/").filter((segment) => segment && !segment.startsWith(":")).length * 2
        + Number(filter !== undefined);
      const granted = menu.allowedScreenIds?.includes(screen.id) === true;
      if (rank > best) {
        best = rank;
        allowed = granted;
      } else if (rank === best && granted) {
        allowed = true;
      }
    }
  }
  return best < 0 || allowed;
}
