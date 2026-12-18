import { AlertTriangle, RefreshCw, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { KpiStatCard, StaleDataBanner } from "../../../../../components/patterns";
import type { KpiStatTag } from "../../../../../components/patterns";
import { Button } from "../../../../../components/ui";
import { formatCount } from "../../processes.adapter";
import type { ProcessesFilters } from "../../processes.types";

// Peças que a lista de Processos e as filas de saída (B-LEG-M01-01 fatia 01c) dividem: o foco que um indicador liga, o
// indicador que filtra, o chip removível e a faixa de erro/desatualizado. Sem import da lógica da lista de Processos,
// para o fecho de imports das filas de saída medir só o que elas usam (catraca B-PADRAO-00).

/** O que um indicador, bloco, barra ou pátio clicado aplica à lista (a mesma consulta que deu o número). */
export type ListFocus = {
  readonly key: string;
  readonly label: string;
  readonly filters: Partial<ProcessesFilters>;
};

export type IndicatorTone = "blue" | "amber" | "orange" | "red" | "violet" | "slate";
const TONES: Readonly<Record<IndicatorTone, { readonly fg: string; readonly bg: string }>> = {
  blue: { fg: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" },
  amber: { fg: "var(--color-status-warning)", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" },
  orange: { fg: "var(--color-status-escalated)", bg: "color-mix(in srgb, var(--color-status-escalated) 12%, var(--surface-panel))" },
  red: { fg: "var(--color-status-danger)", bg: "color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))" },
  violet: { fg: "var(--color-status-pending)", bg: "color-mix(in srgb, var(--color-status-pending) 12%, var(--surface-panel))" },
  slate: { fg: "var(--color-status-audit)", bg: "color-mix(in srgb, var(--color-status-audit) 12%, var(--surface-panel))" },
};

/** Indicador que filtra a lista: o número é a contagem do servidor; o clique liga o foco da mesma consulta. */
export function IndicatorCard({
  focusKey,
  label,
  hint,
  icon,
  tone,
  value,
  filters,
  focus,
  onFocus,
  tag,
}: {
  readonly focusKey: string;
  readonly label: string;
  readonly hint: string;
  readonly icon: LucideIcon;
  readonly tone: IndicatorTone;
  readonly value: number | null | undefined;
  readonly filters: Partial<ProcessesFilters>;
  readonly focus: ListFocus | null;
  readonly onFocus: (focus: ListFocus) => void;
  readonly tag?: KpiStatTag;
}) {
  const colors = TONES[tone];
  return (
    <KpiStatCard
      icon={icon}
      iconColor={colors.fg}
      iconBg={colors.bg}
      value={formatCount(value)}
      label={label}
      hint={value === null ? "sem resposta do servidor" : hint}
      tag={tag}
      onClick={() => onFocus({ key: focusKey, label, filters })}
      pressed={focus?.key === focusKey}
    />
  );
}

/** O foco ligado aparece acima da lista e sai com um clique (D-PADRAO-BLOCOS-CLICAVEIS). */
export function FocusChipBar({ focus, onClear, extra }: { readonly focus: ListFocus | null; readonly onClear: () => void; readonly extra?: ReactNode }) {
  if (!focus && !extra) return null;
  return (
    <div className="pat-filtro-chip-bar" style={{ gap: 8, flexWrap: "wrap" }}>
      {focus ? (
        <span className="pat-filtro-chip">
          Filtro: {focus.label}
          <button type="button" aria-label="Limpar o filtro" onClick={onClear}>
            <X size={11} aria-hidden />
          </button>
        </span>
      ) : null}
      {extra}
    </div>
  );
}

/** Estados §7 acima da lista: erro com "tentar de novo" e dados desatualizados. `noun` completa "Não foi possível carregar …". */
export function ListBanners({ error, stale, lastUpdatedAt, denied, onRetry, noun }: {
  readonly error: string | null;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly denied: boolean;
  readonly onRetry: () => void;
  readonly noun: string;
}) {
  if (denied) return null;
  if (stale) return <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={onRetry} />;
  if (!error) return null;
  return (
    <div role="alert" className="pat-banner pat-banner--warning">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>Não foi possível carregar {noun}.</span>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
        <RefreshCw size={14} aria-hidden /> Tentar novamente
      </Button>
    </div>
  );
}
