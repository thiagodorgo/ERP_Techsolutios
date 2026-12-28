// B-CONFIGURACOES-USUARIO (F4) — "Aparência": o esquema de cores (com prévia na hora) e o menu ao entrar.
import { Check } from "lucide-react";
import type { KeyboardEvent } from "react";

import { THEME_COLORS, THEME_COLOR_LABELS, type ThemeColor } from "../../appearance/theme.storage";
import { SCHEME_HINTS } from "../account.labels";
import type { SidebarStart, TextSize } from "../account.service";

const SIDEBAR_OPTIONS: readonly (readonly [SidebarStart, string])[] = [
  ["open", "Aberto"],
  ["collapsed", "Recolhido, só com os ícones"],
];

// Grupo de opção: um só na ordem do Tab; as setas andam e escolhem.
function onArrow<T>(event: KeyboardEvent<HTMLButtonElement>, options: readonly T[], current: T, choose: (next: T) => void) {
  const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const index = (options.indexOf(current) + step + options.length) % options.length;
  choose(options[index]);
  (event.currentTarget.parentElement?.children[index] as HTMLElement | undefined)?.focus();
}

export type AppearanceSectionProps = {
  readonly textSize: TextSize;
  readonly onTextSizeChange: (value: TextSize) => void;
  readonly scheme: ThemeColor;
  readonly sidebarStart: SidebarStart;
  readonly onSchemeChange: (scheme: ThemeColor) => void;
  readonly onSidebarStartChange: (value: SidebarStart) => void;
};

export function AppearanceSection({ scheme, sidebarStart, onSchemeChange, onSidebarStartChange, textSize, onTextSizeChange }: AppearanceSectionProps) {
  return (
    <>
      <section className="pat-card" aria-labelledby="cfg-esquema">
        <h2 className="cfg__titulo" id="cfg-esquema">Esquema de cores</h2>
        <p className="cfg__sub">Clique para ver na hora. Vale para o menu, a moldura das telas e a tela de entrada.</p>
        <div className="cfg-esquemas" role="radiogroup" aria-labelledby="cfg-esquema">
          {THEME_COLORS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              className="cfg-esquema"
              data-cor={option}
              aria-checked={option === scheme}
              tabIndex={option === scheme ? 0 : -1}
              onClick={() => onSchemeChange(option)}
              onKeyDown={(event) => onArrow(event, THEME_COLORS, option, onSchemeChange)}
            >
              <span className="cfg-mini" data-previa={option} aria-hidden="true">
                <span className="cfg-mini__menu">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span className="cfg-mini__tela">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
              <span className="cfg-esquema__nome">
                <b>{THEME_COLOR_LABELS[option]}</b>
                {option === scheme ? (
                  <span className="cfg-esquema__marca">
                    <Check size={13} aria-hidden="true" />
                  </span>
                ) : null}
              </span>
              <small>{SCHEME_HINTS[option]}</small>
            </button>
          ))}
        </div>
      </section>

      <section className="pat-card" aria-labelledby="cfg-texto">
        <h2 className="cfg__titulo" id="cfg-texto">Tamanho do texto</h2>
        <div className="cfg__acoes" role="radiogroup" aria-labelledby="cfg-texto">
          {(["default", "large"] as const).map((value) => (
            <button key={value} type="button" role="radio" className="cfg-opcao"
              aria-checked={value === textSize} tabIndex={value === textSize ? 0 : -1}
              onClick={() => onTextSizeChange(value)}
              onKeyDown={(event) => onArrow(event, ["default", "large"], value, onTextSizeChange)}>
              {value === "default" ? "Padrão" : "Maior"}
            </button>
          ))}
        </div>
      </section>
      <section className="pat-card" aria-labelledby="cfg-menu">
        <h2 className="cfg__titulo" id="cfg-menu">Menu ao entrar</h2>
        <p className="cfg__sub">Como o menu lateral aparece quando você entra no sistema.</p>
        <div className="cfg__acoes" role="radiogroup" aria-labelledby="cfg-menu">
          {SIDEBAR_OPTIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              className="cfg-opcao"
              aria-checked={value === sidebarStart}
              tabIndex={value === sidebarStart ? 0 : -1}
              onClick={() => onSidebarStartChange(value)}
              onKeyDown={(event) => onArrow(event, ["open", "collapsed"], value, onSidebarStartChange)}
            >
              {label}
            </button>
          ))}
        </div>
      </section>
    </>
  );
}
