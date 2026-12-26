import { Check, Palette } from "lucide-react";
import type { CSSProperties, KeyboardEvent } from "react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { announceAccountChanged, saveColorScheme } from "../account/account.service";
import { appearanceScreensFor, type AppearanceScope, type AppearanceScreen } from "./appearance.registry";
import { defaultAppearanceFor } from "./appearance.storage";
import {
  DEFAULT_THEME_COLOR,
  THEME_COLORS,
  THEME_COLOR_LABELS,
  chooseThemeColor,
  readAppliedThemeColor,
  subscribeThemeColor,
  syncPersonalThemeColor,
  type ThemeColor,
} from "./theme.storage";
import { useScreenAppearance } from "./useScreenAppearance";

// B-APARENCIA-USUARIO — a escolha da aparência fica no MENU DO USUÁRIO (D-APARENCIA-RESPOSTAS (c)), que no shell
// é o rodapé da barra lateral (avatar · nome · papel · Sair). Aberto a TODO usuário autenticado: é preferência
// pessoal, não configuração da organização — nenhuma permissão, nenhum papel decide se o item aparece.
// Modelo do menu suspenso: `modules/fleet/damages/pages/DanosPage.tsx` (StatusTransitionMenu): camada que fecha
// no clique fora, Escape devolve o foco ao gatilho, foco no primeiro item, itens com `.ui-menu-item`.

const wrapStyle: CSSProperties = { position: "relative", display: "flex", flexShrink: 0 };
const overlayStyle: CSSProperties = { position: "fixed", inset: 0, zIndex: 40, background: "transparent", border: "none", cursor: "default" };
// B-APAR-OS — com as telas da trilha B-APAR (até 9 grupos × 3 opções) o painel passaria de ~1.200 px e sairia da
// janela, porque abre PARA CIMA a partir do rodapé da barra lateral sem limite. Agora tem altura máxima relativa à janela
// e rola por dentro; ao abrir, o item marcado recebe o foco e entra à vista. Só este componente: `layouts/**` intocado.
export const APPEARANCE_PANEL_STYLE: CSSProperties = {
  position: "absolute",
  bottom: "calc(100% + 10px)",
  left: 0,
  zIndex: 41,
  width: 268,
  background: "#fff",
  border: "1px solid #E2E8F0",
  borderRadius: 12,
  boxShadow: "0 12px 32px rgb(15 23 42 / 18%)",
  padding: 10,
  color: "#0F172A",
  maxHeight: "min(560px, calc(100vh - 96px))",
  overflowY: "auto",
  overscrollBehavior: "contain",
};
const titleStyle: CSSProperties = { fontSize: 13, fontWeight: 800, padding: "2px 6px 0" };
const noteStyle: CSSProperties = { fontSize: 11.5, color: "#64748B", padding: "2px 6px 8px", lineHeight: 1.4 };
const groupLabelStyle: CSSProperties = { fontSize: 10.5, fontWeight: 800, letterSpacing: ".07em", color: "#64748B", padding: "8px 6px 4px", textTransform: "uppercase" };
const itemStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  minHeight: 36,
  padding: "6px 8px",
  border: "none",
  borderRadius: 8,
  font: "inherit",
  fontSize: 13,
  color: "#0F172A",
  textAlign: "left",
  cursor: "pointer",
};
const badgeStyle: CSSProperties = { marginLeft: "auto", fontSize: 10.5, fontWeight: 700, color: "#64748B" };

// B-ASS-10b (T5) — `scope` (padrão "tenant"): o shell da organização lista as telas da organização; o console da plataforma
// (`PlatformLayout`) monta `scope="platform"` e lista só as telas dele. O usuário de organização não vê "Cloud Billing".
export function AppearanceMenu({ triggerStyle, scope = "tenant" }: { readonly triggerStyle?: CSSProperties; readonly scope?: AppearanceScope }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const { session } = useAuth();
  const userId = session?.user?.id ?? null;

  // B-MARCA-LOGIN-SIDEBAR (fatia L) — ao entrar, a cor pessoal vale: os dois shells montam este menu depois do login. SÓ SE
  // existir a chave pessoal, a cor dela é aplicada e copiada para a do aparelho (o login abre nela); sem ela, nada é gravado.
  useEffect(() => {
    syncPersonalThemeColor(userId);
  }, [userId]);

  useEffect(() => {
    if (!open) return;
    const item = panelRef.current?.querySelector<HTMLButtonElement>("[role='menuitemradio'][aria-checked='true'], [role='menuitemradio']");
    item?.focus();
    item?.scrollIntoView?.({ block: "nearest" });
  }, [open]);

  const closeAndReturnFocus = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  function onPanelKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeAndReturnFocus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitemradio']") ?? []);
    const index = items.findIndex((item) => item === document.activeElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus();
  }

  return (
    <span ref={wrapRef} style={wrapStyle}>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Aparência das telas"
        title="Aparência das telas"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={triggerStyle}
      >
        <Palette size={16} aria-hidden="true" />
      </button>
      {open ? (
        <>
          <button type="button" aria-hidden="true" tabIndex={-1} style={overlayStyle} onClick={() => setOpen(false)} />
          <div ref={panelRef} role="menu" aria-label="Aparência das telas" style={APPEARANCE_PANEL_STYLE} onKeyDown={onPanelKeyDown}>
            <ThemeColorChoices userId={userId} />
            <AppearanceChoices onChosen={closeAndReturnFocus} scope={scope} />
          </div>
        </>
      ) : null}
    </span>
  );
}

/** Conteúdo do menu: uma escolha por tela que já tem as 3 aparências, só as do escopo pedido. */
export function AppearanceChoices({ onChosen, scope = "tenant" }: { readonly onChosen: () => void; readonly scope?: AppearanceScope }) {
  return (
    <>
      <div style={titleStyle}>Aparência</div>
      <div style={noteStyle}>{scope === "platform" ? "Escolha pessoal: vale só para você, no console da plataforma e neste navegador." : "Escolha pessoal: vale só para você, nesta organização e neste navegador."}</div>
      {appearanceScreensFor(scope).map((screen) => (
        <AppearanceScreenGroup key={screen.key} screen={screen} onChosen={onChosen} />
      ))}
    </>
  );
}

function AppearanceScreenGroup({ screen, onChosen }: { readonly screen: AppearanceScreen; readonly onChosen: () => void }) {
  const { appearance, setAppearance } = useScreenAppearance(screen.key);
  const fallback = defaultAppearanceFor(screen.key);
  const groupId = `aparencia-${screen.key}`;

  return (
    <div role="group" aria-labelledby={groupId}>
      <div id={groupId} style={groupLabelStyle}>
        {screen.label}
      </div>
      {screen.options.map((option) => {
        const checked = option.value === appearance;
        return (
          <button
            key={option.value}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            className="ui-menu-item"
            style={{ ...itemStyle, fontWeight: checked ? 700 : 500 }}
            onClick={() => {
              setAppearance(option.value);
              onChosen();
            }}
          >
            <span aria-hidden="true" style={{ width: 16, display: "inline-flex", color: "#2563EB" }}>
              {checked ? <Check size={15} /> : null}
            </span>
            <span>{`${option.value} · ${option.label}`}</span>
            {option.value === fallback ? <span style={badgeStyle}>padrão</span> : null}
          </button>
        );
      })}
    </div>
  );
}

// B-MARCA-LOGIN-SIDEBAR (fatia L) — "Cores do sistema": Grafite (a de fábrica), Branca e Preta, com os rótulos sem "(aprovada)".
// É uma preferência pessoal, separada da aparência A, B ou C de cada tela, e mora em `techsol.tema.` (theme.storage.ts),
// nunca em `techsol.aparencia.`. Para não mudar o que os testes do menu contam, os controles usam `role="radiogroup"` e
// `role="radio"` (nunca `menuitemradio`) e o id do grupo não começa com `aparencia-`. Cada controle tem 44 px de alvo e entra
// na ordem do Tab; as setas andam e escolhem dentro do grupo, sem passar para os itens do menu. Escolher não fecha o menu.
// A estrutura ARIA do painel (um `radiogroup` dentro de `role="menu"`) é a pendência `P-MARCA-MENU-APARENCIA-A11Y` (E2.1.4).
const THEME_GROUP_LABEL_ID = "cores-do-sistema";
const themeGroupStyle: CSSProperties = { paddingBottom: 6, marginBottom: 6, borderBottom: "1px solid #E2E8F0" };
const themeItemStyle: CSSProperties = { ...itemStyle, minHeight: 44 };

export function ThemeColorChoices({ userId }: { readonly userId: string | null }) {
  const color = useSyncExternalStore(subscribeThemeColor, readAppliedThemeColor, () => DEFAULT_THEME_COLOR);
  const groupRef = useRef<HTMLDivElement>(null);
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  function choose(next: ThemeColor) {
    chooseThemeColor(userId, next);
    // B-CONFIGURACOES-USUARIO — a cor é da conta: sem gravar lá, a próxima entrada traria a anterior de volta.
    if (session) void saveColorScheme({ token: session.accessToken, tenantId: activeContext?.tenantId }, next).then(announceAccountChanged, () => undefined);
  }

  function onItemKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = THEME_COLORS[(index + step + THEME_COLORS.length) % THEME_COLORS.length];
    choose(next);
    groupRef.current?.querySelector<HTMLButtonElement>(`[data-cor='${next}']`)?.focus();
  }

  return (
    <div ref={groupRef} role="radiogroup" aria-labelledby={THEME_GROUP_LABEL_ID} style={themeGroupStyle}>
      <div id={THEME_GROUP_LABEL_ID} style={groupLabelStyle}>
        Cores do sistema
      </div>
      {THEME_COLORS.map((option, index) => {
        const checked = option === color;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={checked}
            data-cor={option}
            className="ui-menu-item"
            style={{ ...themeItemStyle, fontWeight: checked ? 700 : 500 }}
            onClick={() => choose(option)}
            onKeyDown={(event) => onItemKeyDown(event, index)}
          >
            <span aria-hidden="true" style={{ width: 16, display: "inline-flex", color: "#2563EB" }}>
              {checked ? <Check size={15} /> : null}
            </span>
            <span>{THEME_COLOR_LABELS[option]}</span>
          </button>
        );
      })}
      <div style={noteStyle}>Vale só para você. A mesma escolha está em Minhas configurações.</div>
    </div>
  );
}
