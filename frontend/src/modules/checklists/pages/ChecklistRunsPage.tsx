import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { ColumnBars } from "../../../components/charts/DayBars";
import { ProportionBar, ProportionBars } from "../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../components/command-palette/sources";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Button, Card, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";
import {
  getChecklistOverview,
  getRunOverview,
  itemLabel,
  saoPauloDay,
  shortDay,
  startLabel,
  weekdayLabel,
  type Overview,
  type OverviewItem,
  type OverviewQuery,
  type OverviewStatus,
} from "../checklist-overview";
import { allowsCollectionWeb } from "../checklist-collection";
import { ChecklistRunDetail, type RunDetailState } from "../components/ChecklistRunDetail";
import { StartChecklistModal } from "../components/StartChecklistModal";
import type { ChecklistApiContext } from "../types";

export const RUNS_REFRESH_MS = 15 * 60_000;

/** A recusa do servidor (401/403) é a única leitura que tira os dados da tela. */
export function isChecklistRefusal(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export const RUN_STATUS_VIEW: Record<OverviewStatus, { readonly label: string; readonly bg: string; readonly fg: string }> = {
  pending: { label: "Pendente", bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" },
  in_progress: { label: "Em andamento", bg: "var(--tela-info-fundo)", fg: "var(--tela-info-forte)" },
  completed: { label: "Concluída", bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  divergent: { label: "Com divergência", bg: "var(--tela-perigo-fundo)", fg: "var(--tela-perigo)" },
};

const BLOCKS: readonly { readonly status: OverviewStatus; readonly counter: keyof Overview["counters"]; readonly label: string; readonly hint: string }[] = [
  { status: "in_progress", counter: "inProgress", label: "Em andamento", hint: "no campo agora" },
  { status: "pending", counter: "pending", label: "Pendentes", hint: "aguardam ciência" },
  { status: "completed", counter: "completedToday", label: "Concluídas", hint: "hoje" },
  { status: "divergent", counter: "withDivergence", label: "Com divergência", hint: "pedem conferência" },
];

type Filter =
  | { readonly kind: "status"; readonly status: OverviewStatus }
  | { readonly kind: "type"; readonly type: string; readonly label: string }
  | { readonly kind: "day"; readonly date: string }
  | { readonly kind: "item"; readonly item: OverviewItem }
  | null;

function listQuery(filter: Filter): OverviewQuery {
  if (filter?.kind === "status") return { range: "today", status: filter.status };
  if (filter?.kind === "type") return { range: "today", type: filter.type };
  if (filter?.kind === "day") return { range: "7d", date: filter.date };
  return { range: "today" };
}

function filterLabel(filter: Filter): string | null {
  if (!filter) return null;
  if (filter.kind === "status") return BLOCKS.find((block) => block.status === filter.status)!.label;
  if (filter.kind === "type") return filter.label;
  if (filter.kind === "day") return `Concluídas em ${shortDay(filter.date)}`;
  return itemLabel(filter.item);
}

type Loaded = {
  readonly key: string;
  readonly scope: string;
  /** Blocos, gráfico e tipos: sempre sem o filtro da lista. */
  readonly summary: Overview;
  readonly items: readonly OverviewItem[];
  readonly nextCursor: string | null;
  readonly pages: number;
};

/** Relê tantas páginas quantas já estavam na tela, para a atualização automática não encolher a lista. */
async function readList(context: ChecklistApiContext, query: OverviewQuery, pages: number): Promise<{ first: Overview; items: OverviewItem[]; nextCursor: string | null; pages: number }> {
  const first = await getChecklistOverview(context, query);
  const items = [...first.items];
  let cursor = first.nextCursor;
  let read = 1;
  while (cursor && read < pages) {
    const next = await getChecklistOverview(context, { ...query, cursor });
    items.push(...next.items);
    cursor = next.nextCursor;
    read += 1;
  }
  return { first, items, nextCursor: cursor, pages: read };
}

export function ChecklistRunsPage({ tabs = null }: { readonly tabs?: ReactNode } = {}) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  // RBAC (§2.4) — só quem pode INICIAR uma execução vê o botão (o backend valida checklist_runs:create).
  const canCreateRun = can("checklist_runs:create");
  const canReadRuns = can("checklist_runs:read");
  // Gestor de unidade para cima também inicia a coleta/entrega pela web (só esses checklists).
  const canRunCollection = allowsCollectionWeb(session?.user.backendRoles, permissions);
  const canStartRun = canCreateRun || canRunCollection;
  const canSeeWorkOrder = can("work_orders:read");
  const canSeeProcess = can("impound:read");
  const canReadRun = permissions.includes("checklist_runs:read");
  const context = useMemo(() => buildChecklistContext(session?.accessToken, activeContext), [activeContext, session?.accessToken]);
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${session?.user.id ?? ""}`;

  const [filter, setFilter] = useState<Filter>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Readonly<Record<string, RunDetailState>>>({});
  const [failed, setFailed] = useState(false);
  const [refused, setRefused] = useState(false);
  const [starting, setStarting] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Só a resposta do último pedido vale (troca de filtro ou de organização descarta a atrasada).
  const request = useRef(0);
  const pages = useRef(1);
  const expanded = useRef<string | null>(null);
  expanded.current = expandedId;
  const loadedAt = useRef(0);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const query = useMemo(() => listQuery(filter), [filter]);
  const queryKey = `${scope}|${JSON.stringify(query)}`;

  const refuse = useCallback(() => {
    setLoaded(null);
    setDetails({});
    setExpandedId(null);
    setFilter(null);
    setRefused(true);
    setFailed(false);
  }, []);

  const loadDetail = useCallback(
    async (runId: string) => {
      if (!context || !canReadRuns) return;
      // O detalhe só caduca se a organização mudar: a releitura da lista não descarta o que foi pedido.
      const mine = scopeRef.current;
      setDetails((current) => ({ ...current, [runId]: { data: current[runId]?.data } }));
      try {
        const data = await getRunOverview(context, runId);
        if (scopeRef.current === mine) setDetails((current) => ({ ...current, [runId]: { data } }));
      } catch (error) {
        if (scopeRef.current !== mine) return;
        if (isChecklistRefusal(error)) refuse();
        else setDetails((current) => ({ ...current, [runId]: { data: current[runId]?.data, failed: true } }));
      }
    },
    [canReadRuns, context, refuse],
  );

  const load = useCallback(
    async (background = false) => {
      if (!context || !canReadRuns) return;
      const mine = ++request.current;
      if (!background) {
        setRefused(false);
        setFailed(false);
      }
      try {
        const plain = !query.status && !query.type && !query.date;
        const [list, summary] = await Promise.all([
          readList(context, query, pages.current),
          plain ? null : getChecklistOverview(context, { range: "today" }),
        ]);
        if (request.current !== mine) return;
        const items = query.date ? list.items.filter((item) => item.completedAt && saoPauloDay(item.completedAt) === query.date) : list.items;
        loadedAt.current = Date.now();
        setLoaded({ key: queryKey, scope, summary: summary ?? list.first, items, nextCursor: list.nextCursor, pages: list.pages });
        setFailed(false);
        setRefused(false);
        if (background && expanded.current) void loadDetail(expanded.current);
      } catch (error) {
        if (request.current !== mine) return;
        if (isChecklistRefusal(error)) refuse();
        else setFailed(true);
      }
    },
    [canReadRuns, context, query, queryKey, scope, refuse, loadDetail],
  );

  // Organização ou filial nova: nada do anterior fica.
  useEffect(() => {
    setFilter(null);
    setExpandedId(null);
    setDetails({});
  }, [scope]);

  useEffect(() => {
    pages.current = 1;
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  useAutoRefresh(load, { enabled: canReadRuns && Boolean(context) && !refused, intervalMs: RUNS_REFRESH_MS });
  // Aba escondida não atualiza; ao voltar, atualiza se já passou dos 15 minutos.
  useEffect(() => {
    if (typeof document === "undefined" || !document.addEventListener) return;
    const onVisible = () => {
      if (!document.hidden && loadedAt.current && Date.now() - loadedAt.current >= RUNS_REFRESH_MS) void load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const data = loaded?.scope === scope ? loaded : null;
  // Trocando de filtro, os blocos ficam e só a lista espera.
  const items = data && data.key === queryKey ? data.items : null;
  // Escolhido na busca: só ele, com o dado mais novo que a lista tiver.
  const shown = filter?.kind === "item" ? [items?.find((item) => item.runId === filter.item.runId) ?? filter.item] : items;

  const paletteSource = useCallback(
    async (text: string) => {
      if (!context || !canReadRuns) return [];
      const found = await getChecklistOverview(context, { range: "today", search: text, limit: 8 });
      return found.items.map((item) => ({
        id: item.runId,
        label: itemLabel(item),
        open: () => {
          setFilter({ kind: "item", item });
          setExpandedId(item.runId);
          void loadDetail(item.runId);
        },
      }));
    },
    [canReadRuns, context, loadDetail],
  );
  usePaletteSource(canReadRuns && !refused && context ? paletteSource : null);

  // CA-I: na janela estreita, técnico e pátio saem da linha e aparecem no detalhe.
  const tight = useNarrowScreen("(max-width: 1100px)");
  const compact = useNarrowScreen("(max-width: 800px)");

  if (!context) {
    return <StatePanel tone="error" title="Contexto operacional indisponível" detail="Selecione uma organização e uma filial antes de executar checklists." />;
  }

  const summary = data?.summary ?? null;
  const today = saoPauloDay(new Date());

  const select = (next: Exclude<Filter, null>) => {
    const same =
      (next.kind === "status" && filter?.kind === "status" && filter.status === next.status) ||
      (next.kind === "type" && filter?.kind === "type" && filter.type === next.type) ||
      (next.kind === "day" && filter?.kind === "day" && filter.date === next.date);
    setFilter(same ? null : next);
    setExpandedId(null);
  };

  const toggleRow = (item: OverviewItem) => {
    if (expandedId === item.runId) return setExpandedId(null);
    setExpandedId(item.runId);
    void loadDetail(item.runId);
  };

  async function loadMore() {
    if (!context || !data?.nextCursor || loadingMore) return;
    const mine = request.current;
    setLoadingMore(true);
    try {
      const next = await getChecklistOverview(context, { ...query, cursor: data.nextCursor });
      if (request.current !== mine) return;
      pages.current = data.pages + 1;
      setLoaded({ ...data, items: [...data.items, ...next.items], nextCursor: next.nextCursor, pages: pages.current });
    } catch (error) {
      if (request.current !== mine) return;
      if (isChecklistRefusal(error)) refuse();
      else setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }

  const columns: DenseColumn<OverviewItem>[] = [
    { key: "os", header: "OS", width: tight ? 88 : 108, render: (item) => <strong>{item.workOrderCode ?? "—"}</strong> },
    { key: "checklist", header: "Checklist", render: (item) => item.checklistName },
    { key: "technician", header: "Técnico", render: (item) => item.technicianName ?? "—" },
    { key: "yard", header: "Pátio", render: (item) => item.yardName ?? "—" },
    {
      key: "progress",
      header: "Progresso",
      width: tight ? 100 : 170,
      render: (item) => (
        <span className="ckl-progress">
          <ProportionBar value={item.answered > 0 ? item.answered : null} max={item.total} color="var(--color-status-info)" label={`${item.answered} de ${item.total}`} />
          <b>{`${item.answered}/${item.total}`}</b>
        </span>
      ),
    },
    {
      key: "status",
      header: "Situação",
      width: tight ? 128 : 140,
      render: (item) => {
        const view = RUN_STATUS_VIEW[item.status] ?? RUN_STATUS_VIEW.pending;
        return <StatusPill sm label={view.label} bg={view.bg} fg={view.fg} />;
      },
    },
    { key: "start", header: "Início", width: filter?.kind === "day" ? 100 : tight ? 62 : 72, tabular: true, render: (item) => startLabel(item.startedAt, today) },
  ];
  const visibleColumns = columns.filter(({ key }) =>
    (!tight || (key !== "technician" && key !== "yard")) && (!compact || key !== "start"),
  );

  const header = (
    <>
      <PageHeader
        kicker="Operação"
        title="Checklists"
        subtitle="As vistorias da equipe de campo, do início à assinatura."
        actions={
          canStartRun && !refused ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => setStarting(true)}>
              Iniciar
            </button>
          ) : null
        }
      />
      {tabs}
    </>
  );

  if (!canReadRuns || refused) {
    return (
      <div className="page-stack">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso à lista de vistorias. Peça ao administrador da organização." />
        {!refused && canStartRun ? (
          <StartChecklistModal context={context} open={starting} onClose={() => setStarting(false)} canCreate={canCreateRun} canExecuteCollection={canRunCollection} />
        ) : null}
      </div>
    );
  }

  const listTitle = filter?.kind === "day" ? `Vistorias concluídas em ${shortDay(filter.date)}` : "Vistorias de hoje";

  return (
    <div className="page-stack ckl-runs">
      {header}
      {failed && data ? <StaleDataBanner lastUpdatedAt={data.summary.generatedAt} onRetry={() => void load()} /> : null}

      {failed && !data ? (
        <StatePanel tone="error" title="Falha ao carregar as vistorias" detail="Não foi possível carregar o painel de vistorias." actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />} />
      ) : (
        <>
          <div className="pat-kpi-row pat-kpi-row--4" aria-busy={!summary || undefined}>
            {BLOCKS.map((block) => {
              const pressed = filter?.kind === "status" && filter.status === block.status;
              return (
                <KpiStatCard
                  key={block.status}
                  value={summary ? summary.counters[block.counter].toLocaleString("pt-BR") : "—"}
                  label={block.label}
                  hint={block.hint}
                  pressed={pressed}
                  border={pressed ? "var(--color-status-info)" : undefined}
                  onClick={() => select({ kind: "status", status: block.status })}
                />
              );
            })}
          </div>

          <div className="ckl-charts">
            <Card title="Concluídas nos últimos 7 dias">
              {!summary ? (
                <Skeleton lines={3} />
              ) : summary.completedLast7Days.length === 0 ? (
                <p className="ckl-muted">Sem vistorias concluídas nos últimos 7 dias.</p>
              ) : (
                <ColumnBars
                  ariaLabel="Concluídas nos últimos 7 dias"
                  height={118}
                  barHeight={68}
                  pressedKey={filter?.kind === "day" ? filter.date : null}
                  onSelect={(date) => select({ kind: "day", date })}
                  items={summary.completedLast7Days.map((day) => ({
                    key: day.date,
                    label: weekdayLabel(day.date, today),
                    ariaLabel: `${shortDay(day.date)}: ${day.total} concluídas, filtrar a lista`,
                    value: day.total,
                    bars: [{ tone: "done" as const, value: day.total > 0 ? day.total : null }],
                  }))}
                />
              )}
            </Card>
            <Card title="Por tipo">
              {!summary ? (
                <Skeleton lines={3} />
              ) : summary.byType.length === 0 ? (
                <p className="ckl-muted">Nenhuma vistoria hoje.</p>
              ) : (
                <ProportionBars
                  ariaLabel="Vistorias por tipo"
                  pressedKey={filter?.kind === "type" ? filter.type : null}
                  onSelect={(type) => select({ kind: "type", type, label: summary.byType.find((row) => row.type === type)!.label })}
                  items={summary.byType.map((row) => ({ key: row.type, label: row.label, value: row.total, displayValue: row.total.toLocaleString("pt-BR"), color: "var(--color-status-info)" }))}
                />
              )}
            </Card>
          </div>

          <FilterChip label={filterLabel(filter)} onClear={() => setFilter(null)} />

          <Card title={listTitle}>
            {!shown ? (
              failed ? (
                <StatePanel tone="error" embedded title="Falha ao carregar a lista" detail="Não foi possível aplicar o filtro." actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />} />
              ) : (
                <Skeleton lines={4} />
              )
            ) : shown.length === 0 ? (
              <StatePanel
                tone="empty"
                embedded
                title={filter ? "Nenhuma vistoria neste filtro" : "Nenhuma vistoria hoje"}
                detail={filter ? "Limpe o filtro para ver as vistorias de hoje." : "As vistorias iniciadas pela equipe aparecem aqui."}
              />
            ) : (
              <>
                <DenseTable
                  rows={shown}
                  keyForRow={(item) => item.runId}
                  columns={visibleColumns}
                  sort={null}
                  onSort={() => {}}
                  cellTitle={(item, key) =>
                    key === "checklist" ? item.checklistName : key === "technician" ? (item.technicianName ?? undefined) : key === "yard" ? (item.yardName ?? undefined) : undefined
                  }
                  onRowClick={toggleRow}
                  expandedKey={expandedId}
                  renderDetail={(item) => (
                    <ChecklistRunDetail
                      context={context}
                      item={item}
                      state={details[item.runId]}
                      startedLabel={compact ? startLabel(item.startedAt, today) : undefined}
                      canReadRun={canReadRun}
                      canSeeWorkOrder={canSeeWorkOrder}
                      canSeeProcess={canSeeProcess}
                      onRetry={() => void loadDetail(item.runId)}
                    />
                  )}
                />
                <div className="ckl-list-foot">
                  <span>{`${shown.length.toLocaleString("pt-BR")} ${shown.length === 1 ? "vistoria" : "vistorias"}`}</span>
                  {filter?.kind !== "item" && data?.nextCursor ? (
                    <Button type="button" size="sm" variant="secondary" disabled={loadingMore} onClick={() => void loadMore()}>
                      Carregar mais
                    </Button>
                  ) : null}
                  <span>Atualiza sozinha a cada 15 min</span>
                </div>
              </>
            )}
          </Card>
        </>
      )}

      {canStartRun ? <StartChecklistModal context={context} open={starting} onClose={() => setStarting(false)} canCreate={canCreateRun} canExecuteCollection={canRunCollection} /> : null}
    </div>
  );
}

export function buildChecklistContext(
  token: string | undefined,
  activeContext: ReturnType<typeof useTenantContext>["activeContext"],
): ChecklistApiContext | null {
  if (!activeContext) return null;

  return {
    token,
    tenantId: activeContext.tenantId,
    branchId: activeContext.branchId,
    role: activeContext.role,
    permissions: activeContext.permissions,
  };
}
