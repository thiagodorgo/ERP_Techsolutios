import { AlertTriangle, CalendarClock, Gavel, Inbox, RefreshCw, Warehouse, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo } from "react";

import type { DenseColumn, DenseListSort } from "../../../../../components/dense-list";
import { DenseTable } from "../../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel } from "../../../../../components/patterns";
import type { KpiStatTag } from "../../../../../components/patterns";
import { Button, Card, EmptyState, Skeleton } from "../../../../../components/ui";
import { indicatorFilters, PROCESS_INDICATOR_LABELS } from "../../processes.list";
import type { ProcessIndicatorKey } from "../../processes.list";
import type { ProcessesFilters, ProcessListItem } from "../../processes.types";
import { useProcessCounts } from "../../useProcesses";
import { formatCount } from "../../processes.adapter";

// B-LEG-M01-04 (fatia 04b) — Processos, aparência A · "Lista padrão com indicadores" (referência aprovada
// `screen-refs/processos-3opcoes.reference.html`, opção A; molde `yards/components/aparencias/PatiosViewA.tsx`).
// Indicadores que filtram a lista (D-PADRAO-BLOCOS-CLICAVEIS), linha de uma altura que abre o detalhe embaixo. Todo
// número é o `pagination.total` de UMA consulta ao servidor (EMENDA 04b-M, E-M.3): nada de somar consultas na tela.
// Este arquivo também guarda as peças que as três aparências dividem (props, cartão da lista, estados, indicador).

export const PROCESSOS_TITLE = "Processos";
export const PROCESSOS_SUBTITLE = "Veículos sob custódia nos pátios da organização, com a situação e as restrições de cada um.";

/** O que um indicador, bloco, barra ou pátio clicado aplica à lista (a mesma consulta que deu o número). */
export type ListFocus = {
  readonly key: string;
  readonly label: string;
  readonly filters: Partial<ProcessesFilters>;
};

export type ProcessosViewProps = {
  readonly headerActions: ReactNode;
  readonly filters: ReactNode;
  readonly notices: ReactNode;
  readonly extraChips: ReactNode;
  readonly items: readonly ProcessListItem[];
  readonly total: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly denied: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly onRetry: () => void;
  readonly emptyDetail: string;
  readonly columns: readonly DenseColumn<ProcessListItem>[];
  readonly sort: DenseListSort | null;
  readonly onSort: (key: string) => void;
  readonly expandedKey: string | null;
  readonly onToggleRow: (row: ProcessListItem) => void;
  readonly renderDetail: (row: ProcessListItem, extra?: ReactNode) => ReactNode;
  readonly pager: ReactNode;
  readonly focus: ListFocus | null;
  readonly onFocus: (focus: ListFocus) => void;
  readonly onClearFocus: () => void;
  /** "Hoje" fixo da montagem: as janelas de período das contagens não mudam a cada render. */
  readonly today: Date;
  /** Indicador "Financiados" do B-LEG-M12-07b, montado pelo contêiner com a contagem do servidor. */
  readonly extraIndicator?: ReactNode;
};

export { formatCount };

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

/** Estados §7 que ficam acima da lista: erro com "tentar de novo" e dados desatualizados. */
export function ProcessosBanners({ error, stale, lastUpdatedAt, denied, onRetry }: Pick<ProcessosViewProps, "error" | "stale" | "lastUpdatedAt" | "denied" | "onRetry">) {
  if (denied) return null;
  if (stale) return <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={onRetry} />;
  if (!error) return null;
  return (
    <div role="alert" className="pat-banner pat-banner--warning">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>Não foi possível carregar os processos.</span>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
        <RefreshCw size={14} aria-hidden /> Tentar novamente
      </Button>
    </div>
  );
}

/**
 * Cartão da lista (A e B; a C passa a própria tabela agrupada em `table`): filtros, avisos, foco, estados e a tabela de
 * linha única que abre o detalhe embaixo, com o paginador do servidor.
 */
export function ProcessListCard(props: ProcessosViewProps & { readonly table?: ReactNode }) {
  const { filters, notices, extraChips, items, total, loading, error, denied, emptyDetail, columns, sort, onSort, expandedKey, onToggleRow, renderDetail, pager, focus, onClearFocus, table } = props;
  return (
    <>
      {filters}
      {notices}
      <FocusChipBar focus={focus} onClear={onClearFocus} extra={extraChips} />
      <Card title="Processos" action={<span style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 }}>{total} registro(s)</span>}>
        {denied ? (
          <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não permite ver os processos de custódia desta organização." embedded />
        ) : (
          <>
            {loading && items.length === 0 ? <Skeleton lines={5} /> : null}
            {!loading && !error && total === 0 ? <EmptyState title="Nenhum processo de custódia" detail={emptyDetail} /> : null}
            {items.length > 0 ? (
              <>
                {table ?? (
                  <DenseTable
                    rows={items}
                    keyForRow={(process) => process.id}
                    columns={columns}
                    sort={sort}
                    onSort={onSort}
                    onRowClick={onToggleRow}
                    expandedKey={expandedKey}
                    renderDetail={(process) => renderDetail(process)}
                  />
                )}
                <p style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", color: "var(--text-secondary)", display: "flex", alignItems: "center", gap: 6 }}>
                  <AlertTriangle size={12} aria-hidden="true" /> restrição ativa registrada no sistema · clique na linha para ver o detalhe
                </p>
                {pager}
              </>
            ) : null}
          </>
        )}
      </Card>
    </>
  );
}

/** Os cinco indicadores da opção A (e da B): fila, recepção, restrição, bloqueio judicial e tempo no pátio. */
export type ListIndicatorKey = Exclude<ProcessIndicatorKey, "auction">;

export const LIST_INDICATORS: readonly { readonly key: ListIndicatorKey; readonly hint: string; readonly icon: LucideIcon; readonly tone: IndicatorTone; readonly tag?: KpiStatTag }[] = [
  { key: "inYard", hint: "nas filas do pátio", icon: Warehouse, tone: "blue" },
  { key: "reception", hint: "entrada a confirmar", icon: Inbox, tone: "amber", tag: { label: "confirmar", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", fg: "var(--color-status-warning)" } },
  { key: "restricted", hint: "Renajud, financiamento, furto…", icon: AlertTriangle, tone: "orange" },
  { key: "judicial", hint: "só sai com ordem judicial", icon: Gavel, tone: "red", tag: { label: "não liberar", bg: "color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))", fg: "var(--color-status-danger)" } },
  { key: "over30", hint: "contados da entrada", icon: CalendarClock, tone: "slate" },
];

/**
 * As consultas de contagem da A (passo 3 do checklist da 04b): uma por indicador. "Com restrição ativa" é UMA consulta
 * com `restriction_type=ANY` (fatia 04b-0) — nunca a soma das consultas por tipo, porque um processo com dois tipos
 * contaria duas vezes (T-32).
 */
export function listIndicatorCounts(today: Date): Record<ProcessIndicatorKey, Partial<ProcessesFilters>> {
  return {
    inYard: indicatorFilters("inYard", today),
    reception: indicatorFilters("reception", today),
    restricted: indicatorFilters("restricted", today),
    judicial: indicatorFilters("judicial", today),
    over30: indicatorFilters("over30", today),
    auction: indicatorFilters("auction", today),
  };
}

export function ProcessosViewA(props: ProcessosViewProps) {
  const { headerActions, focus, onFocus, today } = props;
  const specs = useMemo(() => {
    const all = listIndicatorCounts(today);
    return { inYard: all.inYard, reception: all.reception, restricted: all.restricted, judicial: all.judicial, over30: all.over30 };
  }, [today]);
  const { counts } = useProcessCounts(specs);

  return (
    <div data-aparencia="A">
      <PageHeader kicker="PÁTIOS" title={PROCESSOS_TITLE} subtitle={PROCESSOS_SUBTITLE} actions={headerActions} />
      <ProcessosBanners {...props} />
      <div className={`pat-kpi-row ${props.extraIndicator ? "pat-kpi-row--6" : "pat-kpi-row--5"}`} aria-live="polite">
        {LIST_INDICATORS.map((indicator) => (
          <IndicatorCard
            key={indicator.key}
            focusKey={indicator.key}
            label={PROCESS_INDICATOR_LABELS[indicator.key]}
            hint={indicator.hint}
            icon={indicator.icon}
            tone={indicator.tone}
            tag={indicator.tag}
            value={counts[indicator.key]}
            filters={specs[indicator.key]}
            focus={focus}
            onFocus={onFocus}
          />
        ))}
        {props.extraIndicator}
      </div>
      <ProcessListCard {...props} />
    </div>
  );
}
