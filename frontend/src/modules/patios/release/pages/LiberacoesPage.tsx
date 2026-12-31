import { AlertTriangle, ListChecks, Unlock, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import { DenseListPagination, type DenseListSort } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Card, Checkbox, Skeleton, Tabs } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useWholeCompanyAccess } from "../../../../hooks/useWholeCompanyAccess";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useDefaultYardFilter } from "../../../account/default-yard";
import { ConferenciaPeriodoAba, useCanCheckLegacyBilling } from "../../legacy-billing/ConferenciaPeriodoAba";
import { PagamentosRetidosAba } from "../../payments/PagamentosRetidosAba";
import { useHeldPaymentsAccess } from "../../payments/useHeldPayments";
import { getVehicleLabel } from "../../processes/processes.adapter";
import type { ImpoundStatus } from "../../processes/processes.types";
import { listYardsFromApi } from "../../yards/yards.service";
import { readAllPages } from "../../../../services/api/read-all-pages";
import type { YardItem } from "../../yards/yards.types";
import { ReleaseQueueOutputActions } from "../ReleaseQueueOutputActions";
import type { ReleaseQueueOutputFilters } from "../release-queue-output.service";
import { buildReleaseQueueColumns, ReleaseQueueRows } from "../release-queue.columns";
import type { QueueStatusTotals } from "../release-queue-totals";
import { readReleaseQueue, useReleaseQueue } from "../useReleaseQueue";


// Filtro ligado por um cartão ou por uma barra de gráfico: um de cada vez, com o mesmo chip.
type QueueFilter = { readonly kind: "in_progress" | "repair" | "restriction" } | { readonly kind: "yard" | "authority"; readonly key: string };

const CHART_LIMIT = 10;
const PAGE_SIZES = [10, 20, 50, 100] as const;
const DEFAULT_SORT: DenseListSort = { key: "enteredAt", dir: "desc" };
const NO_YARD = "sem-patio";
const NO_AUTHORITY = "sem-autoridade";
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

const CARD_STATUS: Partial<Record<string, ImpoundStatus>> = { in_progress: "RELEASE_IN_PROGRESS", repair: "RELEASED_FOR_REPAIR" };

function groupTotals(totals: readonly QueueStatusTotals[], field: "byYard" | "byAuthority", empty: string) {
  const counts = new Map<string, number>();
  for (const entry of totals) {
    for (const { key, count } of entry[field]) {
      const group = key ?? empty;
      counts.set(group, (counts.get(group) ?? 0) + count);
    }
  }
  return [...counts].map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

export function LiberacoesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const owner = [session?.user.id, activeContext?.tenantId, activeContext?.branchId].join(":");
  return <LiberacoesPageContent key={owner} />;
}

function LiberacoesPageContent() {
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
  const [queueFilter, setQueueFilter] = useState<QueueFilter | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [expandedId, setExpandedId] = useState<string | null>(null);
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
    void readAllPages((page) => listYardsFromApi(context, page))
      .then((data) => { if (active) setYards(data.items); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [activeContext, context]);

  const search = searchParams.get("q")?.trim() ?? "";
  const outputFilters = useMemo<ReleaseQueueOutputFilters>(() => ({
    includeEligible,
    status: queueFilter ? CARD_STATUS[queueFilter.kind] : undefined,
    yardId: queueFilter?.kind === "yard" ? (queueFilter.key === NO_YARD ? "none" : queueFilter.key) : undefined,
    authority: queueFilter?.kind === "authority" ? (queueFilter.key === NO_AUTHORITY ? "" : queueFilter.key) : undefined,
    restrictionType: queueFilter?.kind === "restriction" ? "ANY" : undefined,
    search,
  }), [includeEligible, queueFilter, search]);

  const selection = useMemo(() => ({
    filters: outputFilters,
    limit: pageSize,
    offset: (pageNumber - 1) * pageSize,
    sort,
    hasFilter: queueFilter !== null,
  }), [outputFilters, pageNumber, pageSize, queueFilter, sort]);
  const mayList = can("impound:read") && Boolean(activeContext) && !otherTab;
  const { page, summary, loading, denied, stale, error, lastUpdatedAt, refresh } = useReleaseQueue(context, selection, mayList);
  const canRead = can("impound:read") && !denied;
  useAutoRefresh(refresh, { enabled: mayList && !denied });
  const wholeCompany = useWholeCompanyAccess(mayList && !denied, context);

  const totalPages = Math.max(1, Math.ceil(page.total / pageSize));
  useEffect(() => {
    if (lastUpdatedAt && pageNumber > totalPages) setPageNumber(totalPages);
  }, [lastUpdatedAt, pageNumber, totalPages]);

  const updateSearch = useCallback((term: string, processId: string | null = null) => {
    setSearchParams((current) => {
      const params = new URLSearchParams(current);
      if (term) params.set("q", term);
      else params.delete("q");
      return params;
    });
    setPageNumber(1);
    setExpandedId(processId);
  }, [setSearchParams]);

  const paletteSource = useCallback(async (term: string) => {
    const result = await readReleaseQueue(context, { ...outputFilters, search: term }, { limit: Math.min(pageSize, 7), sort }, false);
    const items = result.items.map((process) => ({
      id: process.id,
      label: [getVehicleLabel(process), process.originAuthority].filter(Boolean).join(" · "),
      open: () => updateSearch(term, process.id),
    }));
    if (result.total > 1) items.unshift({
      id: `liberacoes:${term}`,
      label: `Mostrar ${result.total.toLocaleString("pt-BR")} resultados em Liberações`,
      open: () => updateSearch(term),
    });
    return items;
  }, [context, outputFilters, pageSize, sort, updateSearch]);
  usePaletteSource(mayList && !denied ? paletteSource : null);

  const yardNameById = useMemo(() => new Map(yards.map((yard) => [yard.id, yard.name])), [yards]);
  const columns = useMemo(() => buildReleaseQueueColumns(yardNameById), [yardNameById]);
  const counted = Object.values(summary.totals);
  const yardGroups = groupTotals(counted, "byYard", NO_YARD);
  const authorityGroups = groupTotals(counted, "byAuthority", NO_AUTHORITY);
  const restrictionTotal = counted.reduce((sum, item) => sum + item.withRestriction, 0);
  const noData = error || loading;
  const labelOf = (kind: "yard" | "authority", key: string) =>
    kind === "yard" ? (key === NO_YARD ? "Sem pátio" : yardNameById.get(key) ?? "Pátio") : key === NO_AUTHORITY ? "Sem autoridade" : key;

  function showFilter(next: QueueFilter | null) {
    setQueueFilter(next);
    setPageNumber(1);
    setExpandedId(null);
  }

  // Pátio padrão da pessoa: entra como o filtro do gráfico de pátios, com o mesmo chip. Qualquer clique dela vence.
  const yardIds = useMemo(() => yards.map((yard) => yard.id), [yards]);
  const { markChosen } = useDefaultYardFilter({ yardIds, apply: (yardId) => showFilter(yardId ? { kind: "yard", key: yardId } : null) });

  function applyFilter(next: QueueFilter | null) {
    markChosen();
    showFilter(next);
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

  const narrowed = Boolean(queueFilter || search);
  const mayOutput = canRead && Boolean(activeContext?.enabledModules?.includes("patios")) && ["impound:read", "reports:read", "reports:export"].every((permission) => permissions.includes(permission));

  const tabs = canCheckLegacy || canSeeHeld ? (
    <Tabs
      variant="underline"
      label="Liberações"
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
  ) : null;

  return (
    <section className="page-stack work-orders-page">
      {!showLegacy ? (
        <>
          <PageHeader
            kicker="Pátios"
            title="Liberações"
            subtitle="Restituições e saídas para reparo em andamento. Abra o dossiê para conduzir a liberação."
            actions={!otherTab && canRead ? (
              <>
                <Checkbox label="Incluir processos elegíveis (custódia ativa)" checked={includeEligible} onChange={(event) => { setIncludeEligible(event.target.checked); setPageNumber(1); setExpandedId(null); }} />
                {mayOutput ? (
                  <ReleaseQueueOutputActions
                    key={JSON.stringify([session?.user.id, session?.sessionId, context.tenantId, context.branchId, outputFilters])}
                    filters={outputFilters}
                    context={context}
                    busyReading={!lastUpdatedAt || loading || stale || error}
                  />
                ) : null}
              </>
            ) : undefined}
          />
          {tabs}
        </>
      ) : null}

      {showLegacy ? <ConferenciaPeriodoAba tabs={tabs} /> : showHeld ? <PagamentosRetidosAba key={activeContext?.tenantId} /> : !canRead ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso às liberações. Peça ao administrador da organização." />
      ) : (
        <>
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = card.kind === null ? queueFilter === null : queueFilter?.kind === card.kind;
          const marked = pressed && card.kind !== null;
          const status = card.kind === null ? undefined : CARD_STATUS[card.kind];
          const value = status ? summary.totals[status]?.total ?? 0 : card.kind === "restriction" ? restrictionTotal : summary.total;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : value.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(card.kind === null || queueFilter?.kind === card.kind ? null : { kind: card.kind })}
            />
          );
        })}
      </div>

      {wholeCompany === false && !noData ? (
        <Alert title="Números do seu acesso">A lista e os indicadores mostram os processos disponíveis para o seu perfil.</Alert>
      ) : null}

      {summary.total > 0 ? (
        <div className="patio-lista__graficos">
          {([["yard", "Processos por pátio", yardGroups], ["authority", "Processos por autoridade solicitante", authorityGroups]] as const).map(([kind, title, groups]) => (
            <div key={kind} className="patio-lista__grafico">
              <Card title={`${title}${groups.length > CHART_LIMIT ? ` · ${CHART_LIMIT} maiores` : ""}`}>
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
          <span className="patio-lista__contagem">
            {loading || error ? "—" : `${page.total.toLocaleString("pt-BR")} ${page.total === 1 ? "registro" : "registros"}`}
          </span>
        }
      >
        <FilterChip label={queueFilter ? filterText(queueFilter) : null} onClear={() => applyFilter(null)} />
        <FilterChip label={search || null} onClear={() => updateSearch("")} clearLabel="Limpar busca" />

        {loading ? <Skeleton lines={5} /> : null}
        {!loading && error ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as liberações"
            detail="Tente carregar a lista novamente."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !error && page.total === 0 ? (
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

        {!error && page.items.length > 0 ? (
          <>
            <ReleaseQueueRows
              rows={page.items}
              columns={columns}
              yardNameById={yardNameById}
              sort={sort}
              onSort={(key) => {
                setSort((previous) => ({ key, dir: previous.key === key && previous.dir === "asc" ? "desc" : "asc" }));
                setPageNumber(1);
              }}
              expandedId={expandedId}
              onExpand={setExpandedId}
            />
            <DenseListPagination
              page={pageNumber}
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZES}
              total={page.total}
              totalPages={totalPages}
              pageStart={selection.offset + 1}
              pageEnd={selection.offset + page.items.length}
              onPageChange={setPageNumber}
              onPageSizeChange={(size) => { setPageSize(size); setPageNumber(1); }}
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
