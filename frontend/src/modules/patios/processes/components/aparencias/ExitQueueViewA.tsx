import { Calendar, Clock, Info, Landmark, Route, Scale, Warehouse } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn, DenseListSort } from "../../../../../components/dense-list";
import { DenseTable } from "../../../../../components/dense-list";
import { KpiStatCard, PageHeader, StatePanel, kpiRowClass } from "../../../../../components/patterns";
import { Card, Skeleton } from "../../../../../components/ui";
import { formatCount } from "../../processes.adapter";
import { EXIT_INDICATOR_LABELS, exitIndicatorFilters, NO_SERVER_DATA } from "../../exit-queue.list";
import type { ExitIndicatorKey } from "../../exit-queue.list";
import type { ExitQueue, ProcessesFilters, ProcessListItem } from "../../processes.types";
import { useProcessCounts } from "../../useProcesses";
import { FocusChipBar, IndicatorCard, ListBanners } from "./processos.shared";
import type { IndicatorTone, ListFocus } from "./processos.shared";

// B-LEG-M01-01 (fatia 01c) — Outros destinos (fila R) e Ordens judiciais (fila O), aparência A · "Lista padrão com
// indicadores" (referência aprovada `screen-refs/outros-destinos-ordens-judiciais-3opcoes.reference.html`, opção A; molde
// `ProcessosViewA.tsx`). Indicadores que filtram a lista (D-PADRAO-BLOCOS-CLICAVEIS), linha de uma altura que abre o detalhe
// embaixo. Todo número é o `pagination.total` de UMA consulta ao servidor na própria fila, ou um agregado do servidor:
// nada de somar na tela. Este arquivo também guarda as peças que as três aparências dividem.

export const EXIT_QUEUE_COPY: Readonly<Record<ExitQueue, { readonly title: string; readonly subtitle: string; readonly noun: string; readonly emptyTitle: string; readonly emptyDetail: string; readonly forbiddenDetail: string }>> = {
  other_destinations: {
    title: "Outros destinos",
    subtitle: "Veículos que saíram do pátio sem ser retirados pelo proprietário: transferência, outro órgão, reparo e ordem judicial. A saída se registra na ficha do processo.",
    noun: "as saídas para outros destinos",
    emptyTitle: "Nenhuma saída para outro destino",
    emptyDetail: "Quando um veículo sair do pátio para outro órgão, outro pátio ou reparo, ele aparece aqui. A saída é registrada na ficha do processo.",
    forbiddenDetail: "O seu perfil não tem permissão para ver os veículos que saíram para outros destinos. Peça acesso ao administrador da organização.",
  },
  judicial: {
    title: "Ordens judiciais",
    subtitle: "Veículos entregues a oficial de justiça, com a ordem, a vara e o débito que ficou em aberto na saída. A saída se registra na ficha do processo.",
    noun: "as saídas por ordem judicial",
    emptyTitle: "Nenhuma saída por ordem judicial",
    emptyDetail: "Quando um veículo for entregue a oficial de justiça, ele aparece aqui com a ordem e a vara. A saída é registrada na ficha do processo.",
    forbiddenDetail: "O seu perfil não tem permissão para ver as ordens judiciais. Elas mostram o número do processo e a vara, por isso têm acesso próprio. Peça ao administrador da organização.",
  },
};

export type ExitQueueViewProps = {
  readonly queue: ExitQueue;
  readonly headerActions: ReactNode;
  readonly filters: ReactNode;
  readonly items: readonly ProcessListItem[];
  readonly total: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly denied: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly onRetry: () => void;
  readonly hasAnyFilter: boolean;
  readonly columns: readonly DenseColumn<ProcessListItem>[];
  readonly sort: DenseListSort | null;
  readonly onSort: (key: string) => void;
  readonly expandedKey: string | null;
  readonly onToggleRow: (row: ProcessListItem) => void;
  readonly renderDetail: (row: ProcessListItem) => ReactNode;
  readonly pager: ReactNode;
  readonly focus: ListFocus | null;
  readonly onFocus: (focus: ListFocus) => void;
  readonly onClearFocus: () => void;
  /** Pátio escolhido no filtro: os agregados (B e C) usam o mesmo recorte da lista. */
  readonly yardId: string;
  /** Atalho para a outra fila — só existe quando o perfil a vê (mesmo predicado do menu e da rota). */
  readonly otherQueueLink: ReactNode;
  readonly today: Date;
};

export type ExitIndicatorSpec = {
  readonly key: ExitIndicatorKey | "termPending" | "newPassage";
  readonly hint: string;
  readonly icon: LucideIcon;
  readonly tone: IndicatorTone;
};

/** Os indicadores da opção A (e da B). "Termo a imprimir" não tem filtro no servidor: aparece sem número e sem clique. */
export const EXIT_INDICATORS: Readonly<Record<ExitQueue, readonly ExitIndicatorSpec[]>> = {
  other_destinations: [
    { key: "all", hint: "saídas registradas na fila", icon: Route, tone: "blue" },
    { key: "month", hint: "saídas neste mês até hoje", icon: Calendar, tone: "blue" },
    { key: "authority", hint: "DETRAN, PRF, delegacias…", icon: Landmark, tone: "blue" },
    { key: "yard", hint: "da organização, com nova passagem", icon: Warehouse, tone: "slate" },
    { key: "judicial", hint: "também em Ordens judiciais", icon: Scale, tone: "violet" },
  ],
  judicial: [
    { key: "all", hint: "entregues a oficial de justiça", icon: Scale, tone: "violet" },
    { key: "month", hint: "saídas judiciais neste mês", icon: Calendar, tone: "blue" },
    { key: "termPending", hint: "termo de liberação ainda não impresso", icon: Clock, tone: "amber" },
    { key: "over90", hint: "da entrada até a ordem", icon: Clock, tone: "red" },
  ],
};

export const TERM_PENDING_LABEL = "Termo de liberação a imprimir";
export const NEW_PASSAGE_LABEL = "Nova passagem a confirmar";

/** As consultas de contagem de uma lista de indicadores: uma por chave que tem filtro no servidor. */
export function exitIndicatorSpecs(queue: ExitQueue, keys: readonly string[], today: Date): Record<string, Partial<ProcessesFilters>> {
  const specs: Record<string, Partial<ProcessesFilters>> = {};
  for (const key of keys) {
    const filters = exitIndicatorFilters(queue, key as ExitIndicatorKey, today);
    if (filters) specs[key] = filters;
  }
  return specs;
}

/** Indicador sem filtro no servidor: o rótulo da referência, "—" e o aviso; não é botão. */
export function NoServerIndicator({ label, icon, tone }: { readonly label: string; readonly icon: LucideIcon; readonly tone: IndicatorTone }) {
  const colors = TONE_COLORS[tone];
  return <KpiStatCard icon={icon} iconColor={colors.fg} iconBg={colors.bg} value="—" label={label} hint={NO_SERVER_DATA} />;
}

const TONE_COLORS: Readonly<Record<IndicatorTone, { readonly fg: string; readonly bg: string }>> = {
  blue: { fg: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" },
  amber: { fg: "var(--color-status-warning)", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" },
  orange: { fg: "var(--color-status-escalated)", bg: "color-mix(in srgb, var(--color-status-escalated) 12%, var(--surface-panel))" },
  red: { fg: "var(--color-status-danger)", bg: "color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))" },
  violet: { fg: "var(--color-status-pending)", bg: "color-mix(in srgb, var(--color-status-pending) 12%, var(--surface-panel))" },
  slate: { fg: "var(--color-status-audit)", bg: "color-mix(in srgb, var(--color-status-audit) 12%, var(--surface-panel))" },
};

/**
 * Uma linha de indicadores (A e B; a C passa os próprios blocos). "Todas" tira o foco; os demais ligam o foco da mesma
 * consulta que deu o número. Com erro da lista, os números ficam "—" e nada é clicável (referência, estado de erro).
 */
export function ExitIndicatorRow({ queue, indicators, counts, focus, onFocus, onClearFocus, today, disabled }: {
  readonly queue: ExitQueue;
  readonly indicators: readonly ExitIndicatorSpec[];
  readonly counts: Partial<Record<string, number | null>>;
  readonly focus: ListFocus | null;
  readonly onFocus: (focus: ListFocus) => void;
  readonly onClearFocus: () => void;
  readonly today: Date;
  readonly disabled: boolean;
}) {
  return (
    <div className={kpiRowClass(indicators.length as 4 | 5)} aria-live="polite">
      {indicators.map((indicator) => {
        if (indicator.key === "termPending" || indicator.key === "newPassage") {
          return <NoServerIndicator key={indicator.key} label={indicator.key === "termPending" ? TERM_PENDING_LABEL : NEW_PASSAGE_LABEL} icon={indicator.icon} tone={indicator.tone} />;
        }
        const label = EXIT_INDICATOR_LABELS[queue][indicator.key] ?? indicator.key;
        if (disabled) return <NoServerIndicator key={indicator.key} label={label} icon={indicator.icon} tone={indicator.tone} />;
        const filters = exitIndicatorFilters(queue, indicator.key, today) ?? {};
        if (indicator.key === "all") {
          const colors = TONE_COLORS[indicator.tone];
          return (
            <KpiStatCard
              key={indicator.key}
              icon={indicator.icon}
              iconColor={colors.fg}
              iconBg={colors.bg}
              value={formatCount(counts.all)}
              label={label}
              hint={counts.all === null ? "sem resposta do servidor" : indicator.hint}
              onClick={onClearFocus}
              pressed={focus === null}
            />
          );
        }
        return (
          <IndicatorCard
            key={indicator.key}
            focusKey={indicator.key}
            label={label}
            hint={indicator.hint}
            icon={indicator.icon}
            tone={indicator.tone}
            value={counts[indicator.key]}
            filters={filters}
            focus={focus}
            onFocus={onFocus}
          />
        );
      })}
    </div>
  );
}

/** Aviso de fila (embaixo da lista): as saídas judiciais aparecem nas duas filas. */
export function ExitQueueNotice({ queue, otherQueueLink }: { readonly queue: ExitQueue; readonly otherQueueLink: ReactNode }) {
  return (
    <p className="pat-ab-detail-note" style={{ display: "flex", alignItems: "center", gap: 6, margin: "10px 0 0" }}>
      <Info size={13} aria-hidden="true" />
      {queue === "other_destinations" ? (
        <span>As saídas por ordem judicial também aparecem aqui. O número do processo e a vara ficam em {otherQueueLink ?? "Ordens judiciais"}.</span>
      ) : (
        <span>Estas saídas também estão em {otherQueueLink ?? "Outros destinos"}, junto com as demais saídas sem retirada pelo proprietário.</span>
      )}
    </p>
  );
}

/** Link para a outra fila (montado pelo contêiner só quando o perfil pode abrir a outra fila). */
export function OtherQueueLink({ to, label }: { readonly to: string; readonly label: string }) {
  return (
    <Link to={to} className="pat-link">
      {label}
    </Link>
  );
}

/**
 * Cartão da lista (A e B; a C passa a própria tabela agrupada em `table`): filtros, foco, estados §7 e a tabela de linha
 * única que abre o detalhe embaixo, com o paginador do servidor.
 */
export function ExitListCard(props: ExitQueueViewProps & { readonly table?: ReactNode }) {
  const { queue, filters, items, total, loading, error, hasAnyFilter, columns, sort, onSort, expandedKey, onToggleRow, renderDetail, pager, focus, onClearFocus, table } = props;
  const copy = EXIT_QUEUE_COPY[queue];
  return (
    <>
      {filters}
      <FocusChipBar focus={focus} onClear={onClearFocus} />
      <Card title={copy.title} action={<span style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 }}>{error ? "—" : `${total} registro(s)`}</span>}>
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}
        {!loading && !error && total === 0 ? (
          <StatePanel
            tone="empty"
            title={hasAnyFilter ? "Nenhuma saída com este filtro" : copy.emptyTitle}
            detail={hasAnyFilter ? "Limpe o filtro para ver a fila inteira." : copy.emptyDetail}
            embedded
          />
        ) : null}
        {!loading && error && items.length === 0 ? (
          <StatePanel
            tone="error"
            title={`Não foi possível carregar ${copy.noun}`}
            detail="Verifique a conexão e tente novamente. Se o problema continuar, avise o suporte da organização."
            embedded
          />
        ) : null}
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
            <p style={{ margin: "8px 0 0", fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>Clique na linha para ver o detalhe.</p>
            {pager}
          </>
        ) : null}
      </Card>
    </>
  );
}

/** Acesso não permitido: a página inteira vira o aviso (a referência não mostra indicadores nem lista). */
export function ExitForbidden({ queue }: { readonly queue: ExitQueue }) {
  return <StatePanel tone="forbidden" title="Acesso não permitido" detail={EXIT_QUEUE_COPY[queue].forbiddenDetail} />;
}

export function ExitQueueHeader({ queue, actions }: { readonly queue: ExitQueue; readonly actions: ReactNode }) {
  const copy = EXIT_QUEUE_COPY[queue];
  return <PageHeader kicker="PÁTIOS" title={copy.title} subtitle={copy.subtitle} actions={actions} />;
}

export function ExitQueueViewA(props: ExitQueueViewProps) {
  const { queue, headerActions, focus, onFocus, onClearFocus, today, denied, error, otherQueueLink } = props;
  const indicators = EXIT_INDICATORS[queue];
  const specs = useMemo(() => exitIndicatorSpecs(queue, indicators.map((item) => item.key), today), [queue, indicators, today]);
  const { counts } = useProcessCounts(specs, !denied);

  return (
    <div data-aparencia="A">
      <ExitQueueHeader queue={queue} actions={denied ? null : headerActions} />
      {denied ? (
        <ExitForbidden queue={queue} />
      ) : (
        <>
          <ListBanners error={null} stale={props.stale} lastUpdatedAt={props.lastUpdatedAt} denied={false} onRetry={props.onRetry} noun={EXIT_QUEUE_COPY[queue].noun} />
          <ExitIndicatorRow queue={queue} indicators={indicators} counts={counts} focus={focus} onFocus={onFocus} onClearFocus={onClearFocus} today={today} disabled={Boolean(error)} />
          <ExitRetry queue={queue} error={error} onRetry={props.onRetry} />
          <ExitListCard {...props} />
          <ExitQueueNotice queue={queue} otherQueueLink={otherQueueLink} />
        </>
      )}
    </div>
  );
}

/** Erro da lista: o "tentar de novo" fica acima da lista (os números já estão neutros). */
export function ExitRetry({ queue, error, onRetry }: { readonly queue: ExitQueue; readonly error: string | null; readonly onRetry: () => void }) {
  if (!error) return null;
  return <ListBanners error={error} stale={false} lastUpdatedAt={null} denied={false} onRetry={onRetry} noun={EXIT_QUEUE_COPY[queue].noun} />;
}
