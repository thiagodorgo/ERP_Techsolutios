import { Download, Filter, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AuctioneersPage } from "../../letter-cadastros/AuctioneersPage";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { ApiError } from "../../../../services/api/client";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { cancelAuctionEvent, createAuctionEvent, getAuctionEvent, listAuctionEvents, listAuctionLots, listWritableAuctionBranches, updateAuctionEvent } from "../auction.service";
import type { FunnelQuery } from "../useAuctionEvents";
import { useAuctionEvents } from "../useAuctionEvents";
import { NO_PICKUP_FILTERS, readPickupQuery, samePickupFilters, writePickupQuery } from "../auction-pickups.adapter";
import { AUCTION_PICKUPS_PAGE_SIZE } from "../auction-pickups.service";
import type { AuctionPickupQuery } from "../auction-pickups.types";
import { IncluirVeiculosModal } from "../components/IncluirVeiculosModal";
import { AuctionReceiptImportAction } from "../components/AuctionReceiptImportAction";
import { RetiradosFilterCard } from "../components/RetiradosPanel";
import { useAuctionPickups } from "../useAuctionPickups";
import { useAuctionReleased } from "../useAuctionReleased";
import { isAuctioneerChoiceRefusal, lotDispatchErrorMessage } from "../lot-dispatch.adapter";
import { createLotDispatch, LotDispatchActionError, resendLotDispatch, sendLotDispatch } from "../lot-dispatch.service";
import { useLotDispatches } from "../useLotDispatches";
import { AUCTION_RELEASED_PAGE_SIZE } from "../auction.service";
import type {
  AuctionApiContext,
  AuctionEventFilters,
  AuctionEventListItem,
  CancelAuctionEventInput,
  CreateAuctionEventInput,
  UpdateAuctionEventInput,
} from "../auction.types";
import { EnviarLoteModal, MontarLoteModal } from "./EnvioLeiloeiroModais";
import { LeilaoCadastroModal, LeilaoCancelarModal, LeilaoCorrigirModal } from "./LeilaoModais";
import { RetornoLeilaoPage } from "./RetornoLeilaoPage";
import { formatDateBr, todayInSaoPaulo } from "./views/leiloes.shared";
import type { ActiveFilter, EnvioRequest, LeiloesTab, LeiloesViewModel, OpenEventDetail } from "./views/leiloes.view-model";
import { LeiloesViewB } from "./views/LeiloesViewB";

// B-LEG-M06-01 (01c) / B-CONFIGURACOES-USUARIO — "Leilões" (/patios/leiloes), desenho único (lista com painel
// analítico, referência `screen-refs/leiloes-3opcoes.reference.html`). Busca UMA vez (`useAuctionEvents`), guarda o
// estado navegável na querystring (`?aba=`, `?etapa=`, `?aptos=`, `?q=`; é o que deixa um atalho abrir a tela já
// recortada), monta UM modelo e entrega a uma view PURA. As 4 janelas de ação moram aqui; o backend é a autoridade
// (manda `expectedVersion`, delega 409/403). Nenhum número é fabricado (D-007).

type StoredEventDetail = OpenEventDetail & { readonly context: AuctionApiContext };

type ModalState =
  | { readonly kind: "novo"; readonly seq: number }
  | { readonly kind: "corrigir" | "cancelar"; readonly event: AuctionEventListItem; readonly seq: number }
  | { readonly kind: "envio"; readonly request: EnvioRequest; readonly seq: number }
  | { readonly kind: "incluir"; readonly event: AuctionEventListItem; readonly seq: number }
  | null;

function readTab(raw: string | null): LeiloesTab {
  return raw === "cancelados" || raw === "veiculos" || raw === "liberados" || raw === "retirados" ? raw : "ativos";
}

/** `?retorno=<leilão>` abre o retorno daquele leilão no lugar da lista, com a mesma porta de acesso. */
export function LeiloesPage() {
  const [searchParams] = useSearchParams();
  const returnEventId = searchParams.get("retorno");
  if (searchParams.get("cadastro") === "leiloeiros") return <AuctioneersPage />;
  return returnEventId ? <RetornoLeilaoPage key={returnEventId} eventId={returnEventId} /> : <LeiloesListPage />;
}

function LeiloesListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { can } = usePermissions();
  const { session } = useAuth();

  const tab = readTab(searchParams.get("aba"));
  const funnelStage = searchParams.get("etapa");
  const aptosActive = searchParams.get("aptos") === "1";
  const q = searchParams.get("q") ?? "";

  const [filter, setFilter] = useState<ActiveFilter | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [chosenEvent, setChosenEvent] = useState<{ readonly id: string; readonly name: string; readonly context: AuctionApiContext } | null>(null);
  const [releasedPage, setReleasedPage] = useState(1);
  const [loadedDetail, setDetail] = useState<StoredEventDetail | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [modal, setModal] = useState<ModalState>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  // Sobe quando o lote muda pela janela de inclusão: o detalhe aberto é lido de novo.
  const [lotsVersion, setLotsVersion] = useState(0);

  const apiFilters = useMemo<AuctionEventFilters>(() => {
    const base: Record<string, unknown> = {};
    if (tab === "cancelados") {
      base.situation = "cancelled";
      base.includeCancelled = true;
    } else if (filter) {
      Object.assign(base, filter.filters);
    }
    if (q.trim()) base.search = q.trim();
    return base as AuctionEventFilters;
  }, [tab, filter, q]);

  const funnelQuery = useMemo<FunnelQuery>(() => ({ stage: aptosActive ? "AUCTION_ELIGIBLE" : funnelStage ?? undefined, withoutLot: aptosActive || undefined }), [funnelStage, aptosActive]);

  const result = useAuctionEvents(apiFilters, funnelQuery);
  const { summary, events, eventsTotal, funnel, funnelProcesses, funnelProcessesTotal, status, loading, stale, lastUpdatedAt, canManage, canSendLot, canRecordResult, canWithdrawLot, context, refresh } = result;
  const [branchChoices, setBranchChoices] = useState<{ context: AuctionApiContext; items: { id: string; name: string; events: number }[] } | null>(null);
  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    void listWritableAuctionBranches(context, controller.signal)
      .then((items) => { if (!controller.signal.aborted) setBranchChoices({ context, items }); })
      .catch(() => { if (!controller.signal.aborted) setBranchChoices({ context, items: [] }); });
    return () => controller.abort();
  }, [context, canManage]);
  const selectedAuction = chosenEvent?.id === q && chosenEvent.context === context && status !== "forbidden" ? chosenEvent : null;
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });

  // A aba "Liberados por leilão" só consulta quando está ativa; a paginação é do servidor (20 por página).
  const releasedResult = useAuctionReleased(tab === "liberados", releasedPage);
  useEffect(() => {
    // A lista encolheu e a página pedida ficou além do fim: volta à primeira.
    if (tab === "liberados" && releasedPage > 1 && !releasedResult.loading && releasedResult.status === "ready" && releasedResult.rows.length === 0 && releasedResult.total > 0) setReleasedPage(1);
  }, [tab, releasedPage, releasedResult.loading, releasedResult.status, releasedResult.rows.length, releasedResult.total]);

  // Os envios ao leiloeiro acompanham o leilão aberto; a recusa explicada pertence ao leilão em que aconteceu.
  const detail = loadedDetail?.context === context ? loadedDetail : null;
  const envio = useLotDispatches(context, tab === "ativos" || tab === "cancelados" ? openId : null);
  const [envioNotice, setEnvioNotice] = useState<{ readonly eventId: string; readonly title: string; readonly message: string; readonly canRebuild?: boolean } | null>(null);

  const now = new Date();
  const today = summary?.today || todayInSaoPaulo(now);

  // A aba "Retirados" guarda filtro, ordem e página no endereço: voltar do dossiê devolve a mesma lista.
  const params = searchParams.toString();
  const pickupQuery = useMemo(() => readPickupQuery(new URLSearchParams(params)), [params]);
  const pickupsToday = todayInSaoPaulo(now);
  const pickupsResult = useAuctionPickups(tab === "retirados", pickupQuery, pickupsToday);

  // O detalhe do leilão (trilha + lote) é buscado ao abrir a linha de UM leilão (não na aba do funil, cuja linha
  // mostra o processo). Uma falha no histórico não elimina a lista de veículos e vice-versa.
  useEffect(() => {
    if (!openId || tab === "veiculos" || tab === "liberados" || tab === "retirados") {
      setDetail(null);
      return;
    }
    let cancelled = false;
    const empty = { context, eventId: openId, changes: [], lots: [], lotsTotal: 0, lotsPage: 1, loadingMore: false, moreFailed: false, historyFailed: false, lotsError: null };
    setDetail((current) => current?.context === context && current.eventId === openId ? current : { ...empty, loading: true });
    void Promise.allSettled([getAuctionEvent(context, openId), listAuctionLots(context, openId)]).then(([event, lots]) => {
      if (cancelled) return;
      const lotsError = lots.status === "fulfilled" ? null
        : lots.reason instanceof ApiError && (lots.reason.status === 401 || lots.reason.status === 403 || lots.reason.status === 404) ? "forbidden" : "error";
      setDetail((current) => {
        const previous = current?.context === context && current.eventId === openId ? current : null;
        const keepLots = lots.status === "rejected" && lotsError !== "forbidden" ? previous : null;
        return {
        ...empty,
        changes: event.status === "fulfilled" ? event.value?.changes ?? [] : [],
        historyFailed: event.status === "rejected",
        lots: lots.status === "fulfilled" ? lots.value.items : keepLots?.lots ?? [],
        lotsTotal: lots.status === "fulfilled" ? lots.value.total : keepLots?.lotsTotal ?? 0,
        lotsPage: keepLots?.lotsPage ?? 1,
        lotsError,
        loading: false,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [openId, tab, context, lotsVersion]);

  const onRetryLots = useCallback(() => setLotsVersion((value) => value + 1), []);

  // A próxima página do lote entra no fim, sem repetir veículo. Se outro leilão foi aberto, a resposta é descartada.
  const onMoreLots = useCallback(() => {
    if (!detail || detail.loading || detail.lotsError || detail.loadingMore) return;
    const { eventId, lotsPage } = detail;
    const loadingDetail = { ...detail, loadingMore: true, moreFailed: false };
    setDetail(loadingDetail);
    void (async () => {
      try {
        const next = await listAuctionLots(context, eventId, lotsPage + 1);
        setDetail((current) => {
          if (current !== loadingDetail) return current;
          const seen = new Set(current.lots.map((lot) => lot.id));
          const added = next.items.filter((lot) => !seen.has(lot.id));
          if (added.length === 0) return { ...current, loadingMore: false, moreFailed: true };
          return { ...current, lots: [...current.lots, ...added], lotsTotal: next.total, lotsPage: lotsPage + 1, loadingMore: false };
        });
      } catch {
        setDetail((current) => (current === loadingDetail ? { ...current, loadingMore: false, moreFailed: true } : current));
      }
    })();
  }, [detail, context]);

  const writeParams = useCallback(
    (mutate: (params: URLSearchParams) => void) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          mutate(next);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const paletteSource = useCallback(async (search: string) => {
    // O servidor aplica a busca antes de paginar, no mesmo recorte da lista.
    const { items } = await listAuctionEvents(context, { ...apiFilters, search, limit: 8 });
    return items.map(({ id, name }) => ({
      id,
      label: name,
      open: () => {
        setChosenEvent({ id, name, context });
        setOpenId(id);
        writeParams((params) => {
          if (tab !== "cancelados") params.delete("aba");
          params.delete("etapa");
          params.delete("aptos");
          writePickupQuery(params, null);
          // A lista encontra um UUID mesmo quando o registro está fora da página atual.
          params.set("q", id);
        });
      },
    }));
  }, [apiFilters, context, tab, writeParams]);
  usePaletteSource(can("impound:read") && context.tenantId && status !== "forbidden" ? paletteSource : null);

  const onTab = useCallback(
    (next: LeiloesTab) => {
      setOpenId(null);
      setFilter(null);
      setReleasedPage(1);
      writeParams((params) => {
        if (next === "ativos") params.delete("aba");
        else params.set("aba", next);
        writePickupQuery(params, null);
        params.delete("etapa");
        params.delete("aptos");
        if (selectedAuction) params.delete("q");
      });
    },
    [selectedAuction, writeParams],
  );

  const onFilter = useCallback(
    (next: ActiveFilter | null) => {
      setOpenId(null);
      setFilter(next);
      writeParams((params) => {
        params.delete("aba");
        params.delete("etapa");
        params.delete("aptos");
        if (selectedAuction) params.delete("q");
      });
    },
    [selectedAuction, writeParams],
  );

  const onClearFilter = useCallback(() => {
    setFilter(null);
    if (selectedAuction) setOpenId(null);
    writeParams((params) => params.delete("q"));
  }, [selectedAuction, writeParams]);

  const onFunnelStage = useCallback(
    (stage: string | null) => {
      setOpenId(null);
      writeParams((params) => {
        params.set("aba", "veiculos");
        params.delete("aptos");
        if (selectedAuction) params.delete("q");
        if (stage) params.set("etapa", stage);
        else params.delete("etapa");
      });
    },
    [selectedAuction, writeParams],
  );

  const onAptos = useCallback(() => {
    setOpenId(null);
    writeParams((params) => {
      params.set("aba", "veiculos");
      if (selectedAuction) params.delete("q");
      params.delete("etapa");
      params.set("aptos", aptosActive ? "0" : "1");
      if (aptosActive) params.delete("aptos");
    });
  }, [writeParams, aptosActive, selectedAuction]);

  const onPickupQuery = useCallback(
    (next: AuctionPickupQuery) => {
      setOpenId(null);
      writeParams((current) => writePickupQuery(current, next));
    },
    [writeParams],
  );
  const pickupsEmptyPage = tab === "retirados" && pickupQuery.page > 1 && !pickupsResult.loading && pickupsResult.status === "ready" && pickupsResult.rows.length === 0;
  useEffect(() => {
    // A lista encolheu e a página pedida ficou além do fim: volta à primeira.
    if (pickupsEmptyPage) onPickupQuery({ ...pickupQuery, page: 1 });
  }, [pickupsEmptyPage, onPickupQuery, pickupQuery]);

  const onToggleRow = useCallback((id: string) => {
    setOpenId((current) => (current === id ? null : id)); // M-01c-04
  }, []);

  const closeModal = useCallback(() => {
    setModal(null);
    setModalError(null);
    setModalBusy(false);
  }, []);

  const runAction = useCallback(
    async (action: () => Promise<unknown>) => {
      setModalBusy(true);
      setModalError(null);
      try {
        await action();
        await refresh(true);
        closeModal();
      } catch (error) {
        setModalError(error instanceof Error ? error.message : "Não foi possível concluir a ação do leilão.");
      } finally {
        setModalBusy(false);
      }
    },
    [refresh, closeModal],
  );

  const onEnvio = useCallback((request: EnvioRequest) => {
    setEnvioNotice(null);
    setModalError(null);
    setModal({ kind: "envio", request, seq: Date.now() });
  }, []);

  // Pedido aceito não é "enviado": a situação só muda pela releitura. Recusa também relê, e aparece explicada.
  const runEnvio = async (request: EnvioRequest, auctioneerId?: string) => {
    if (modalBusy) return;
    setModalBusy(true);
    setModalError(null);
    try {
      if (request.kind === "montar") await createLotDispatch(context, request.event.id, auctioneerId ?? "");
      else if (request.kind === "enviar") await sendLotDispatch(context, request.event.id, request.dispatch.id);
      else await resendLotDispatch(context, request.event.id, request.dispatch.id);
      closeModal();
    } catch (error) {
      const refusal = error instanceof LotDispatchActionError ? error : new LotDispatchActionError(null, null);
      const message = lotDispatchErrorMessage(refusal.reason, refusal.status, request.kind === "montar" ? null : request.dispatch);
      if (request.kind === "montar" && isAuctioneerChoiceRefusal(refusal.reason)) {
        setModalError(message);
      } else {
        closeModal();
        setEnvioNotice({ eventId: request.event.id, title: request.kind === "montar" ? "O lote não foi montado" : request.kind === "enviar" ? "Envio não registrado" : "Reenvio não registrado", message, canRebuild: refusal.reason === "lot_dispatch_package_outdated" && request.kind !== "montar" });
      }
    } finally {
      setModalBusy(false);
      await envio.refresh(true);
    }
  };

  const exportEnabled = status === "ready" && !loading && events.length > 0;
  const exportHint = exportEnabled ? "Exportar os leilões da lista para uma planilha (CSV)" : status !== "ready" ? "Exportar fica disponível quando a lista carregar" : "Nenhum leilão para exportar";

  const headerActions = (
    <>
      <AuctionReceiptImportAction key={`${context.tenantId ?? ""}:${context.branchId ?? ""}`} context={context} />
      {can("impound:read") ? <Link className="pat-btn" to="/patios/leiloes?cadastro=leiloeiros">Leiloeiros</Link> : null}
      {/* Sem acesso à aba não há o que filtrar. */}
      {status !== "forbidden" && (tab === "ativos" || (tab === "retirados" && pickupsResult.status !== "forbidden")) ? (
        <button
          type="button"
          className={(tab === "retirados" ? !samePickupFilters(pickupQuery.filters, NO_PICKUP_FILTERS) : filter?.filters.branchId) ? "pat-btn pat-btn--engaged" : "pat-btn"}
          aria-expanded={filtersOpen} aria-controls={filtersOpen ? "leiloes-filtros" : undefined}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          <Filter size={15} aria-hidden="true" /> Filtrar
        </button>
      ) : null}
      {tab === "retirados" ? null : <button type="button" className="pat-btn" disabled={!exportEnabled} style={exportEnabled ? undefined : { opacity: 0.55, cursor: "not-allowed" }} title={exportHint} onClick={() => exportAuctionsCsv(events, today)}>
        <Download size={15} aria-hidden="true" /> Exportar
      </button>}
      {canManage ? (
        <button type="button" className="pat-btn pat-btn--primary" onClick={() => setModal({ kind: "novo", seq: Date.now() })}>
          <Plus size={15} aria-hidden="true" /> Novo leilão
        </button>
      ) : null}
    </>
  );

  const pickups: LeiloesViewModel["pickups"] = {
    canRead: pickupsResult.canRead,
    rows: pickupsResult.rows,
    total: pickupsResult.total,
    totalSold: pickupsResult.totalSold,
    counts: pickupsResult.counts,
    today: pickupsToday,
    query: pickupQuery,
    pageSize: AUCTION_PICKUPS_PAGE_SIZE,
    yards: pickupsResult.yards,
    branches: (summary?.branches ?? []).flatMap((branch) => (branch.id && branch.name ? [{ id: branch.id, name: branch.name }] : [])),
    status: pickupsResult.status,
    loading: pickupsResult.loading,
    stale: pickupsResult.stale,
    lastUpdatedAt: pickupsResult.lastUpdatedAt,
    onFilters: (filters) => onPickupQuery({ ...pickupQuery, filters, page: 1 }),
    onSort: (sort, dir) => onPickupQuery({ ...pickupQuery, sort, dir, page: 1 }),
    onPage: (page) => onPickupQuery({ ...pickupQuery, page: Math.max(1, page) }),
    onSource: (source) => onPickupQuery({ ...pickupQuery, source, page: 1 }),
    canExport: can("auction:pickup_report_export"),
    onRetry: () => void pickupsResult.refresh(),
  };

  let filterCard = null;
  if (filtersOpen && status !== "forbidden" && tab === "retirados" && pickups.status !== "forbidden") {
    filterCard = <RetiradosFilterCard key={JSON.stringify(pickupQuery.filters)} id="leiloes-filtros" pickups={pickups} />;
  } else if (filtersOpen && status !== "forbidden" && tab === "ativos") {
    filterCard = (
      <div id="leiloes-filtros" className="leiloes-filtro-card">
        <label className="leiloes-field">
          <span className="leiloes-field__label">Filial</span>
          <select value={filter?.filters.branchId ?? ""} onChange={(change) => {
            const branch = pickups.branches.find(({ id }) => id === change.target.value);
            if (branch) onFilter({ key: `filial-${branch.id}`, label: branch.name, filters: { branchId: branch.id } });
            else onClearFilter();
          }}>
            <option value="">Todas as filiais</option>
            {pickups.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>
      </div>
    );
  }

  const model: LeiloesViewModel = {
    status,
    loading,
    stale,
    lastUpdatedAt,
    summary,
    events,
    eventsTotal,
    funnel,
    funnelProcesses,
    funnelProcessesTotal,
    released: {
      rows: releasedResult.rows,
      total: releasedResult.total,
      page: releasedPage,
      pageSize: AUCTION_RELEASED_PAGE_SIZE,
      status: releasedResult.status,
      loading: releasedResult.loading,
      stale: releasedResult.stale,
      lastUpdatedAt: releasedResult.lastUpdatedAt,
      onPage: (next) => {
        setOpenId(null);
        setReleasedPage(Math.max(1, next));
      },
      onRetry: () => void releasedResult.refresh(),
    },
    pickups,
    today,
    now,
    tab,
    filter: selectedAuction
      ? { key: filter?.key ?? "", filters: filter?.filters ?? {}, label: filter ? `${filter.label} · ${selectedAuction.name}` : selectedAuction.name }
      : filter,
    funnelStage,
    aptosActive,
    openId,
    selectedAuctionId: selectedAuction?.id,
    detail,
    onMoreLots,
    onRetryLots,
    envio: {
      status: envio.status,
      dispatches: envio.dispatches,
      auctioneers: envio.auctioneers,
      stale: envio.stale,
      notice: envioNotice && envioNotice.eventId === openId ? envioNotice : null,
      onRetry: () => void envio.refresh(envio.status === "ready"),
    },
    access: { manage: canManage, sendLot: canSendLot },
    portalAccess: can("authority_credentials:manage") && session?.user.backendRoles?.includes("tenant_admin") ? context : undefined,
    lotAccess: { context, canRecordResult, canWithdraw: canWithdrawLot, onChanged: onRetryLots },
    headerActions,
    filterCard,
    exportEnabled,
    exportHint,
    onTab,
    onFilter,
    onClearFilter,
    onFunnelStage,
    onAptos,
    onToggleRow,
    onNovo: () => setModal({ kind: "novo", seq: Date.now() }),
    onCorrigir: (event) => setModal({ kind: "corrigir", event, seq: Date.now() }),
    onCancelar: (event) => setModal({ kind: "cancelar", event, seq: Date.now() }),
    onEnvio,
    onIncluir: (event) => setModal({ kind: "incluir", event, seq: Date.now() }),
    onRetry: () => void refresh(),
  };

  const branches = canManage && branchChoices?.context === context ? branchChoices.items : [];

  return (
    <>
      <LeiloesViewB model={model} />

      {canManage && modal?.kind === "novo" ? (
        <LeilaoCadastroModal
          key={modal.seq}
          open
          branches={branches}
          busy={modalBusy}
          error={modalError}
          onClose={closeModal}
          onSubmit={(input: CreateAuctionEventInput) => void runAction(() => createAuctionEvent(context, input))}
        />
      ) : null}

      {canManage && modal?.kind === "corrigir" ? (
        <LeilaoCorrigirModal
          key={modal.seq}
          open
          event={modal.event}
          branches={branches}
          busy={modalBusy}
          error={modalError}
          onClose={closeModal}
          onSubmit={(input: UpdateAuctionEventInput) => void runAction(() => updateAuctionEvent(context, modal.event.id, input))}
        />
      ) : null}

      {modal?.kind === "incluir" ? (
        <IncluirVeiculosModal
          key={modal.seq}
          context={context}
          eventId={modal.event.id}
          eventName={modal.event.name}
          onClose={closeModal}
          onIncluded={() => {
            setLotsVersion((version) => version + 1);
            void refresh(true);
          }}
        />
      ) : null}

      {canManage && modal?.kind === "cancelar" ? (
        <LeilaoCancelarModal
          key={modal.seq}
          open
          event={modal.event}
          busy={modalBusy}
          error={modalError}
          onClose={closeModal}
          onSubmit={(input: CancelAuctionEventInput) => void runAction(() => cancelAuctionEvent(context, modal.event.id, input))}
        />
      ) : null}

      {modal?.kind === "envio" && modal.request.kind === "montar" ? (
        <MontarLoteModal
          key={modal.seq}
          event={modal.request.event}
          vehicleCount={modal.request.vehicleCount}
          auctioneers={envio.auctioneers}
          busy={modalBusy}
          error={modalError}
          onClose={modalBusy ? () => undefined : closeModal}
          onReload={() => void envio.refresh(true)}
          onSubmit={(auctioneerId) => void runEnvio(modal.request, auctioneerId)}
        />
      ) : null}

      {modal?.kind === "envio" && modal.request.kind !== "montar" ? (
        <EnviarLoteModal
          key={modal.seq}
          resend={modal.request.kind === "reenviar"}
          event={modal.request.event}
          dispatch={modal.request.dispatch}
          auctioneerName={auctioneerNameOf(envio.auctioneers, modal.request.dispatch.auctioneerId)}
          busy={modalBusy}
          error={modalError}
          onClose={modalBusy ? () => undefined : closeModal}
          onSubmit={() => void runEnvio(modal.request)}
        />
      ) : null}
    </>
  );
}

function auctioneerNameOf(auctioneers: readonly { readonly id: string; readonly name: string }[] | null, id: string): string | null {
  return auctioneers?.find((item) => item.id === id)?.name ?? null;
}

// CSV dos leilões da lista (o botão "Exportar" do cabeçalho). Só o que está à vista; sem id de filial nem token (§2.8).
function exportAuctionsCsv(events: readonly AuctionEventListItem[], today: string): void {
  if (typeof document === "undefined" || events.length === 0) return;
  const header = ["Nome", "Data do leilão", "Classificação", "Situação", "Filial", "Veículos"];
  const rows = events.map((event) => {
    const situation = event.status === "CANCELLED" ? "Cancelado" : event.status === "PUBLISHED" ? (event.auctionOn < today ? "Data já passou" : "Lote preparado") : "Lote em preparação";
    return [event.name, formatDateBr(event.auctionOn), event.classificationLabel ?? "", situation, event.branchName ?? "", event.lotCount == null ? "" : String(event.lotCount)];
  });
  const csv = [header, ...rows].map((cells) => cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const blob = new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `leiloes-${today}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default LeiloesPage;
