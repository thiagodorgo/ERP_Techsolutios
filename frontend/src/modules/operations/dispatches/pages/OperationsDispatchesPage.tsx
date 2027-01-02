import { CheckCircle2, Clock, Send, SlidersHorizontal, Truck, Zap } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import { DenseListPagination } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { listUsersFromApi } from "../../../users/users.service";
import { DispatchCard } from "../components/DispatchCard";
import { DispatchCreateForm } from "../components/DispatchCreateForm";
import { DispatchDetailPanel, type DispatchPanel } from "../components/DispatchDetailPanel";
import type { DispatchOption } from "../components/DispatchLookup";
import { DispatchReassignForm } from "../components/DispatchReassignForm";
import { DispatchStatusActions } from "../components/DispatchStatusActions";
import { DispatchTrackingPanel, isTrackableDispatch } from "../components/DispatchTrackingPanel";
import { DispatchesFilters, DispatchesListFilters } from "../components/DispatchesFilters";
import { RemovalCallsPanel } from "../components/RemovalCallsPanel";
import { buildInitialDispatchesFilters, getDispatchPriorityLabel } from "../dispatches.adapter";
import { createDispatch, getDispatchFromApi, listDispatchesFromApi, reassignDispatch, updateDispatchStatus } from "../dispatches.service";
import type { DispatchDetail, DispatchesFilters as DispatchesFilterState } from "../dispatches.types";
import { describeDispatchWriteError, groupLabel, type DispatchGroup } from "../dispatches-view.logic";
import { useAcceptedRemovals } from "../useAcceptedRemovals";
import { useDispatchIntentKey } from "../useDispatchIntentKey";
import { useOperationsDispatches } from "../useOperationsDispatches";

// Despachos — layout da referência aprovada `screen-refs/web/despachos.png` (D-DONO-2012-BESPOKE-REFERENCIA): título com o
// selo AO VIVO, quatro números e um cartão por despacho com a trilha. O padrão do sistema rege componentes, cores e estados.
// O que a referência mostra e o sistema não tem (declarado, nada inventado): paradas de rota, previsão de chegada, veículo e
// atraso. A trilha usa as etapas reais; o lugar de "Entregues hoje" mostra os concluídos e o de "Com atraso", os urgentes.

const CARDS: readonly { readonly group: DispatchGroup; readonly hint: string; readonly icon: LucideIcon; readonly color: string }[] = [
  { group: "assigned", hint: "atribuídos, aceitos ou reatribuídos", icon: Clock, color: "var(--color-status-info)" },
  { group: "inRoute", hint: "em deslocamento ou no local", icon: Truck, color: "var(--color-status-warning)" },
  { group: "completed", hint: "atendimento encerrado", icon: CheckCircle2, color: "var(--color-status-success)" },
  { group: "urgent", hint: "prioridade urgente", icon: Zap, color: "var(--color-status-danger)" },
];
const tint = (color: string) => `color-mix(in srgb, ${color} 12%, var(--surface-panel))`;
const PRESSED = { border: "var(--color-status-info)", tag: { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" } };
const PAGE_SIZES = [20, 50, 100] as const;
const NO_FILTERS: DispatchesFilterState = { search: "", status: "all", priority: "all", operatorUserId: "" };

type LoadedDetail = { readonly id: string; readonly value: DispatchDetail | null; readonly problem: "refused" | "failed" | null };

/** A tela pertence a UMA pessoa numa organização e filial: trocar recomeça tudo e descarta a resposta atrasada. */
export function OperationsDispatchesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const scope = [activeContext?.tenantId, activeContext?.branchId, activeContext?.role, session?.user.id,
    can("users.read"), can("work_orders:read")].join("/");
  return <DispatchesScreen key={scope} />;
}

function DispatchesScreen() {
  const { session } = useAuth();
  const [searchParams] = useSearchParams();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  const initialWorkOrderId = searchParams.get("workOrderId") ?? "";
  const initialOperatorUserId = searchParams.get("operatorUserId") ?? searchParams.get("operatorId") ?? "";
  const [filters, setFilters] = useState<DispatchesFilterState>(() => buildInitialDispatchesFilters(searchParams));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const [group, setGroup] = useState<DispatchGroup>("all");
  const [showFilters, setShowFilters] = useState(false);
  const [filterOperator, setFilterOperator] = useState<DispatchOption | null>(null);
  const [showCreate, setShowCreate] = useState(Boolean(initialWorkOrderId && initialOperatorUserId));
  const [openId, setOpenId] = useState<string | null>(() => searchParams.get("dispatchId"));
  const [panel, setPanel] = useState<DispatchPanel | null>(null);
  const [detail, setDetail] = useState<LoadedDetail | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [writeError, setWriteError] = useState<{ readonly target: string; readonly text: string } | null>(null);
  // B-O6R-09 — a chave de repetição por intenção da criação: a nova tentativa depois de um erro reusa a mesma.
  const dispatchIntent = useDispatchIntentKey();
  const callIntent = useDispatchIntentKey();
  const { items, summary, pagination, context, loading, denied, failed, stale, lastUpdatedAt, refresh } =
    useOperationsDispatches(filters, group, pageSize, (page - 1) * pageSize);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const canSeeCalls = can("authority_removals:read");
  const showCalls = canSeeCalls && group === "all";
  const calls = useAcceptedRemovals(canSeeCalls && !denied);

  const known = lastUpdatedAt !== null && !denied;
  const counts = summary && { ...summary, all: summary.total };
  const canReadPriority = permissions.includes("work_orders:read");
  const canReadUsers = permissions.includes("users.read");
  // Escolher quem vai atender: basta poder criar despacho (o servidor entrega só id e nome de quem pode ser despachado).
  const canPickOperator = canReadUsers || permissions.includes("field_dispatch:create");
  const displayedPage = 1 + Math.floor(pagination.offset / pagination.limit);
  const totalPages = Math.max(1, Math.ceil(pagination.total / pagination.limit));

  const changePage = useCallback((next: number) => {
    setPage(next);
    setOpenId(null);
    setPanel(null);
    setWriteError(null);
  }, []);

  useEffect(() => {
    if (!loading && known && page > totalPages) changePage(totalPages);
  }, [loading, known, page, totalPages, changePage]);

  function changeFilters(next: DispatchesFilterState) {
    setFilters(next);
    changePage(1);
  }

  function changeGroup(next: DispatchGroup) {
    setGroup(next);
    changePage(1);
  }

  const paletteScope = useRef<symbol | null>(null);
  const canSearch = can("field_dispatch:read") && !denied;
  const paletteSource = useCallback(async (term: string) => {
    const scope = paletteScope.current;
    if (!scope) return [];
    const [result, people] = await Promise.all([
      listDispatchesFromApi(context, { search: term }, { pagination: { limit: 8, offset: 0 }, enrich: false }),
      canReadUsers ? listUsersFromApi(context, { search: term, limit: 8 }) : undefined,
    ]);
    if (paletteScope.current !== scope) return [];
    const apply = (query: DispatchesFilterState, id: string | null) => {
      if (paletteScope.current !== scope) return;
      setGroup("all");
      setFilters(query);
      setPage(1);
      setOpenId(id);
      setPanel(null);
      setWriteError(null);
    };
    const findTerm = { ...NO_FILTERS, search: term };
    const matches = result.items.map((item) => ({
      id: item.id,
      label: [item.workOrderCode ?? item.workOrderTitle ?? "Despacho", item.operatorName].filter(Boolean).join(" · "),
      open: () => apply(findTerm, item.id),
    }));
    const byOperator = people?.items.filter((person) => person.name.toLowerCase().includes(term.toLowerCase())).map((person) => ({
      id: "despachos-operador-" + person.id,
      label: "Despachos de " + person.name,
      open: () => apply({ ...NO_FILTERS, operatorUserId: person.id }, null),
    })) ?? [];
    return result.source === "fallback" ? [] : [
      { id: "despachos-buscar", label: "Buscar “" + term + "” em Despachos", open: () => apply(findTerm, null) },
      ...matches,
      ...byOperator,
    ];
  }, [context, canReadUsers]);
  useEffect(() => {
    paletteScope.current = canSearch ? Symbol() : null;
    return () => { paletteScope.current = null; };
  }, [canSearch, paletteSource]);
  usePaletteSource(canSearch ? paletteSource : null);
  const activeFilters = [filters.search, filters.operatorUserId, filters.status !== "all", filters.priority !== "all"].filter(Boolean).length;
  const canCreate = can("field_dispatch:create") && !denied;
  const canCancel = can("field_dispatch:cancel");
  const canUpdateStatus = can("field_dispatch:update");
  const canStatus = canUpdateStatus || canCancel;
  const canReassign = can("field_dispatch:reassign");
  // Acompanhar pede as DUAS leituras: despacho e posição de campo. Sem elas o gesto nem aparece.
  const canTrack = can("field_dispatch:read") && can("field_location:read");

  // O detalhe é relido ao abrir e sempre que o despacho aberto muda no servidor (`updatedAt` da lista).
  const openItem = denied ? undefined : items.find((item) => item.id === openId);
  const openKey = openItem ? `${openItem.id}|${openItem.updatedAt ?? ""}` : null;
  useEffect(() => {
    const id = openKey?.split("|")[0];
    if (!id) return undefined;
    let alive = true;
    void getDispatchFromApi(context, id).then((result) => {
      if (!alive) return;
      setDetail((previous) => {
        if (result.dispatch) return { id, value: result.dispatch, problem: null };
        const kept = !result.forbidden && !result.notFound && previous?.id === id ? previous.value : null;
        return { id, value: kept, problem: result.forbidden ? "refused" : "failed" };
      });
    });
    return () => {
      alive = false;
    };
  }, [context, openKey, detailAttempt]);

  function toggleDispatch(id: string) {
    setPanel(null);
    setWriteError(null);
    setOpenId((current) => (current === id ? null : id));
  }

  // Uma gravação por alvo de cada vez: o segundo clique recebe a MESMA promessa e não envia outro pedido.
  const openNow = useRef(openId);
  openNow.current = openId;
  const closePanel = (id: string) => {
    if (openNow.current === id) setPanel(null);
  };
  const sending = useRef(new Map<string, Promise<void>>());
  function send(target: string, action: () => Promise<unknown>, done: () => void): Promise<void> {
    const running = sending.current.get(target);
    if (running) return running;
    const next = (async () => {
      setWriteError(null);
      try {
        await action();
      } catch (error) {
        setWriteError({ target, text: describeDispatchWriteError(error) });
        void refresh(true); // a resposta pode ter se perdido depois de gravar
        throw error;
      }
      done();
      await refresh(true);
    })().finally(() => sending.current.delete(target));
    sending.current.set(target, next);
    return next;
  }
  const errorFor = (target: string) =>
    writeError?.target === target ? <div role="alert" className="pat-banner pat-banner--error" style={{ marginBottom: 0 }}>{writeError.text}</div> : null;

  // O chamado aceito vira despacho pela mesma rota do "Novo despacho"; a nova tentativa depois de um erro reusa a chave.
  const assignCall = (workOrderId: string, operatorUserId: string) => {
    const payload = { workOrderId, operatorUserId, status: "assigned" as const };
    return send(
      `chamado:${workOrderId}`,
      () => createDispatch(context, { ...payload, idempotencyKey: callIntent.keyFor(payload) }),
      () => {
        callIntent.succeeded();
        void calls.refresh();
      },
    );
  };

  function clearFilters() {
    setGroup("all");
    changeFilters(NO_FILTERS);
  }

  return (
    <div style={{ color: "var(--text-strong)" }}>
      <PageHeader
        kicker="OPERAÇÃO"
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
            Despachos
            {known && !stale ? <StatusPill label="AO VIVO" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--color-status-success)" /> : null}
          </span>
        }
        subtitle="Envios em rota, da atribuição à conclusão, acompanhados em tempo real."
        actions={
          denied ? undefined : (
            <>
              <button
                type="button"
                className={activeFilters > 0 ? "pat-btn pat-btn--engaged" : "pat-btn"}
                aria-expanded={showFilters}
                aria-controls={showFilters ? "despachos-filtros" : undefined}
                onClick={() => setShowFilters((value) => !value)}
              >
                <SlidersHorizontal size={15} aria-hidden="true" /> Filtrar
                {activeFilters > 0 ? <span className="pat-btn__count">{activeFilters}</span> : null}
              </button>
              {canCreate ? (
                <button type="button" className="pat-btn pat-btn--primary" aria-haspopup="dialog" aria-expanded={showCreate} onClick={() => { setWriteError(null); setPanel(null); setShowCreate(true); }}>
                  <Send size={15} aria-hidden="true" /> Novo despacho
                </button>
              ) : null}
            </>
          )
        }
      />

      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}

      {denied ? (
        <StatePanel
          tone="forbidden"
          title="Sem permissão para ver os despachos"
          detail="O seu perfil não inclui os despachos nesta organização. Peça acesso ao administrador da organização."
        />
      ) : (
        <>
          <div className="pat-kpi-row pat-kpi-row--4" aria-live="polite">
            {CARDS.filter((card) => card.group !== "urgent" || canReadPriority).map((card) => {
              const pressed = group === card.group;
              return (
                <KpiStatCard
                  key={card.group}
                  icon={card.icon}
                  iconColor={card.color}
                  iconBg={tint(card.color)}
                  value={counts?.[card.group] ?? "—"}
                  label={groupLabel(card.group)}
                  hint={card.hint}
                  tag={pressed ? PRESSED.tag : undefined}
                  border={pressed ? PRESSED.border : undefined}
                  pressed={pressed}
                  onClick={() => changeGroup(pressed ? "all" : card.group)}
                />
              );
            })}
          </div>

          {showFilters ? (
            <DispatchesFilters
              filters={filters}
              context={context}
              canReadUsers={canPickOperator}
              selectedOperator={filterOperator?.id === filters.operatorUserId ? filterOperator : null}
              onOperator={(option) => {
                setFilterOperator(option);
                const operatorUserId = option?.id ?? "";
                if (operatorUserId !== filters.operatorUserId) changeFilters({ ...filters, operatorUserId });
              }}
              canReadPriority={canReadPriority}
              onChange={changeFilters}
              onClear={clearFilters}
            />
          ) : null}

          {showCreate && canCreate ? (
            <DispatchCreateForm
              context={context}
              canReadWorkOrders={canReadPriority}
              canReadUsers={canPickOperator}
              close={() => { setShowCreate(false); setWriteError(null); }}
              issue={errorFor("create")}
              onSubmit={(payload) =>
                send(
                  "create",
                  () => createDispatch(context, { ...payload, idempotencyKey: dispatchIntent.keyFor(payload) }),
                  () => {
                    dispatchIntent.succeeded();
                    setShowCreate(false);
                  },
                )
              }
            />
          ) : null}

          {showCalls ? (
            <RemovalCallsPanel
              {...calls}
              canAssign={canCreate}
              canSeeTechnicians={can("field_location:read")}
              canOpenWorkOrder={can("work_orders:read")}
              onRetry={() => void calls.refresh()}
              onAssign={assignCall}
            />
          ) : null}

          <DispatchesListFilters
            status={filters.status}
            group={group}
            counts={counts}
            canReadPriority={canReadPriority}
            onGroup={changeGroup}
            onStatus={(status) => changeFilters({ ...filters, status })}
          />
          <FilterChip label={group === "all" ? null : groupLabel(group)} onClear={() => changeGroup("all")} />
          <FilterChip label={filters.search || null} clearLabel="Limpar busca" onClear={() => changeFilters({ ...filters, search: "" })} />
          <FilterChip
            label={filters.priority === "all" ? null : getDispatchPriorityLabel(filters.priority)}
            clearLabel="Limpar prioridade"
            onClear={() => changeFilters({ ...filters, priority: "all" })}
          />
          <FilterChip
            label={filters.operatorUserId ? (canPickOperator && filterOperator?.id === filters.operatorUserId ? filterOperator.label : "Operador selecionado") : null}
            clearLabel="Limpar operador"
            onClear={() => changeFilters({ ...filters, operatorUserId: "" })}
          />
          <FilterChip label={filters.workOrderId ? "ordem de serviço escolhida" : null} onClear={() => changeFilters({ ...filters, workOrderId: undefined })} />

          {loading ? (
            <div role="status" aria-label="Carregando os despachos" style={{ display: "grid", gap: "var(--space-12)" }}>
              {[0, 1, 2].map((index) => (
                <div key={index} className="pat-skel" style={{ height: 138, borderRadius: 12 }} />
              ))}
            </div>
          ) : failed ? (
            <StatePanel
              tone="error"
              title="Não foi possível carregar os despachos"
              detail="A consulta falhou. Tente de novo em instantes."
              actions={
                <>
                  {page > 1 ? (
                    <StatePanelAction label="Anterior" variant="secondary" onClick={() => changePage(page - 1)} />
                  ) : null}
                  <StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />
                </>
              }
            />
          ) : items.length === 0 ? (
            <StatePanel
              tone="empty"
              title="Nenhum despacho encontrado"
              detail={
                group !== "all" || activeFilters > 0 || filters.workOrderId
                  ? "Nenhum despacho atende aos filtros escolhidos."
                  : "Quando uma ordem de serviço for despachada, ela aparece aqui."
              }
              actions={group !== "all" || activeFilters > 0 ? <StatePanelAction label="Limpar os filtros" variant="secondary" onClick={clearFilters} /> : undefined}
            />
          ) : (
            <section aria-label="Lista de despachos" style={{ display: "grid", gap: 13 }}>
              {items.map((item) => (
                <DispatchCard key={item.id} item={item} open={item.id === openId} onToggle={() => toggleDispatch(item.id)}>
                  {item.id === openId ? (
                    <DispatchDetailPanel
                      item={item}
                      detail={detail?.id === item.id ? detail.value : null}
                      problem={detail?.id === item.id ? detail.problem : null}
                      canStatus={canStatus}
                      canReassign={canReassign}
                      canTrack={canTrack && isTrackableDispatch(item.status)}
                      panel={panel}
                      onPanel={(next) => {
                        setWriteError(null);
                        setPanel(next);
                      }}
                      onRetry={() => setDetailAttempt((value) => value + 1)}
                    >
                      {panel === "tracking" && canTrack && isTrackableDispatch(item.status) ? (
                        <DispatchTrackingPanel
                          key={`${item.id}|${item.operatorUserId}`}
                          context={context}
                          workOrderId={item.workOrderId}
                          operatorUserId={item.operatorUserId}
                          status={item.status}
                          canSeeWorkOrder={can("work_orders:read")}
                        />
                      ) : null}
                      {panel === "status" && canStatus && !(showCreate && canCreate) ? (
                        <DispatchStatusActions
                          key={item.id}
                          currentStatus={item.status}
                          canUpdate={canUpdateStatus}
                          canCancel={canCancel}
                          canCreate={canCreate}
                          viewerIsAssigned={session?.user.id === item.operatorUserId}
                          close={() => closePanel(item.id)}
                          issue={errorFor(`${item.id}:status`)}
                          onSubmit={(payload) => send(`${item.id}:status`, () => updateDispatchStatus(context, item.id, payload), () => closePanel(item.id))}
                        />
                      ) : null}
                      {panel === "reassign" && canReassign && !(showCreate && canCreate) ? (
                        <DispatchReassignForm
                          key={item.id}
                          context={context}
                          canReadUsers={canPickOperator}
                          currentOperatorUserId={item.operatorUserId}
                          currentVehicleId={item.towVehicleId ?? undefined}
                          currentOperatorName={(detail?.id === item.id ? detail.value?.operatorName : undefined) ?? item.operatorName}
                          close={() => closePanel(item.id)}
                          issue={errorFor(`${item.id}:reassign`)}
                          onSubmit={(payload) => send(`${item.id}:reassign`, () => reassignDispatch(context, item.id, payload), () => closePanel(item.id))}
                        />
                      ) : null}
                    </DispatchDetailPanel>
                  ) : null}
                </DispatchCard>
              ))}
            </section>
          )}
          {known && !loading ? (
            <DenseListPagination
              page={displayedPage}
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZES}
              total={pagination.total}
              totalPages={totalPages}
              pageStart={items.length === 0 ? 0 : pagination.offset + 1}
              pageEnd={pagination.offset + items.length}
              onPageChange={changePage}
              onPageSizeChange={(size) => { setPageSize(size); changePage(1); }}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
