import { MODULE_NAV, buildSidebarNav, computeHiddenNavPaths } from "../../layouts/appSidebarNav";
import type { ReportNavigationSession } from "../../modules/navigation/report-navigation.access";
import { canOpenDestination } from "./route-access";

// Destino navegável da paleta (Ctrl+K): rótulo PT-BR + rota real + grupo (seção) PT-BR.
export type CommandDestination = {
  label: string;
  path: string;
  group: string;
  /** Item da tela aberta (ver `sources.ts`): abre por aqui em vez de navegar. */
  open?: () => void;
};

/** O que a pessoa abre entre os itens de um menu: a MESMA decisão para o menu lateral e para a busca. */
export function openableNav<Group extends { readonly items: readonly { readonly path: string }[] }>(
  groups: readonly Group[],
  can: (permission: string) => boolean,
  session?: ReportNavigationSession,
): Group[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => canOpenDestination(item.path, { can, session })) }))
    .filter((group) => group.items.length > 0);
}

// A busca só oferece o que está no menu da pessoa E cuja rota abre para ela (`route-access.ts`). Destino sem regra
// conhecida não é oferecido (fail-closed, D-DONO-2912-BUSCA-SO-O-QUE-ENXERGA).
export function buildCommandDestinations(
  roles: readonly string[],
  can: (permission: string) => boolean,
  reportSession?: ReportNavigationSession,
  groupPanelOrganizations: number | null = null,
): CommandDestination[] {
  const seen = new Set<string>();
  const destinations: CommandDestination[] = [];

  // A mesma regra de módulo do menu lateral: o que o servidor governa e não devolve no menu, a paleta não oferece.
  const hidden = reportSession
    ? computeHiddenNavPaths(reportSession.menu.items, reportSession.menu.governedPaths, reportSession.permissions, reportSession.backendRoles)
    : new Set<string>();

  for (const group of openableNav(buildSidebarNav(roles, hidden, groupPanelOrganizations, Object.keys(MODULE_NAV), reportSession), can, reportSession)) {
    for (const item of group.items) {
      if (seen.has(item.path)) continue;
      seen.add(item.path);
      destinations.push({ label: item.label, path: item.path, group: group.label });
    }
  }

  return destinations;
}

// Normaliza para busca insensível a acento e caixa (NFD decompõe o acento em marca
// diacrítica combinante, depois removida via \p{Diacritic}).
export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

// Filtra destinos por texto digitado (match no rótulo, sem acento-sensível).
// Query vazia → todos os destinos permitidos.
export function filterDestinations(
  destinations: readonly CommandDestination[],
  query: string,
): CommandDestination[] {
  const normalized = normalizeText(query);
  if (!normalized) return [...destinations];
  return destinations.filter((destination) => normalizeText(destination.label).includes(normalized));
}

/** Nomes usados por mais de um destino (ex.: "Acessos" em Administração e em Telemetria). */
export function repeatedLabels(destinations: readonly CommandDestination[]): ReadonlySet<string> {
  const seen = new Set<string>();
  return new Set(destinations.filter(({ label }) => seen.size === seen.add(label).size).map(({ label }) => label));
}

// Detecta o atalho de abertura: Ctrl+K (Win/Linux) ou ⌘K (macOS).
export function isOpenShortcut(event: { ctrlKey?: boolean; metaKey?: boolean; key?: string }): boolean {
  return Boolean((event.ctrlKey || event.metaKey) && (event.key ?? "").toLowerCase() === "k");
}

// Move a seleção com rolagem circular dentro de [0, length).
export function nextIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return (current + delta + length) % length;
}

// Ação resolvida a partir de uma tecla na paleta aberta (input em foco).
export type PaletteKeyAction =
  | { type: "close" }
  | { type: "navigate"; path: string }
  | { type: "move"; index: number }
  | { type: "none" };

// Traduz a tecla em ação pura (testável): Esc fecha, setas movem, Enter navega ao
// destino selecionado. Demais teclas seguem para o input (digitação → filtro).
export function resolvePaletteKey(
  key: string,
  results: readonly CommandDestination[],
  activeIndex: number,
): PaletteKeyAction {
  switch (key) {
    case "Escape":
      return { type: "close" };
    case "ArrowDown":
      return { type: "move", index: nextIndex(activeIndex, 1, results.length) };
    case "ArrowUp":
      return { type: "move", index: nextIndex(activeIndex, -1, results.length) };
    case "Enter": {
      const destination = results[activeIndex];
      return destination ? { type: "navigate", path: destination.path } : { type: "none" };
    }
    default:
      return { type: "none" };
  }
}

// Id estável de cada opção (para aria-activedescendant / aria-selected).
export function optionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}
