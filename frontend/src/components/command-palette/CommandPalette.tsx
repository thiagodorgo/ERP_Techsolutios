import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { useNavigate } from "react-router-dom";

import type { ReportNavigationSession } from "../../modules/navigation/report-navigation.access";
import { usePermissions } from "../../providers/PermissionProvider";
import {
  buildCommandDestinations,
  filterDestinations,
  optionId,
  repeatedLabels,
  resolvePaletteKey,
  type CommandDestination,
} from "./logic";
import {
  collectPaletteItems,
  eligiblePaletteSources,
  getPaletteSources,
  getServerPaletteSources,
  searchPaletteItems,
  subscribePaletteSources,
  type PaletteSearchResult,
} from "./sources";

const LIST_ID = "command-palette-list";

// Apresentação pura (testável em SSR): campo + listbox ancorados na busca da barra lateral. Sem véu e sem diálogo modal
// (D-DONO-2912-BUSCA-NA-BARRA-LATERAL): a tela continua visível e usável.
// Sem estado próprio — recebe tudo por props, o que permite validar a11y e o
// estado "Nenhum resultado" sem depender de efeitos de teclado.
export function CommandPaletteView({
  query,
  searchState = "idle",
  results,
  activeIndex,
  inputRef,
  panelRef,
  repeated,
  searchStatus,
  emptyText = "Nenhum resultado",
  onQueryChange,
  onKeyDown,
  onSelect,
}: {
  query: string;
  searchState?: "idle" | "loading" | "failed";
  results: readonly CommandDestination[];
  activeIndex: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  panelRef?: RefObject<HTMLDivElement | null>;
  /** Nomes que se repetem entre os destinos da pessoa: só eles mostram o módulo embaixo. */
  repeated?: ReadonlySet<string>;
  searchStatus?: "loading" | "failed" | undefined;
  /** O que dizer sem nada na lista: "Nenhum resultado" só vale quando os registros da tela foram mesmo procurados. */
  emptyText?: string;
  onQueryChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onSelect: (destination: CommandDestination) => void;
}) {
  const activeDescendant = results.length > 0 ? optionId(LIST_ID, activeIndex) : undefined;

  return (
    <div ref={panelRef} className="command-palette" role="search" aria-label="Ir para">
        <div className="command-palette__search">
          <Search size={18} aria-hidden />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={LIST_ID}
            aria-activedescendant={activeDescendant}
            aria-label="Buscar destino"
            placeholder="Buscar ou ir para…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>

        <div className="command-palette__popup">
          {searchStatus === "failed" ? (
            <p className="command-palette__empty" role="alert">Não foi possível pesquisar os itens desta tela. Tente novamente.</p>
          ) : null}
          {results.length > 0 ? (
            <ul className="command-palette__list" id={LIST_ID} role="listbox" aria-label="Destinos">
              {results.map((destination, index) => (
                <li
                  key={destination.path}
                  id={optionId(LIST_ID, index)}
                  role="option"
                  aria-selected={index === activeIndex}
                  className="command-palette__option"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onSelect(destination);
                  }}
                >
                  <span>{destination.label}</span>
                  {/* O módulo só aparece quando dois destinos têm o mesmo nome; para o leitor de tela, sempre. */}
                  {destination.group ? <span className={repeated?.has(destination.label) ? "command-palette__option-path" : "sr-only"}>{destination.group}</span> : null}
                </li>
              ))}
            </ul>
          ) : searchState === "idle" ? (
            <p className="command-palette__empty">{emptyText}</p>
          ) : null}
          {searchState === "loading" && results.length === 0 ? (
            <p className="command-palette__empty" role="status">Buscando…</p>
          ) : null}
          {searchState === "failed" ? (
            <p className="command-palette__empty" role="alert">
              Não foi possível buscar os registros da tela.{results.length === 0 ? " Pressione Enter para tentar de novo." : ""}
            </p>
          ) : null}
        </div>
    </div>
  );
}

// Controlador: gerencia busca/seleção/foco e navega. Controlado por open/onClose
// (o AppShell é dono do estado via useCommandPalette, para o atalho global Ctrl+K).
// `destinations` é opcional: sem ele vale a lista da organização (padrão de sempre); o console da plataforma passa a dele.
export function CommandPalette({
  open,
  onClose,
  destinations: provided,
  reportSession,
  groupPanelOrganizations = null,
}: {
  open: boolean;
  onClose: () => void;
  destinations?: readonly CommandDestination[];
  reportSession?: ReportNavigationSession;
  /** Pátios no Painel do grupo: com menos de 2 ele não está no menu nem na busca. */
  groupPanelOrganizations?: number | null;
}) {
  const navigate = useNavigate();
  const { roles, can, activeContext } = usePermissions();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const destinations = useMemo(
    () => provided ?? buildCommandDestinations(roles, can, reportSession, groupPanelOrganizations),
    [provided, roles, can, reportSession, groupPanelOrganizations],
  );
  const repeated = useMemo(() => repeatedLabels(destinations), [destinations]);
  const registered = useSyncExternalStore(subscribePaletteSources, getPaletteSources, getServerPaletteSources);
  const [found, setFound] = useState<{
    readonly query: string;
    readonly context: typeof activeContext;
    readonly bySource: PaletteSearchResult;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A lista visível acompanha a inscrição atual de cada fonte, sem esperar outra consulta.
  const current = found?.query === query && found.context === activeContext ? found.bySource : null;
  const { items, failed } = useMemo(() => collectPaletteItems(current, registered), [current, registered]);
  const eligible = eligiblePaletteSources(query, registered);
  const loading = eligible.some((source) => !current?.has(source));
  const emptyText = eligible.length > 0 ? undefined
    : registered.size > 0 ? "Continue digitando para buscar nesta tela."
    : "Nenhuma tela com esse nome. Para achar um registro, abra a lista dele.";
  const searchState = failed ? "failed" : loading ? "loading" : "idle";
  useEffect(() => {
    if (!open || eligiblePaletteSources(query, registered).length === 0) return;
    let active = true;
    const timer = setTimeout(() => {
      void searchPaletteItems(query, registered).then((bySource) => {
        if (active) setFound({ query, context: activeContext, bySource });
      });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, query, attempt, activeContext, registered]);
  const results = useMemo<readonly CommandDestination[]>(
    () => [
      ...items.map((item) => ({ label: item.label, path: `item:${item.id}`, group: "", open: item.open })),
      ...filterDestinations(destinations, query),
    ],
    [destinations, items, query],
  );

  // Ao abrir: limpa a busca, reseta a seleção e prende o foco no input.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setFound(null);
    setActiveIndex(0);
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  // Ao fechar, devolve o foco a quem estava com ele ao abrir (botão da sidebar ou o que tinha o foco).
  // Se o clique fora já levou o foco a outro controle, ele fica onde a pessoa clicou.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    return () => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body || active === inputRef.current || active === previous || !active.isConnected) previous?.focus?.();
    };
  }, [open]);

  // Clique fora fecha. A âncora (o botão da busca e este painel) não conta como fora.
  useEffect(() => {
    if (!open) return;
    function onClickOutside(event: Event) {
      const anchor = panelRef.current?.parentElement;
      if (anchor && !anchor.contains?.(event.target as Node)) onClose();
    }
    document.addEventListener?.("click", onClickOutside, true);
    return () => document.removeEventListener?.("click", onClickOutside, true);
  }, [open, onClose]);

  // Mantém a seleção dentro do range quando a lista filtrada encolhe.
  useEffect(() => {
    setActiveIndex((index) => (results.length === 0 ? 0 : Math.min(index, results.length - 1)));
  }, [results.length]);

  if (!open) return null;

  function go(destination: CommandDestination) {
    if (destination.open) destination.open();
    else navigate(destination.path);
    onClose();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Não é diálogo modal: Tab fecha e segue. O foco volta a quem abriu antes de o navegador andar.
    if (event.key === "Tab") {
      onClose();
      return;
    }
    if (event.key === "Enter" && searchState === "failed" && results.length === 0) {
      event.preventDefault();
      setFound(null);
      setAttempt((current) => current + 1);
      return;
    }
    const action = resolvePaletteKey(event.key, results, activeIndex);
    if (action.type === "none") return;
    event.preventDefault();
    if (action.type === "close") onClose();
    else if (action.type === "move") setActiveIndex(action.index);
    else if (action.type === "navigate") go(results[activeIndex]!);
  }

  return (
    <CommandPaletteView
      query={query}
      searchState={searchState}
      emptyText={emptyText}
      results={results}
      activeIndex={activeIndex}
      inputRef={inputRef}
      panelRef={panelRef}
      repeated={repeated}
      onQueryChange={(value) => {
        setFound(null);
        setQuery(value);
      }}
      onKeyDown={onKeyDown}
      onSelect={go}
    />
  );
}
