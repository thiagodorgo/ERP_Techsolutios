import { AlertTriangle, ListChecks, Unlock, Wrench } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn, DenseListStatusFilter } from "../../../../components/dense-list";
import { DenseListPagination, useDenseList } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Card, Checkbox, Skeleton, Tabs } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useWholeCompanyAccess } from "../../../../hooks/useWholeCompanyAccess";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ConferenciaPeriodoAba, useCanCheckLegacyBilling } from "../../legacy-billing/ConferenciaPeriodoAba";
import { PagamentosRetidosAba } from "../../payments/PagamentosRetidosAba";
import { useHeldPaymentsAccess } from "../../payments/useHeldPayments";
import type { ImpoundStatus, ProcessListItem } from "../../processes/processes.types";
import { listYardsFromApi } from "../../yards/yards.service";
import type { YardItem } from "../../yards/yards.types";
import { filterReleasableProcesses } from "../release.adapter";
import { ReleaseQueueOutputActions } from "../ReleaseQueueOutputActions";
import type { ReleaseQueueOutputFilters } from "../release-queue-output.service";
import { buildReleaseQueueColumns, ReleaseQueueRows } from "../release-queue.columns";
import type { QueueStatusTotals } from "../release-queue-totals";
import { useReleaseQueue, useReleaseQueueSlice, type ReleaseQueueSlice } from "../useReleaseQueue";

// Ω5P PR-11 — fila de Liberações (/patios/liberacoes). A fila vem do servidor por situação (`useReleaseQueue`:
// RELEASE_IN_PROGRESS + RELEASED_FOR_REPAIR, e ACTIVE_CUSTODY quando "incluir elegíveis"), com o total dele. SEM
// endpoint novo (GET /impound-processes?status=). Governado por impound:read (esconde-fino no registry);
// o detalhe de cada linha leva ao dossiê, onde vive o painel de liberação. White-label; D-007: mock → vazio honesto.
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

// Filtro ligado por um cartão ou por uma barra de gráfico: um de cada vez, com o mesmo chip.
type QueueFilter = { readonly kind: "in_progress" | "repair" | "restriction" } | { readonly kind: "yard" | "authority"; readonly key: string };

const CHART_LIMIT = 10;
const NO_YARD = "sem-patio";
const NO_AUTHORITY = "sem-autoridade";
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 320px", minWidth: 0 };

const yardKey = (process: ProcessListItem) => process.yardId || NO_YARD;
const authorityKey = (process: ProcessListItem) => process.originAuthority || NO_AUTHORITY;

/** Cartões que são uma situação do processo: o número é o total que o servidor deu para ela. */
const CARD_STATUS: Partial<Record<string, ImpoundStatus>> = { in_progress: "RELEASE_IN_PROGRESS", repair: "RELEASED_FOR_REPAIR" };

function matches(process: ProcessListItem, filter: QueueFilter | null): boolean {
  if (!filter) return true;
  if (filter.kind === "in_progress") return process.status === "RELEASE_IN_PROGRESS";
  if (filter.kind === "repair") return process.status === "RELEASED_FOR_REPAIR";
  if (filter.kind === "restriction") return (process.restrictionAlerts ?? []).length > 0;
  if (filter.kind === "yard") return yardKey(process) === filter.key;
  return filter.kind === "authority" && authorityKey(process) === filter.key;
}

/** O filtro como o servidor o entende. "Sem pátio" e "Sem autoridade" não têm como ser pedidos: ficam nas linhas lidas. */
function serverSlice(filter: QueueFilter | null): ReleaseQueueSlice | null {
  if (filter?.kind === "restriction") return { restrictionType: "ANY" };
  if (filter?.kind === "yard" && filter.key !== NO_YARD) return { yardId: filter.key };
  if (filter?.kind === "authority" && filter.key !== NO_AUTHORITY) return { authority: filter.key };
  return null;
}

/** Quantos processos há em cada grupo, do maior para o menor: linhas lidas mais os totais que o servidor contou. */
function countBy(rows: readonly ProcessListItem[], keyOf: (process: ProcessListItem) => string, counted: readonly { readonly key: string; readonly count: number }[] = []) {
  const counts = new Map<string, number>();
  for (const group of counted) counts.set(group.key, (counts.get(group.key) ?? 0) + group.count);
  for (const row of rows) counts.set(keyOf(row), (counts.get(keyOf(row)) ?? 0) + 1);
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

export function filterReleaseQueueRows(rows: readonly ProcessListItem[], rawSearch: string): ProcessListItem[] {
  const search = rawSearch.trim().toLowerCase();
  if (!search) return [...rows];
  return rows.filter((process) => [
    process.vehiclePlate ?? "",
    process.vehicleBrand ?? "",
    process.vehicleModel ?? "",
    process.vehicleColor ?? "",
    process.ownerDisplayName ?? "",
    process.removalDocumentNumber ?? "",
    process.originAuthority,
  ].join(" ").toLowerCase().includes(search));
}

export function LiberacoesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // B-LEG-M03-CONFERENCIA-PERIODO (F3) — `?aba=conferencia`; sem as duas chaves, a página segue só com as liberações.
  const canCheckLegacy = useCanCheckLegacyBilling();
  const [searchParams, setSearchParams] = useSearchParams();
  const showLegacy = canCheckLegacy && searchParams.get("aba") === "conferencia";
  // B-LEG-M03-06b — `?aba=pagamentos`: o que foi pago pela internet e ficou retido, só com as chaves da rota.
  const { canRead: canSeeHeld } = useHeldPaymentsAccess();
  const showHeld = canSeeHeld && searchParams.get("aba") === "pagamentos";
  const otherTab = showLegacy || showHeld;
  const { can, permissions } = usePermissions();
  const [includeEligible, setIncludeEligible] = useState(false);
  const { items, totals, serverTotals, context: queueContext, loading, error, denied, stale, lastUpdatedAt, refresh } = useReleaseQueue(includeEligible);
  // 401/403 numa recarga tira a fila, os números e o detalhe da tela, como quem nunca teve a permissão.
  const canRead = can("impound:read") && !denied;
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [queueFilter, setQueueFilter] = useState<QueueFilter | null>(null);
  const [yards, setYards] = useState<YardItem[]>([]);

  const context = useMemo(() => ({
    token: session?.accessToken,
    tenantId: activeContext?.tenantId,
    branchId: activeContext?.branchId,
    role: activeContext?.role,
    permissions: activeContext?.permissions,
  }), [activeContext, session?.accessToken]);

  useEffect(() => {
    if (!activeContext) return;
    let active = true;
    void listYardsFromApi(context, { limit: 100 })
      .then((data) => { if (active) setYards(data.items); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [activeContext, context]);

  const yardNameById = useMemo(() => new Map(yards.map((yard) => [yard.id, yard.name])), [yards]);

  const releasable = useMemo(() => filterReleasableProcesses(items, includeEligible), [items, includeEligible]);

  // Situação com mais processos do que a tela lê: o filtro dela vai ao servidor, para achar também o que não foi lido.
  const cutStatuses = useMemo(() => (Object.keys(totals) as ImpoundStatus[]).filter((status) => totals[status]!.total > totals[status]!.read), [totals]);
  const slice = useMemo(() => serverSlice(queueFilter), [queueFilter]);
  const { items: sliceRows, loading: sliceLoading } = useReleaseQueueSlice(queueContext, cutStatuses, slice, lastUpdatedAt);
  const queueRows = useMemo(() => {
    const local = releasable.filter((process) => matches(process, queueFilter));
    if (!sliceRows) return local;
    // "Com restrição" é conta do servidor. A autoridade ele procura pelo pedaço do nome; aqui fica só a igual.
    const exact = queueFilter?.kind === "restriction" ? sliceRows : sliceRows.filter((process) => matches(process, queueFilter));
    return [...local.filter((process) => !cutStatuses.includes(process.status)), ...exact];
  }, [cutStatuses, releasable, queueFilter, sliceRows]);

  const filterAdapter = useCallback(
    (rows: readonly ProcessListItem[], filters: { search: string; isActive: DenseListStatusFilter }) => {
      void filters.isActive;
      return filterReleaseQueueRows(rows, filters.search);
    },
    [],
  );

  const columns: DenseColumn<ProcessListItem>[] = useMemo(() => buildReleaseQueueColumns(yardNameById), [yardNameById]);

  const dense = useDenseList<ProcessListItem>({ items: queueRows, columns, filter: filterAdapter, defaultSort: { key: "enteredAt", dir: "desc" } });

  // Cartões e gráficos contam a fila que a busca deixou: não mudam com o filtro deles.
  const base = useMemo(() => filterReleaseQueueRows(releasable, dense.search), [releasable, dense.search]);
  const noData = Boolean(error) || (loading && items.length === 0);
  // Só a situação com mais linhas do que a tela lê fica cortada; aí os números dela vêm do servidor, e não da contagem.
  const truncated = cutStatuses.length > 0;
  const queueTotal = items.length + cutStatuses.reduce((missing, status) => missing + totals[status]!.total - totals[status]!.read, 0);
  // Com busca, só as linhas lidas sabem responder; sem ela, vale o servidor, se ele contou todas as situações cortadas.
  const searching = Boolean(dense.search.trim());
  const counted = truncated && !searching && cutStatuses.every((status) => serverTotals[status]) ? cutStatuses.map((status) => serverTotals[status]!) : null;
  const countedRows = counted ? base.filter((process) => !cutStatuses.includes(process.status)) : base;
  const serverGroups = (pick: "byYard" | "byAuthority", empty: string) => (counted ?? []).flatMap((entry: QueueStatusTotals) => entry[pick].map((group) => ({ key: group.key ?? empty, count: group.count })));
  const yardGroups = countBy(countedRows, yardKey, serverGroups("byYard", NO_YARD));
  const authorityGroups = countBy(countedRows, authorityKey, serverGroups("byAuthority", NO_AUTHORITY));
  const restrictionTotal = countedRows.filter((process) => matches(process, { kind: "restriction" })).length + (counted ?? []).reduce((sum, entry) => sum + entry.withRestriction, 0);
  // Quanto o filtro ligado tem ao todo, para a lista dizer quando mostra menos do que o número clicado.
  const filterTotal = !counted || !queueFilter ? null
    : queueFilter.kind === "restriction" ? restrictionTotal
      : queueFilter.kind === "yard" ? yardGroups.find((group) => group.key === queueFilter.key)?.count ?? null
        : queueFilter.kind === "authority" ? authorityGroups.find((group) => group.key === queueFilter.key)?.count ?? null
          : null;
  const statusFilter = queueFilter ? CARD_STATUS[queueFilter.kind] : undefined;
  const listTotal = filterTotal ?? (statusFilter && !searching ? totals[statusFilter]?.total ?? null : null);
  // Filtro com processos que não estão entre os lidos: a lista espera ou diz que faltou, nunca "nenhum processo".
  const awaitingRows = !error && dense.total === 0 && !searching && sliceLoading;
  const missingRows = !loading && !error && dense.total === 0 && !awaitingRows && listTotal !== null && listTotal > 0;
  // O servidor conta só os pátios liberados para a pessoa: dito por ele (`/me`) ou visto na conta que não fecha.
  const wholeCompany = useWholeCompanyAccess(canRead && !otherTab && Boolean(activeContext), queueContext);
  const yardsOnly = Boolean(counted?.some((entry, index) => entry.total < totals[cutStatuses[index]!]!.total));
  const narrowedByAccess = wholeCompany === false || yardsOnly;
  const labelOf = (kind: "yard" | "authority", key: string) =>
    kind === "yard" ? (key === NO_YARD ? "Sem pátio" : yardNameById.get(key) ?? "Pátio") : key === NO_AUTHORITY ? "Sem autoridade" : key;

  function applyFilter(next: QueueFilter | null) {
    setQueueFilter(next);
    dense.setPage(1);
  }

  const kpiCards = [
    { kind: null, label: "Na fila", icon: ListChecks, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", hint: includeEligible ? "com os processos elegíveis" : "restituições e reparos" },
    { kind: "in_progress", label: "Liberação em andamento", icon: Unlock, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", hint: "restituição definitiva" },
    { kind: "repair", label: "Liberado para reparo", icon: Wrench, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)", hint: "saída para reparo" },
    { kind: "restriction", label: "Com restrição ativa", icon: AlertTriangle, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)", hint: "restrição registrada no processo" },
  ] as const;

  function filterText(filter: QueueFilter): string {
    if (filter.kind === "yard" || filter.kind === "authority") return labelOf(filter.kind, filter.key);
    return kpiCards.find((card) => card.kind === filter.kind)!.label;
  }

  const narrowed = Boolean(queueFilter || searching);
  const mayOutput = canRead && Boolean(activeContext?.enabledModules?.includes("patios")) && ["impound:read", "reports:read", "reports:export"].every((permission) => permissions.includes(permission));
  const outputFilters: ReleaseQueueOutputFilters = {
    includeEligible,
    status: statusFilter,
    yardId: queueFilter?.kind === "yard" ? (queueFilter.key === NO_YARD ? "none" : queueFilter.key) : undefined,
    authority: queueFilter?.kind === "authority" ? (queueFilter.key === NO_AUTHORITY ? "" : queueFilter.key) : undefined,
    restrictionType: queueFilter?.kind === "restriction" ? "ANY" : undefined,
    search: dense.search,
  };

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Pátios"
        title="Liberações"
        subtitle="Restituições e saídas para reparo em andamento — abra o dossiê para conduzir a liberação (quem retira, quitação, autorização e comprovante)."
        actions={mayOutput && !otherTab ? (
          <ReleaseQueueOutputActions
            key={JSON.stringify([session?.user.id, session?.sessionId, context.tenantId, context.branchId, outputFilters])}
            filters={outputFilters}
            context={context}
            busyReading={loading || stale || sliceLoading || missingRows || Boolean(error)}
          />
        ) : undefined}
      />

      {canCheckLegacy || canSeeHeld ? (
        <Tabs
          tabs={[
            { id: "liberacoes", label: "Liberações em andamento" },
            ...(canSeeHeld ? [{ id: "pagamentos", label: "Pagamentos pela internet" }] : []),
            ...(canCheckLegacy ? [{ id: "conferencia", label: "Conferência do sistema antigo" }] : []),
          ]}
          active={showLegacy ? "conferencia" : showHeld ? "pagamentos" : "liberacoes"}
          onChange={(id) =>
            setSearchParams((current) => {
              const params = new URLSearchParams(current);
              if (id !== "liberacoes") params.set("aba", id);
              else params.delete("aba");
              return params;
            })
          }
        />
      ) : null}

      {showLegacy ? <ConferenciaPeriodoAba /> : showHeld ? <PagamentosRetidosAba key={activeContext?.tenantId} /> : !canRead ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso às liberações. Peça ao administrador da organização." />
      ) : (
        <>
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = card.kind === null ? queueFilter === null : queueFilter?.kind === card.kind;
          const marked = pressed && card.kind !== null;
          const shown = card.kind === null ? (truncated && !searching ? queueTotal : base.length) : card.kind === "restriction" ? restrictionTotal : base.filter((process) => matches(process, { kind: card.kind })).length;
          const status = card.kind === null ? undefined : CARD_STATUS[card.kind];
          const server = status ? totals[status] : undefined;
          // Situação cortada e sem busca: o número é o total do servidor. Situação lida inteira não leva aviso de corte.
          const serverTotal = server && server.total > server.read && !searching ? server.total : null;
          const complete = !searching && (card.kind === null || (card.kind === "restriction" && counted !== null));
          const partial = truncated && !complete && serverTotal === null && !(server && server.total <= server.read);
          const value = serverTotal ?? shown;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : value.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : partial ? `nos primeiros ${items.length}` : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(card.kind === null || queueFilter?.kind === card.kind ? null : { kind: card.kind })}
            />
          );
        })}
      </div>

      {narrowedByAccess && !noData ? (
        <Alert title="Números do seu acesso">Os números desta tela contam só o que o seu acesso alcança, e não a organização inteira.{yardsOnly ? " Os gráficos e as restrições contam só os pátios liberados para você." : ""}</Alert>
      ) : null}

      {base.length > 0 ? (
        <div style={chartRowStyle}>
          {([["yard", "Processos por pátio", yardGroups], ["authority", "Processos por autoridade solicitante", authorityGroups]] as const).map(([kind, title, groups]) => (
            <div key={kind} style={chartStyle}>
              <Card title={`${title}${groups.length > CHART_LIMIT ? ` · ${CHART_LIMIT} maiores` : ""}${truncated && !counted ? ` · nos primeiros ${items.length}` : ""}`}>
                <ProportionBars
                  ariaLabel={title}
                  pressedKey={queueFilter?.kind === kind ? queueFilter.key : null}
                  onSelect={(key) => applyFilter(queueFilter?.kind === kind && queueFilter.key === key ? null : { kind, key })}
                  items={groups.slice(0, CHART_LIMIT).map((group) => ({ key: group.key, label: labelOf(kind, group.key), value: group.count, displayValue: group.count.toLocaleString("pt-BR"), color: "var(--color-status-info)" }))}
                />
              </Card>
            </div>
          ))}
        </div>
      ) : null}

      <Card
        title="Liberações"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {!truncated ? "" : listTotal !== null ? (dense.total < listTotal ? ` · os primeiros ${dense.total} de ${listTotal}` : "") : ` · nos primeiros ${items.length} de ${queueTotal}`}
          </span>
        }
      >
        <div style={filterRowStyle}>
          <Checkbox
            label="Incluir processos elegíveis (custódia ativa)"
            checked={includeEligible}
            onChange={(event) => setIncludeEligible(event.target.checked)}
          />
          <FilterChip label={queueFilter ? filterText(queueFilter) : null} onClear={() => applyFilter(null)} />
          <FilterChip label={searching ? `Busca: ${dense.search}` : null} onClear={() => dense.setSearch("")} />
        </div>

        {(loading && items.length === 0) || awaitingRows ? <Skeleton lines={5} /> : null}

        {missingRows ? (
          <StatePanel
            tone="error"
            embedded
            title="Os processos deste filtro não chegaram"
            detail={`Há ${listTotal!.toLocaleString("pt-BR")} processo(s) neste filtro, além dos primeiros ${items.length} da fila.`}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && error ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as liberações"
            detail={error}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !error && dense.total === 0 && !awaitingRows && !missingRows ? (
          <StatePanel
            tone="empty"
            embedded
            title={narrowed ? "Nenhum processo neste filtro" : "Nenhuma liberação em andamento"}
            detail={
              narrowed
                ? "Retire o filtro para ver os outros processos da fila."
                : includeEligible
                  ? "Não há liberações em andamento nem processos elegíveis. Uma liberação começa no dossiê do processo, em custódia ativa."
                  : "Não há restituições nem saídas para reparo em andamento. Marque 'incluir elegíveis' para ver processos em custódia ativa."
            }
          />
        ) : null}

        {!error && dense.total > 0 ? (
          <>
            <ReleaseQueueRows rows={dense.visibleItems} columns={columns} yardNameById={yardNameById} sort={dense.sort} onSort={dense.toggleSort} />
            <DenseListPagination
              page={dense.page}
              pageSize={dense.pageSize}
              pageSizeOptions={dense.pageSizeOptions}
              total={dense.total}
              totalPages={dense.totalPages}
              pageStart={dense.pageStart}
              pageEnd={dense.pageEnd}
              onPageChange={dense.setPage}
              onPageSizeChange={dense.setPageSize}
            />
          </>
        ) : null}
      </Card>
        </>
      )}
    </section>
  );
}

export default LiberacoesPage;
