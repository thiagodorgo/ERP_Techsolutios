import { AlertTriangle, CalendarClock, Gavel, Inbox, RefreshCw, Warehouse } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { DenseColumn, DenseListSort } from "../../../../../components/dense-list";
import { DenseTable } from "../../../../../components/dense-list";
import { StaleDataBanner, StatePanel, StatePanelAction } from "../../../../../components/patterns";
import type { KpiStatTag } from "../../../../../components/patterns";
import { Button, Card, Skeleton } from "../../../../../components/ui";
import { indicatorFilters } from "../../processes.list";
import type { ProcessIndicatorKey } from "../../processes.list";
import type { ProcessesFilters, ProcessListItem } from "../../processes.types";
import { FocusChipBar, IndicatorCard } from "./processos.shared";
import type { IndicatorTone, ListFocus } from "./processos.shared";
import { formatCount } from "../../processes.adapter";

// B-LEG-M01-04 (fatia 04b) — peças da lista de Processos (props, cartão, estados, indicadores). Todo número é o
// `pagination.total` de UMA consulta ao servidor (EMENDA 04b-M, E-M.3): nada de somar consultas na tela.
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
  readonly listToolbar: ReactNode;
  readonly supplemental: ReactNode;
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
  /** Pátio filtrado: os cartões contam o mesmo recorte da lista. */
  readonly yardId?: string;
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
export function ProcessosBanners({ error, stale, lastUpdatedAt, denied, items, onRetry }: Pick<ProcessosViewProps, "error" | "stale" | "lastUpdatedAt" | "denied" | "items" | "onRetry">) {
  if (denied) return null;
  if (stale) return <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={onRetry} />;
  if (!error || items.length === 0) return null;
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
 * Cartão da lista (com `table` para quem passa a própria tabela): filtros, avisos, foco, estados e a tabela de
 * linha única que abre o detalhe embaixo, com o paginador do servidor.
 */
export function ProcessListCard(props: ProcessosViewProps & { readonly table?: ReactNode }) {
  const { listToolbar, extraChips, items, total, loading, error, denied, emptyTitle = "Nenhum processo de custódia", emptyDetail, columns, sort, onSort, expandedKey, onToggleRow, renderDetail, pager, focus, onClearFocus, onRetry, table } = props;
  return (
    <Card title="Processos" action={<span style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 }}>{total} registro(s)</span>}>
      {listToolbar}
      <FocusChipBar focus={focus} onClear={onClearFocus} extra={extraChips} />
      {denied ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não permite ver os processos de custódia desta organização." embedded />
      ) : (
        <>
          {loading && items.length === 0 ? <Skeleton lines={5} /> : null}
          {!loading && error && items.length === 0 ? (
            <StatePanel
              embedded
              tone="error"
              title="Não foi possível carregar os processos."
              detail="Verifique a conexão e tente novamente."
              actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
            />
          ) : null}
          {!loading && !error && total === 0 ? <StatePanel embedded tone="empty" title={emptyTitle} detail={emptyDetail} /> : null}
          {items.length > 0 ? (
            <>
              <div className={columns.length <= 5 ? "processos-table-scroll processos-table-scroll--compact" : "processos-table-scroll"}>{table ?? (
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
  );
}

/** Os cinco indicadores da lista: fila, recepção, restrição, bloqueio judicial e tempo no pátio. */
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
