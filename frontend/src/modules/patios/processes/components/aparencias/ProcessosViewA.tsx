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
import { FocusChipBar, IndicatorCard } from "./processos.shared";
import type { IndicatorTone, ListFocus } from "./processos.shared";
import { formatCount } from "../../processes.adapter";

// B-LEG-M01-04 (fatia 04b) — Processos, aparência A · "Lista padrão com indicadores" (referência aprovada
// `screen-refs/processos-3opcoes.reference.html`, opção A; molde `yards/components/aparencias/PatiosViewA.tsx`).
// Indicadores que filtram a lista (D-PADRAO-BLOCOS-CLICAVEIS), linha de uma altura que abre o detalhe embaixo. Todo
// número é o `pagination.total` de UMA consulta ao servidor (EMENDA 04b-M, E-M.3): nada de somar consultas na tela.
// Este arquivo também guarda as peças que as três aparências dividem (props, cartão da lista, estados, indicador).

export const PROCESSOS_TITLE = "Processos";
export const PROCESSOS_SUBTITLE = "Veículos sob custódia nos pátios da organização, com a situação e as restrições de cada um.";

// Peças divididas com as filas de saída (B-LEG-M01-01 01c): vivem em `processos.shared.tsx`, re-exportadas daqui.
export { FocusChipBar, IndicatorCard };
export type { IndicatorTone, ListFocus };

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
  /** Sobe a cada releitura da lista: as contagens dos cartões são lidas de novo junto. */
  readonly countsRevision?: number;
  readonly emptyTitle?: string;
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
  /** Indicador "Chegou, aguardando recebimento" (FP-5b), o primeiro da faixa nas três aparências. */
  readonly leadIndicator?: ReactNode;
  /** Indicador "Financiados" do B-LEG-M12-07b, montado pelo contêiner com a contagem do servidor. */
  readonly extraIndicator?: ReactNode;
};

export { formatCount };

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
  const { filters, notices, extraChips, items, total, loading, error, denied, emptyTitle = "Nenhum processo de custódia", emptyDetail, columns, sort, onSort, expandedKey, onToggleRow, renderDetail, pager, focus, onClearFocus, table } = props;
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
            {!loading && !error && total === 0 ? <EmptyState title={emptyTitle} detail={emptyDetail} /> : null}
            {items.length > 0 ? (
              <>
                <div className="processos-table-scroll">{table ?? (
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
                )}</div>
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

/** Classe da faixa de indicadores: os `base` da vista mais os que o contêiner monta. */
export function indicatorRowClass(base: number, props: Pick<ProcessosViewProps, "leadIndicator" | "extraIndicator">): string {
  return `pat-kpi-row pat-kpi-row--${base + (props.leadIndicator ? 1 : 0) + (props.extraIndicator ? 1 : 0)}`;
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
  const { counts } = useProcessCounts(specs, true, props.countsRevision);

  return (
    <div data-aparencia="A">
      <PageHeader kicker="PÁTIOS" title={PROCESSOS_TITLE} subtitle={PROCESSOS_SUBTITLE} actions={headerActions} />
      <ProcessosBanners {...props} />
      <div className={indicatorRowClass(5, props)} aria-live="polite">
        {props.leadIndicator}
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
