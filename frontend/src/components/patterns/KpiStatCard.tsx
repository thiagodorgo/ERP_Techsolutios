import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

// PR-A TELAS PADRONIZADAS — KPI card "de decisão" do padrão transversal
// (fonte: "ERP Web - Telas Padronizadas.dc.html", bloco dashKpis/osKpis/userKpis).
// Layout exato do design: tile de ícone 30px + tag pill à direita; valor 27px/800 tabular;
// label 12.5px/600 #334155; hint 11px #94A3B8. `border` pinta a borda do card (ex.: #FCA5A5
// no crítico). Com `onClick` vira <button> acessível com hover #93C5FD (classes .pat-kpi*).
// Cores dinâmicas (ícone/tag) chegam por prop — nunca números fabricados aqui (D-007).

export type KpiStatTag = {
  label: string;
  bg: string;
  fg: string;
};

export type KpiStatCardProps = {
  /** Sem ícone, o cartão é só número, rótulo e dica (aba Vistorias de Checklists). */
  icon?: LucideIcon;
  iconColor?: string;
  iconBg?: string;
  /** B-ASS-10b (J-567, CV-7) — o valor pode trazer uma parte menor (`<small>`), como a margem com o % ao lado. */
  value: ReactNode;
  label: string;
  hint?: string;
  tag?: KpiStatTag;
  /** Cor da borda do card quando semântica (ex.: "#FCA5A5" para crítico). */
  border?: string;
  onClick?: () => void;
  ariaLabel?: string;
  /** B-SAN3-12b — indicador que FILTRA (D-PADRAO-BLOCOS-CLICAVEIS): com `onClick`, publica `aria-pressed`. */
  pressed?: boolean;
  /** B-ASS-10b — rodapé opcional no fim do card (ex.: a `Sparkline` de tendência da aparência B do Cloud Billing). Sem ele, nada muda. */
  footer?: ReactNode;
};

export function KpiStatCard({ icon: Icon, iconColor, iconBg, value, label, hint, tag, border, onClick, ariaLabel, pressed, footer }: KpiStatCardProps) {
  const borderStyle = border ? { borderColor: border } : undefined;
  const body = (
    <>
      {Icon || tag ? (
        <div className="pat-kpi__head">
          {Icon ? (
            <span className="pat-kpi__tile" style={{ background: iconBg, color: iconColor }} aria-hidden="true">
              <Icon size={16} />
            </span>
          ) : null}
          {tag ? (
            <span className="pat-kpi__tag" style={{ background: tag.bg, color: tag.fg }}>
              {tag.label}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="pat-kpi__value">{value}</div>
      <div className="pat-kpi__label">{label}</div>
      {hint ? <div className="pat-kpi__hint">{hint}</div> : null}
      {footer ? <div className="pat-kpi__footer">{footer}</div> : null}
    </>
  );

  if (onClick) {
    return (
      <button type="button" className="pat-kpi pat-kpi--clickable" style={borderStyle} onClick={onClick} aria-label={ariaLabel ?? label} aria-pressed={pressed}>
        {body}
      </button>
    );
  }
  return (
    <div className="pat-kpi" style={borderStyle}>
      {body}
    </div>
  );
}
