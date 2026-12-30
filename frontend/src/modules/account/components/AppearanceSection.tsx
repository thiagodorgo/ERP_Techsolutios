// B-CONFIGURACOES-USUARIO (F4) — "Aparência": o esquema de cores (com prévia na hora), o tamanho do texto, a altura das linhas e o menu ao entrar.
import { Check } from "lucide-react";
import type { KeyboardEvent } from "react";

import { THEME_COLORS, THEME_COLOR_LABELS, type ThemeColor } from "../../appearance/theme.storage";
import { SCHEME_HINTS } from "../account.labels";
import type { ListDensity, SidebarStart, TextSize } from "../account.service";

const SIDEBAR_OPTIONS: readonly (readonly [SidebarStart, string])[] = [
  ["open", "Aberto"],
  ["collapsed", "Recolhido, só com os ícones"],
];

const TEXT_OPTIONS: readonly (readonly [TextSize, string])[] = [
  ["default", "Padrão"],
  ["large", "Maior"],
];

const DENSITY_OPTIONS: readonly (readonly [ListDensity, string])[] = [
  ["comfortable", "Confortáveis"],
  ["compact", "Compactas"],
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

type OptionCardProps<T extends string> = {
  readonly id: string;
  readonly title: string;
  readonly hint: string;
  readonly options: readonly (readonly [T, string])[];
  readonly value: T;
  readonly onChange: (value: T) => void;
};

function OptionCard<T extends string>({ id, title, hint, options, value, onChange }: OptionCardProps<T>) {
  const values = options.map(([option]) => option);
  return (
    <section className="pat-card" aria-labelledby={id}>
      <h2 className="cfg__titulo" id={id}>{title}</h2>
      <p className="cfg__sub">{hint}</p>
      <div className="cfg__acoes" role="radiogroup" aria-labelledby={id}>
        {options.map(([option, label]) => (
          <button
            key={option}
            type="button"
            role="radio"
            className="cfg-opcao"
            aria-checked={option === value}
            tabIndex={option === value ? 0 : -1}
            onClick={() => onChange(option)}
            onKeyDown={(event) => onArrow(event, values, option, onChange)}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

export type AppearanceSectionProps = {
  readonly textSize: TextSize;
  readonly onTextSizeChange: (value: TextSize) => void;
  readonly listDensity: ListDensity;
  readonly onListDensityChange: (value: ListDensity) => void;
  readonly scheme: ThemeColor;
  readonly sidebarStart: SidebarStart;
  readonly onSchemeChange: (scheme: ThemeColor) => void;
  readonly onSidebarStartChange: (value: SidebarStart) => void;
};

export function AppearanceSection({ scheme, sidebarStart, onSchemeChange, onSidebarStartChange, textSize, onTextSizeChange, listDensity, onListDensityChange }: AppearanceSectionProps) {
  return (
    <>
      <section className="pat-card" aria-labelledby="cfg-esquema">
        <h2 className="cfg__titulo" id="cfg-esquema">Esquema de cores</h2>
        <p className="cfg__sub">Clique para ver na hora. Vale para todo o sistema e para a tela de entrada. O que você imprime continua com fundo branco.</p>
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

      <OptionCard id="cfg-texto" title="Tamanho do texto" hint="Aumenta tudo dentro do sistema, sem mexer no zoom do navegador." options={TEXT_OPTIONS} value={textSize} onChange={onTextSizeChange} />
      <OptionCard id="cfg-linhas" title="Linhas das listas" hint="Compactas mostram mais linhas de uma vez." options={DENSITY_OPTIONS} value={listDensity} onChange={onListDensityChange} />
      <OptionCard id="cfg-menu" title="Menu ao entrar" hint="Como o menu lateral aparece quando você entra no sistema." options={SIDEBAR_OPTIONS} value={sidebarStart} onChange={onSidebarStartChange} />
    </>
  );
}
