import { ClipboardList, Plus } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../components/dense-list";
import { DetailProp, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Button, Card, Chip, Modal, Select, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../hooks/useKeptList";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useScreenAppearance } from "../../appearance";
import { useVehicles } from "../../registry/vehicles/useVehicles";
import type { VehiclesFilters } from "../../registry/vehicles/vehicles.types";
import { useWorkOrders } from "../../work-orders/useWorkOrders";
import type { WorkOrdersFilters } from "../../work-orders/work-orders.types";
import { CycleCountModal } from "../components/CycleCountModal";
import { CycleCountSessionDrawer } from "../components/CycleCountSessionDrawer";
import { InventoryItemFormModal } from "../components/InventoryItemFormModal";
import { StockMovementFormModal } from "../components/StockMovementFormModal";
import {
  getCycleCountClassLabel,
  getCycleCountStatusLabel,
  getCycleCountStatusTone,
} from "../cycle-counts.adapter";
import type { CycleCount, CycleCountClassFilter, CycleCountStatusFilter, CycleCountsFilters } from "../cycle-counts.types";
import { computeInventoryTotals, formatAbcRecalcSummary, formatMovementDateTime } from "../inventory.adapter";
import { listConsumptionRankingFromApi, recalculateAbc, updateInventoryItem } from "../inventory.service";
import type {
  ConsumptionRankingItem,
  InventoryItem,
  InventoryItemsFilters,
  InventoryStatusFilter,
  StockMovementsFilters,
} from "../inventory.types";
import { useCycleCounts } from "../useCycleCounts";
import { useInventoryItems } from "../useInventoryItems";
import { useStockMovements } from "../useStockMovements";
import { EstoqueViewA } from "./views/EstoqueViewA";
import { EstoqueViewB } from "./views/EstoqueViewB";
import { EstoqueViewC } from "./views/EstoqueViewC";
import { chipFiltroRanking, EstoqueCabecalho, rotularMovimento } from "./views/estoque.shared";
import type { EstoqueAba, EstoqueFiltroCartao, EstoqueMovementRow, EstoqueViewModel } from "./views/estoque.shared";

// F7a Estoque core + F7b Estoque avançado — "Estoque" (sc_estoque), ligado aos
// endpoints reais /api/v1/inventory-items, /stock-movements e /cycle-counts.
// A identidade visual da tela aprovada (cabeçalho, abas em pílula e cartões de
// indicador) foi preservada; as linhas fabricadas da casca estática seguem removidas (D-007).
// Abas: Itens | Movimentações | Contagem (estado na URL). F7b entrega a aba Contagem,
// o ponto de pedido/reposição sugerida (R7.5) e o recálculo ABC (R7.4).
//
// B-LEG-M13-08 (fatia 08b) — contêiner no padrão 08a: este arquivo é o ÚNICO dono dos
// hooks/estado/modais e monta o `EstoqueViewModel`; a apresentação mora nas views puras
// `views/EstoqueViewA|B|C.tsx` (aparências A/B/C via `useScreenAppearance("estoque")`,
// seções compartilhadas em `views/estoque.shared.tsx`). Novo bloco "Ranking de consumo"
// (GET /inventory-items/consumption-ranking): quantidade/valor/ABC calculados NO SERVIDOR —
// aqui só estado; indisponível → null → a tela degrada honestamente.

const STABLE_MOVEMENTS_FILTERS: StockMovementsFilters = { limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_VEHICLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_WORK_ORDER_FILTERS: WorkOrdersFilters = { search: "", status: "all", priority: "all", assignedOperatorId: "", from: "", to: "" };

type TabKey = "itens" | "movimentacoes" | "contagem";

// F7b — opções de filtro da aba Contagem (situação e classe da sessão).
const CYCLE_COUNT_STATUS_OPTIONS: readonly { value: CycleCountStatusFilter; label: string }[] = [
  { value: "all", label: "Todas as situações" },
  { value: "aberta", label: "Aberta" },
  { value: "concluida", label: "Concluída" },
  { value: "cancelada", label: "Cancelada" },
];
const CYCLE_COUNT_CLASS_OPTIONS: readonly { value: CycleCountClassFilter; label: string }[] = [
  { value: "all", label: "Todas as classes" },
  { value: "A", label: "Classe A" },
  { value: "B", label: "Classe B" },
  { value: "C", label: "Classe C" },
];

// Estilos ainda usados pela aba Contagem (as demais seções vivem em views/estoque.shared.tsx).
const chipRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between", marginBottom: 14 };
const filterGroupStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const filterFieldStyle: CSSProperties = { minWidth: 200 };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

export function EstoquePage() {
  const { activeContext } = useTenantContext();
  return <EstoquePageForContext key={activeContext?.tenantId ?? ""} />;
}

function EstoquePageForContext() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  // B-LEG-M13-08 (fatia 08b) — aparência da tela (A/B/C), escolha persistida por tenant/usuário.
  const { appearance } = useScreenAppearance("estoque");
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get("tab");
  const tab: TabKey = tabParam === "movimentacoes" ? "movimentacoes" : tabParam === "contagem" ? "contagem" : "itens";
  // Toggle "Abaixo do mínimo" na URL → refetch com below_min=true no servidor.
  const belowMinOnly = searchParams.get("below_min") === "true";
  // F7b — toggle "Precisa repor" na URL → refetch com needs_reorder=true no servidor.
  const needsReorderOnly = searchParams.get("needs_reorder") === "true";

  const itemsFilters = useMemo<InventoryItemsFilters>(
    () => ({
      search: "",
      isActive: "all",
      belowMin: belowMinOnly || undefined,
      needsReorder: needsReorderOnly || undefined,
      limit: DENSE_LIST_FETCH_LIMIT,
    }),
    [belowMinOnly, needsReorderOnly],
  );

  const { items: fetchedItems, pagination, source: itemsSource, refused: itemsRefused, costsVisible, loading, error, refresh } = useInventoryItems(itemsFilters);
  const {
    items: fetchedMovements,
    pagination: movementsPagination,
    source: movementsSource,
    refused: movementsRefused,
    loading: movementsLoading,
    error: movementsError,
    refresh: refreshMovements,
  } = useStockMovements(STABLE_MOVEMENTS_FILTERS);
  // A falha devolve lista vazia: a tela segue com a última leitura boa (a do mesmo filtro do servidor), com o aviso.
  const itemsKept = useKeptList({ items: fetchedItems, total: pagination.total, failed: itemsSource === "fallback", scope: `${belowMinOnly}|${needsReorderOnly}` });
  const movementsKept = useKeptList({ items: fetchedMovements, total: movementsPagination.total, failed: movementsSource === "fallback", scope: "" });
  const items = itemsKept.rows;
  const movements = movementsKept.rows;
  const { items: workOrders } = useWorkOrders(STABLE_WORK_ORDER_FILTERS);
  const { items: vehicles } = useVehicles(STABLE_VEHICLE_FILTERS);

  const canCreateItem = can("inventory_items:create");
  const canUpdateItem = can("inventory_items:update");
  const canCreateMovement = can("stock_movements:create");
  // F7b — RBAC de contagem cíclica (RBAC_MATRIX: cycle_counts:read|create).
  const canReadCycleCount = can("cycle_counts:read");
  const canCreateCycleCount = can("cycle_counts:create");

  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [itemFormOpen, setItemFormOpen] = useState(false);
  const [movementFormOpen, setMovementFormOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // F7b — recálculo ABC (confirmação + feedback de sucesso).
  const [abcConfirmOpen, setAbcConfirmOpen] = useState(false);
  const [abcBusy, setAbcBusy] = useState(false);
  const [abcFeedback, setAbcFeedback] = useState<string | null>(null);
  const [abcError, setAbcError] = useState<string | null>(null);

  // B-LEG-M13-08 (fatia 08b) — ranking de consumo: null = indisponível (degrada honestamente),
  // [] = janela sem consumo. Carregando começa true; sem contexto, nada se carrega.
  const [ranking, setRanking] = useState<ConsumptionRankingItem[] | null>(null);
  const [rankingCarregando, setRankingCarregando] = useState(true);
  const [rankingNegado, setRankingNegado] = useState(false);
  // Cartão ligado e item aberto: só desta tela, não vão ao endereço nem à consulta.
  const [filtroCartao, setFiltroCartao] = useState<EstoqueFiltroCartao | null>(null);
  const [itemAberto, setItemAberto] = useState<string | null>(null);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const loadRanking = useCallback(
    async (background = false) => {
      if (!background) setRankingCarregando(true);
      const resultado = await listConsumptionRankingFromApi(context);
      setRankingNegado(resultado === "negado");
      setRanking(resultado === "negado" ? null : resultado);
      setRankingCarregando(false);
    },
    [context],
  );

  // Carrega o ranking uma vez por contexto; atualizações silenciosas pegam carona no refreshAll.
  useEffect(() => {
    if (!activeContext) {
      setRankingCarregando(false);
      return;
    }
    void loadRanking();
  }, [activeContext, loadRanking]);

  // A recusa do servidor (401/403) fecha as janelas junto com os dados.
  useEffect(() => {
    if (!itemsRefused) return;
    setItemFormOpen(false);
    setEditingItem(null);
    setMovementFormOpen(false);
    setAbcConfirmOpen(false);
    setItemAberto(null);
  }, [itemsRefused]);

  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const vehicleById = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);
  const workOrderById = useMemo(() => new Map(workOrders.map((workOrder) => [workOrder.id, workOrder])), [workOrders]);

  // Escreve um parâmetro extra preservando os demais; troca de filtro volta à primeira página.
  const setExtraParam = useCallback(
    (key: "below_min" | "needs_reorder", value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value) next.set(key, value);
      else next.delete(key);
      next.delete("page");
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Troca de aba zera busca/filtros/ordenação/página (vocabulários diferentes por aba).
  const switchTab = useCallback(
    (next: TabKey) => {
      if (next === tab) return;
      const params = new URLSearchParams();
      if (next !== "itens") params.set("tab", next);
      setFiltroCartao(null);
      setItemAberto(null);
      setSearchParams(params, { replace: true });
    },
    [tab, setSearchParams],
  );

  const refreshAll = useCallback(
    (background = false) => {
      void refresh(background);
      void refreshMovements(background);
      // B-LEG-M13-08 (fatia 08b) — o ranking recarrega em silêncio junto (sem piscar esqueleto).
      void loadRanking(true);
    },
    [refresh, refreshMovements, loadRanking],
  );

  // WS-UI-REFRESH — o sistema recarrega itens e movimentações sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refreshAll, { enabled: Boolean(activeContext) });

  function openCreateItem() {
    setEditingItem(null);
    setItemFormOpen(true);
  }

  function openEditItem(item: InventoryItem) {
    setEditingItem(item);
    setItemFormOpen(true);
  }

  async function toggleItemActive(item: InventoryItem) {
    setBusyId(item.id);
    setActionError(null);
    try {
      await updateInventoryItem(context, item.id, { isActive: !item.isActive });
      await refresh();
    } catch {
      setActionError(`Não foi possível ${item.isActive ? "desativar" : "reativar"} o item ${item.sku}. Tente novamente.`);
    } finally {
      setBusyId(null);
    }
  }

  // F7b — recálculo ABC: reescreve TODAS as classes (Pareto 12m) → confirmar antes.
  async function runAbcRecalc() {
    setAbcBusy(true);
    setAbcError(null);
    try {
      const summary = await recalculateAbc(context);
      setAbcFeedback(`Classes ABC recalculadas. ${formatAbcRecalcSummary(summary)}`);
      setAbcConfirmOpen(false);
      await refresh();
    } catch {
      setAbcError("Não foi possível recalcular as classes ABC. Tente novamente.");
    } finally {
      setAbcBusy(false);
    }
  }

  // Totais reais das janelas carregadas — renderizam mesmo vazio.
  const totals = useMemo(() => computeInventoryTotals(items, movements), [items, movements]);
  // B-LEG-M13-08 (fatia 08b) — linhas de movimentação já rotuladas para as views puras (SKU · nome,
  // código da OS); as views não conhecem mapas nem hooks de dados.
  const movimentoRows = useMemo<readonly EstoqueMovementRow[]>(
    () => movements.map((movement) => rotularMovimento(movement, itemById.get(movement.itemId), workOrderById, vehicleById)),
    [movements, itemById, workOrderById, vehicleById],
  );

  const handleSearch = useCallback(
    (value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value) next.set("q", value);
      else next.delete("q");
      next.delete("page");
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // B-LEG-M13-08 (fatia 08b) — clicar numa linha do ranking filtra a lista de itens pelo SKU:
  // volta à aba Itens com q=<sku> (URL limpa); clicar na mesma linha de novo desfaz o filtro (toggle).
  const filtrarRanking = useCallback(
    (sku: string) => {
      const atual = (searchParams.get("q") ?? "").trim().toLowerCase();
      const next = new URLSearchParams();
      if (atual !== sku.trim().toLowerCase()) next.set("q", sku);
      setFiltroCartao(null);
      setItemAberto(null);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Cartão de itens: abre a aba Itens com o recorte dele. Um filtro por vez: o do ranking (busca pelo SKU) sai.
  const aplicarFiltroCartao = useCallback(
    (filtro: EstoqueFiltroCartao | null) => {
      const next = new URLSearchParams(searchParams);
      if (tab !== "itens") for (const key of [...next.keys()]) next.delete(key);
      if (filtro && chipFiltroRanking(ranking, next.get("q") ?? "")) next.delete("q");
      next.delete("page");
      setFiltroCartao(filtro);
      setItemAberto(null);
      setSearchParams(next, { replace: true });
    },
    [ranking, searchParams, setSearchParams, tab],
  );

  const aba: EstoqueAba = tab === "contagem" ? "contagens" : tab;

  // O aviso de desatualizado vale enquanto há leitura boa na tela; sem ela, a lista mostra o erro.
  const itensVelhos = itemsKept.kept;
  const movimentosVelhos = movementsRefused ? null : movementsKept.kept;

  const model: EstoqueViewModel = {
    aba,
    q: searchParams.get("q") ?? "",
    podeCriar: canCreateItem,
    podeMover: canCreateMovement,
    podeEditar: canUpdateItem,
    // Curva ABC e contagem mexem na empresa inteira: quem é de um pátio não as executa (o servidor recusa).
    podeRecalcularAbc: canUpdateItem && costsVisible,
    podeContar: canReadCycleCount,
    carregando: loading,
    erro: tab === "itens" && itemsKept.unavailable ? error : tab === "movimentacoes" && movementsKept.unavailable ? movementsError : null,
    desatualizado: Boolean(itensVelhos || movimentosVelhos),
    ultimaAtualizacao: itensVelhos?.at ?? movimentosVelhos?.at ?? null,
    kpis: {
      ativos: totals.activeItems,
      abaixoMin: totals.belowMinItems,
      repor: totals.needsReorderItems,
      movimentosPeriodo: totals.movementsCount,
    },
    itens: items.map((item) => costsVisible && item.costsVisible ? item : { ...item, avgCost: null, purchasePrice: null, salePrice: null }),
    movimentos: movementsRefused ? [] : costsVisible ? movimentoRows : movimentoRows.map((movement) => ({ ...movement, unitCost: null })),
    ranking: costsVisible ? ranking : null,
    rankingCarregando: rankingCarregando || (loading && items.length === 0),
    // Sem a leitura dos itens não se sabe se o custo é negado: aí o ranking fica indisponível, não "não permitido".
    rankingNegado: rankingNegado || (!costsVisible && itemsSource !== "fallback"),
    contagensNode: canReadCycleCount ? (
      <CycleCountsTab context={context} itemById={itemById} canCreate={canCreateCycleCount && costsVisible} canManage={canCreateCycleCount && costsVisible} />
    ) : null,
    abaixoMinOnly: belowMinOnly,
    needsReorderOnly,
    busyId,
    onAba: (next) => switchTab(next === "contagens" ? "contagem" : next),
    onSearch: handleSearch,
    onTentarNovamente: () => void refreshAll(),
    onNovoItem: openCreateItem,
    onRegistrarMovimento: () => setMovementFormOpen(true),
    onEditarItem: (itemId) => {
      const item = itemById.get(itemId);
      if (item) openEditItem(item);
    },
    onToggleAtivo: (itemId) => {
      const item = itemById.get(itemId);
      if (item) void toggleItemActive(item);
    },
    onRecalcularAbc: () => {
      setAbcFeedback(null);
      setAbcError(null);
      setAbcConfirmOpen(true);
    },
    onToggleBelowMin: () => setExtraParam("below_min", belowMinOnly ? "" : "true"),
    onToggleNeedsReorder: () => setExtraParam("needs_reorder", needsReorderOnly ? "" : "true"),
    onFiltrarRanking: filtrarRanking,
    movimentosCarregando: movementsLoading,
    itensTotal: itemsKept.total,
    movimentosTotal: movementsRefused ? 0 : movementsKept.total,
    itensSemDado: itemsKept.unavailable || (loading && items.length === 0),
    movimentosSemDado: movementsRefused || movementsKept.unavailable || (movementsLoading && movements.length === 0),
    movimentosRecusados: movementsRefused,
    filtroCartao,
    onFiltroCartao: aplicarFiltroCartao,
    itemAberto,
    onAbrirItem: setItemAberto,
    sucesso: abcFeedback,
    onDispensarSucesso: () => setAbcFeedback(null),
    acaoErro: actionError,
    abcErro: abcError,
  };

  // O servidor recusou a lista: nada do que já veio fica na tela.
  if (itemsRefused) {
    return (
      <section className="page-stack work-orders-page">
        <EstoqueCabecalho />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar o estoque desta organização. Fale com um administrador se precisar deste acesso." />
      </section>
    );
  }

  return (
    <>
      {appearance === "B" ? (
        <EstoqueViewB {...model} />
      ) : appearance === "C" ? (
        <EstoqueViewC {...model} />
      ) : (
        <EstoqueViewA {...model} />
      )}

      {itemFormOpen ? (
        <InventoryItemFormModal
          key={editingItem?.id ?? "new"}
          item={editingItem}
          context={context}
          costsVisible={costsVisible && (editingItem?.costsVisible ?? true)}
          onClose={() => {
            setItemFormOpen(false);
            setEditingItem(null);
          }}
          onSaved={() => {
            setItemFormOpen(false);
            setEditingItem(null);
            void refresh();
          }}
        />
      ) : null}

      {movementFormOpen ? (
        <StockMovementFormModal
          items={items}
          workOrders={workOrders}
          vehicles={vehicles}
          context={context}
          costsVisible={costsVisible}
          onClose={() => setMovementFormOpen(false)}
          onSaved={() => {
            setMovementFormOpen(false);
            // Movimento altera o saldo → recarrega itens e movimentações.
            refreshAll();
          }}
        />
      ) : null}

      {/* F7b — confirmação do recálculo ABC (reescreve todas as classes) */}
      {abcConfirmOpen ? (
        <Modal title="Recalcular classes ABC" open onClose={() => (abcBusy ? undefined : setAbcConfirmOpen(false))}>
          <p style={{ fontSize: 13.5, color: "var(--text-secondary)", lineHeight: 1.5 }}>
            O recálculo reordena os itens por <strong>valor de consumo dos últimos 12 meses</strong> (curva de Pareto) e{" "}
            <strong>reescreve a classe ABC de todos os itens</strong> desta organização. Esta ação substitui as classes atuais.
          </p>
          <footer style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
            <Button type="button" variant="ghost" onClick={() => setAbcConfirmOpen(false)} disabled={abcBusy}>
              Cancelar
            </Button>
            <Button type="button" onClick={() => void runAbcRecalc()} disabled={abcBusy}>
              {abcBusy ? "Recalculando…" : "Recalcular ABC"}
            </Button>
          </footer>
        </Modal>
      ) : null}
    </>
  );
}

// ── Aba Contagem (F7b · R7.6 — sessões de contagem cíclica) ──────────────────
// B-LEG-M13-08 (fatia 08b) — segue dona dos próprios hooks/URL; o contêiner a entrega
// pronta no modelo (`contagensNode`) e as views apenas a posicionam.
function CycleCountsTab({
  context,
  itemById,
  canCreate,
  canManage,
}: {
  readonly context: {
    readonly token?: string;
    readonly tenantId?: string;
    readonly branchId?: string;
    readonly role?: string;
    readonly permissions?: string[];
  };
  readonly itemById: ReadonlyMap<string, InventoryItem>;
  readonly canCreate: boolean;
  readonly canManage: boolean;
}) {
  const [searchParams, setSearchParams] = useSearchParams();

  const statusParam = searchParams.get("cc_status");
  const ccStatus: CycleCountStatusFilter = isCycleCountStatusFilter(statusParam) ? statusParam : "all";
  const classParam = searchParams.get("cc_class");
  const ccClass: CycleCountClassFilter = isCycleCountClassFilter(classParam) ? classParam : "all";

  const filters = useMemo<CycleCountsFilters>(
    () => ({ status: ccStatus, abcClass: ccClass, limit: DENSE_LIST_FETCH_LIMIT }),
    [ccStatus, ccClass],
  );
  const { items: fetched, pagination, source, refused, loading, error, refresh } = useCycleCounts(filters);
  const { rows: cycleCounts, total, kept, unavailable } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope: `${ccStatus}|${ccClass}` });

  const [modalOpen, setModalOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // A recusa do servidor fecha as janelas junto com os dados.
  useEffect(() => {
    if (!refused) return;
    setModalOpen(false);
    setSessionId(null);
    setExpandedId(null);
  }, [refused]);

  const setFilterParam = useCallback(
    (key: "cc_status" | "cc_class", value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value && value !== "all") next.set(key, value);
      else next.delete(key);
      next.delete("page");
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const columns: DenseColumn<CycleCount>[] = [
    {
      key: "createdAt",
      header: "Data",
      sortable: true,
      tabular: true,
      sortValue: (session) => Date.parse(session.createdAt) || null,
      render: (session) => formatMovementDateTime(session.createdAt),
    },
    {
      key: "abcClass",
      header: "Classe",
      sortable: true,
      sortValue: (session) => getCycleCountClassLabel(session.abcClass),
      render: (session) => getCycleCountClassLabel(session.abcClass),
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      sortValue: (session) => getCycleCountStatusLabel(session.status),
      render: (session) => <Chip tone={getCycleCountStatusTone(session.status)}>{getCycleCountStatusLabel(session.status)}</Chip>,
    },
    {
      key: "progress",
      header: "Itens contados/total",
      align: "right",
      tabular: true,
      sortable: true,
      sortValue: (session) => session.countedCount,
      render: (session) => `${session.countedCount.toLocaleString("pt-BR")} / ${session.totalCount.toLocaleString("pt-BR")}`,
    },
  ];

  const denseFilter = useCallback((rows: readonly CycleCount[], base: { search: string; isActive: InventoryStatusFilter }) => {
    const search = base.search.trim().toLowerCase();
    if (!search) return [...rows];
    return rows.filter((session) =>
      [getCycleCountStatusLabel(session.status), getCycleCountClassLabel(session.abcClass), session.id]
        .some((value) => value.toLowerCase().includes(search)),
    );
  }, []);

  const dense = useDenseList<CycleCount>({ items: cycleCounts, columns, filter: denseFilter, defaultSort: { key: "createdAt", dir: "desc" } });

  const hasExtraFilters = ccStatus !== "all" || ccClass !== "all";

  if (refused) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar as contagens cíclicas desta organização." />;
  }

  return (
    <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div style={chipRowStyle}>
        <div style={filterGroupStyle}>
          <div style={filterFieldStyle}>
            <Select label="Situação" value={ccStatus} onChange={(event) => setFilterParam("cc_status", event.target.value)}>
              {CYCLE_COUNT_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div style={filterFieldStyle}>
            <Select label="Classe" value={ccClass} onChange={(event) => setFilterParam("cc_class", event.target.value)}>
              {CYCLE_COUNT_CLASS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {canCreate ? (
          <Button type="button" onClick={() => setModalOpen(true)}>
            <Plus size={16} aria-hidden /> Nova contagem
          </Button>
        ) : null}
      </div>

      <Card
        title="Contagens cíclicas"
        action={
          <span style={countStyle}>
            {dense.total} contagem(ns)
            {total > cycleCounts.length ? ` · nas primeiras ${cycleCounts.length} de ${total}` : ""}
          </span>
        }
      >
        {loading && cycleCounts.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as contagens"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhuma contagem encontrada"
            detail={
              dense.hasActiveFilters || hasExtraFilters
                ? "Ajuste a busca, a situação ou a classe para encontrar contagens."
                : "Abra a primeira sessão por classe (A/B/C ou todas) — a variância apurada vira ajuste ao fechar."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(session) => session.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(session) => setExpandedId((current) => (current === session.id ? null : session.id))}
              expandedKey={expandedId}
              renderDetail={(session) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Aberta em">{formatMovementDateTime(session.createdAt)}</DetailProp>
                    <DetailProp label="Classe">{getCycleCountClassLabel(session.abcClass)}</DetailProp>
                    <DetailProp label="Situação">{getCycleCountStatusLabel(session.status)}</DetailProp>
                    <DetailProp label="Itens contados">{`${session.countedCount.toLocaleString("pt-BR")} de ${session.totalCount.toLocaleString("pt-BR")}`}</DetailProp>
                    <DetailProp label="Observação">{session.notes ?? "—"}</DetailProp>
                  </div>
                  <div className="pat-ab-detail-actions">
                    <Button type="button" size="sm" variant="secondary" aria-label={`Abrir contagem de ${formatMovementDateTime(session.createdAt)}`} onClick={() => setSessionId(session.id)}>
                      <ClipboardList size={14} aria-hidden /> Abrir
                    </Button>
                  </div>
                </div>
              )}
            />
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

      {modalOpen ? (
        <CycleCountModal
          context={context}
          onClose={() => setModalOpen(false)}
          onCreated={(created) => {
            setModalOpen(false);
            setSessionId(created.id);
            void refresh();
          }}
        />
      ) : null}

      {sessionId ? (
        <CycleCountSessionDrawer
          key={sessionId}
          cycleCountId={sessionId}
          context={context}
          itemById={itemById}
          canManage={canManage}
          onClose={() => {
            setSessionId(null);
            void refresh();
          }}
          onChanged={() => void refresh()}
        />
      ) : null}
    </>
  );
}

function isCycleCountStatusFilter(value: string | null): value is CycleCountStatusFilter {
  return value === "all" || value === "aberta" || value === "concluida" || value === "cancelada";
}

function isCycleCountClassFilter(value: string | null): value is CycleCountClassFilter {
  return value === "all" || value === "A" || value === "B" || value === "C";
}

export default EstoquePage;
