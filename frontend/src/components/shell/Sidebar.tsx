import { Bell, ChevronLeft, ChevronRight, LogOut, Search, Settings, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { PATIOSUL_CAMINHONETE } from "../../brand/patiosul";

// B-MARCA-LOGIN-SIDEBAR (fatia S1) — a sidebar da marca Pátio Sul ERP, na biblioteca (CLAUDE.md §4 item 3).
// Alvo: docs/claude-code-handoff/screen-refs/sidebar-patiosul.reference.html (a V4 aprovada em 28/11, CLAUDE.md §11).
// O componente SÓ DESENHA (seção 4.4 do plano): recebe prontos os grupos, os contadores, quem entrou e as ações. Não lê
// permissão, não busca dado e não decide quem vê o quê — isso continua no shell que o monta. Cor só por token: as classes
// `.ps-sb…` vivem em `styles/marca.css` e leem os `--ps-sb-*` de `styles/tokens/tokens.css`.

export type SidebarItem = { readonly label: string; readonly path: string; readonly icon: LucideIcon };
export type SidebarGroup = { readonly label: string; readonly items: readonly SidebarItem[] };
/** Contador de um item: o número real e a unidade que vai no nome acessível ("pendentes", "não lidas"; no singular, `unitOne`). */
export type SidebarCount = { readonly value: number; readonly unit: string; readonly unitOne?: string };

export type SidebarProps = {
  readonly id?: string;
  /** O nome do único `nav` da página ("Menu principal"). */
  readonly navLabel: string;
  readonly groups: readonly SidebarGroup[];
  /** O caminho do item ativo (ver `activeSidebarPath`); nenhum ou um só item recebe `aria-current="page"`. */
  readonly activePath: string | null;
  readonly counts?: Readonly<Record<string, SidebarCount>>;
  /** O nome de quem entrou, da sessão. Sem nome, o bloco mostra o perfil. */
  readonly userName?: string | null;
  readonly roleLabel: string;
  /** O nome ao lado da caminhonete (organização ou pátio). Sem nome, só a caminhonete. */
  readonly placeName?: string | null;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onSignOut: () => void;
  /** Encaixe da busca (abre a paleta de comandos). Sem ele, a busca não é desenhada. */
  readonly onOpenSearch?: () => void;
  /** A lista da busca aberta: desce ancorada no próprio campo. Fechada, não desenha nada. */
  readonly searchPanel?: ReactNode;
  /** Encaixe do sino. `null`/ausente: sem sino (quem não lê notificações). */
  readonly bell?: { readonly href: string; readonly unread: number } | null;
  /** A engrenagem de "Minhas configurações" no cartão de quem entrou. */
  readonly settingsHref?: string;
  /** A foto da própria pessoa; sem ela, as iniciais. */
  readonly photoUrl?: string | null;
};

const SEARCH_LABEL = "Buscar ou ir para…";

/** O número que o contador mostra: nada para zero (ou menos), "99+" acima de 99. */
export function formatSidebarCount(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return value > 99 ? "99+" : String(Math.floor(value));
}

/**
 * O item ativo para a rota atual: o de caminho mais longo que é a rota ou um prefixo dela por segmento. Item com
 * parâmetros (`/finance?aba=rec`) só vale quando a rota tem os mesmos parâmetros, e aí vence o item sem parâmetro.
 */
export function activeSidebarPath(groups: readonly SidebarGroup[], pathname: string, search = ""): string | null {
  const params = new URLSearchParams(search);
  let best: { path: string; score: number } | null = null;
  for (const group of groups) {
    for (const item of group.items) {
      const [base, query = ""] = item.path.split("?");
      const inside = pathname === base || pathname.startsWith(`${base === "/" ? "" : base}/`);
      if (!inside) continue;
      const wanted = [...new URLSearchParams(query)];
      if (wanted.some(([key, value]) => params.get(key) !== value)) continue;
      const score = base.length * 10 + wanted.length;
      if (!best || score > best.score) best = { path: item.path, score };
    }
  }
  return best?.path ?? null;
}

function initials(text: string): string {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function Sidebar({
  id = "ps-sb",
  navLabel,
  groups,
  activePath,
  counts = {},
  userName,
  roleLabel,
  placeName,
  collapsed,
  onToggleCollapsed,
  onSignOut,
  onOpenSearch,
  searchPanel,
  bell,
  settingsHref,
  photoUrl,
}: SidebarProps) {
  const toggleLabel = collapsed ? "Expandir menu" : "Recolher menu";
  const displayName = userName?.trim() ? userName.trim() : roleLabel;
  const bellCount = bell ? formatSidebarCount(bell.unread) : null;

  return (
    <aside className="ps-sb" id={id} data-estado={collapsed ? "recolhida" : "aberta"}>
      <button type="button" className="ps-sb__borda" aria-controls={id} aria-expanded={!collapsed} aria-label={toggleLabel} title={toggleLabel} onClick={onToggleCollapsed}>
        <span className="ps-sb__chev-e">
          <ChevronLeft size={14} aria-hidden="true" focusable="false" />
        </span>
        <span className="ps-sb__chev-d">
          <ChevronRight size={14} aria-hidden="true" focusable="false" />
        </span>
      </button>

      <div className="ps-sb__topo">
        <span className="ps-sb__marca" title={collapsed ? placeName ?? undefined : undefined}>
          {/* Decorativa: quem dá o nome é o texto ao lado, lido uma vez só (também recolhida, onde ele some da vista). */}
          <img className="ps-sb__caminhonete" src={PATIOSUL_CAMINHONETE} width={384} height={107} alt="" />
          {placeName ? (
            <span className="ps-sb__nome" title={collapsed ? undefined : placeName}>
              {placeName}
            </span>
          ) : null}
        </span>
        {bell ? (
          <Link
            className="ps-sb__btn ps-sb__sino ps-alvo"
            to={bell.href}
            title="Notificações"
            aria-label={bellCount ? `Abrir notificações, ${Math.floor(bell.unread)} ${Math.floor(bell.unread) === 1 ? "não lida" : "não lidas"}` : "Abrir notificações"}
          >
            <Bell size={16} aria-hidden="true" focusable="false" />
            {bellCount ? (
              <span className="ps-sb__bolha" aria-hidden="true">
                {bellCount}
              </span>
            ) : null}
          </Link>
        ) : null}
      </div>

      <div className="ps-sb__usuario">
        <span className="ps-sb__avatar" aria-hidden="true">
          {photoUrl ? <img src={photoUrl} alt="" /> : initials(displayName)}
        </span>
        <div className="ps-sb__info">
          <b title={displayName}>{displayName}</b>
          {displayName !== roleLabel ? <small>{roleLabel}</small> : null}
        </div>
        {settingsHref ? (
          <Link
            className="ps-sb__btn ps-sb__ajustes ps-alvo"
            to={settingsHref}
            title="Minhas configurações"
            aria-label="Minhas configurações"
            aria-current={activePath === settingsHref ? "page" : undefined}
          >
            <Settings size={16} aria-hidden="true" focusable="false" />
          </Link>
        ) : null}
      </div>

      <div className="ps-sb__linha">
        {onOpenSearch ? (
          <span className="ps-sb__busca-ancora">
            <button type="button" className="ps-sb__busca ps-alvo" aria-keyshortcuts="Control+K" title={collapsed ? SEARCH_LABEL : undefined} onClick={onOpenSearch}>
              <Search size={16} aria-hidden="true" focusable="false" />
              <span className="ps-sb__busca-texto">{SEARCH_LABEL}</span>
              <kbd className="ps-sb__kbd" aria-hidden="true">
                Ctrl K
              </kbd>
            </button>
            {searchPanel}
          </span>
        ) : null}
      </div>

      <nav className="ps-sb__menu" aria-label={navLabel}>
        {groups.map((group, index) => {
          const labelId = `${id}-g${index + 1}`;
          return (
            <div className="ps-sb__grupo" role="group" aria-labelledby={labelId} key={group.label}>
              <p className="ps-sb__rotulo" id={labelId} aria-hidden="true">
                {group.label}
              </p>
              <ul className="ps-sb__lista">
                {group.items.map((item) => {
                  const count = counts[item.path];
                  const shown = count ? formatSidebarCount(count.value) : null;
                  const Icon = item.icon;
                  return (
                    <li key={item.path}>
                      <Link
                        className="ps-sb__item"
                        to={item.path}
                        aria-current={item.path === activePath ? "page" : undefined}
                        aria-label={shown && count ? `${item.label}, ${Math.floor(count.value)} ${Math.floor(count.value) === 1 && count.unitOne ? count.unitOne : count.unit}` : undefined}
                        title={collapsed ? item.label : undefined}
                      >
                        <Icon size={18} aria-hidden="true" focusable="false" />
                        <span className="ps-sb__texto">{item.label}</span>
                        {shown ? (
                          <span className="ps-sb__cont" aria-hidden="true">
                            {shown}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="ps-sb__fim">
        <button type="button" className="ps-sb__item ps-sb__sair" title={collapsed ? "Sair" : undefined} onClick={onSignOut}>
          <LogOut size={18} aria-hidden="true" focusable="false" />
          <span className="ps-sb__texto">Sair</span>
        </button>
      </div>
    </aside>
  );
}
