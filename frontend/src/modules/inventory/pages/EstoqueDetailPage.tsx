import { AlertTriangle, ArrowLeft, ArrowLeftRight, Package, Pencil, Plus, Receipt } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { DENSE_LIST_FETCH_LIMIT, DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Card, Chip, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../hooks/useKeptList";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useVehicles } from "../../registry/vehicles/useVehicles";
import type { VehiclesFilters } from "../../registry/vehicles/vehicles.types";
import { useWorkOrders } from "../../work-orders/useWorkOrders";
import type { WorkOrdersFilters } from "../../work-orders/work-orders.types";
import { InventoryItemFormModal } from "../components/InventoryItemFormModal";
import { StockMovementFormModal } from "../components/StockMovementFormModal";
import {
  countMovements30d,
  formatQuantity,
  formatValor,
  getAbcClassLabel,
  getMovementTypeLabel,
  getReplenishmentLabel,
  getReplenishmentTone,
} from "../inventory.adapter";
import { getInventoryItem, refusedMark } from "../inventory.service";
import type { InventoryItem, StockMovement, StockMovementsFilters, StockMovementType } from "../inventory.types";
import { useStockMovements } from "../useStockMovements";
import { COLUNAS_MOVIMENTOS, MovimentoDetalhe, MovimentosPorTipo, rotularMovimento, type EstoqueMovementRow } from "./views/estoque.shared";

// F7a Estoque · detalhe — "Estoque · detalhe" (sc_estoqueDetail), agora ligado a
// GET /api/v1/inventory-items/:id + GET /api/v1/stock-movements?item_id=.
// A rota é /inventory/:id (a API busca por ID — não por SKU). As linhas fabricadas da casca foram removidas (D-007).
// B-PADRAO-ONDAS-WEB 3C — cartões e gráfico que filtram as movimentações, linha que abre o detalhe, os cinco estados.

const STABLE_VEHICLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_WORK_ORDER_FILTERS: WorkOrdersFilters = { search: "", status: "all", priority: "all", assignedOperatorId: "", from: "", to: "" };

const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const COLUNAS = [COLUNAS_MOVIMENTOS.type, COLUNAS_MOVIMENTOS.quantidade, { ...COLUNAS_MOVIMENTOS.reason, width: "30%" }, COLUNAS_MOVIMENTOS.unitCost, { ...COLUNAS_MOVIMENTOS.createdAt, width: "25%" }];

/** Um filtro por vez sobre as movimentações já carregadas. */
type Filtro = { readonly kind: "custo" | "30d" } | { readonly kind: "tipo"; readonly tipo: StockMovementType };

function textoDoFiltro(filtro: Filtro): string {
  if (filtro.kind === "tipo") return getMovementTypeLabel(filtro.tipo);
  return filtro.kind === "custo" ? "Com custo informado" : "Últimos 30 dias";
}

type ItemState = {
  readonly item: InventoryItem | null;
  readonly loading: boolean;
  readonly status: "ok" | "error" | "forbidden" | "not-found";
};

function Shell({ title, subtitle, actions, children }: { readonly title: ReactNode; readonly subtitle?: ReactNode; readonly actions?: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Gestão"
        title={title}
        subtitle={subtitle}
        actions={
          <>
            <Link className="pat-btn" to="/inventory" style={{ textDecoration: "none" }}>
              <ArrowLeft size={15} aria-hidden /> Voltar ao estoque
            </Link>
            {actions}
          </>
        }
      />
      {children}
    </section>
  );
}

export function EstoqueDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { activeContext } = useTenantContext();
  // Outro item ou outra organização recomeça a tela: nada do anterior fica à vista.
  return <EstoqueDetailPageForContext key={`${activeContext?.tenantId ?? ""}|${id ?? ""}`} />;
}

function EstoqueDetailPageForContext() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const canUpdateItem = can("inventory_items:update");
  const canCreateMovement = can("stock_movements:create");

  const [state, setState] = useState<ItemState>({ item: null, loading: false, status: "ok" });
  const [itemFormOpen, setItemFormOpen] = useState(false);
  const [movementFormOpen, setMovementFormOpen] = useState(false);
  const [filtro, setFiltro] = useState<Filtro | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const lastGoodAt = useRef<string | null>(null);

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

  const movementsFilters = useMemo<StockMovementsFilters>(() => ({ itemId: id ?? "", limit: DENSE_LIST_FETCH_LIMIT }), [id]);
  const {
    items: fetchedMovements,
    pagination: movementsPagination,
    source: movementsSource,
    refused: movementsRefused,
    loading: movementsLoading,
    error: movementsError,
    refresh: refreshMovements,
  } = useStockMovements(movementsFilters);
  // A falha devolve lista vazia: a tela segue com a última leitura boa, com o aviso.
  const {
    rows: movements,
    total: movementsTotal,
    kept: movementsKept,
    unavailable: movementsUnavailable,
  } = useKeptList({ items: fetchedMovements, total: movementsPagination.total, failed: movementsSource === "fallback", scope: "" });
  const { items: workOrders } = useWorkOrders(STABLE_WORK_ORDER_FILTERS);
  const { items: vehicles } = useVehicles(STABLE_VEHICLE_FILTERS, can("vehicles:read"));

  const workOrderById = useMemo(() => new Map(workOrders.map((workOrder) => [workOrder.id, workOrder])), [workOrders]);
  const vehicleById = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);

  const loadItem = useCallback(
    async (background = false) => {
      if (!id || !activeContext) return;

      if (!background) setState((prev) => ({ ...prev, loading: true }));
      try {
        const item = await getInventoryItem(context, id);
        if (item) lastGoodAt.current = new Date().toISOString();
        setState({ item, loading: false, status: item ? "ok" : "not-found" });
      } catch (error) {
        const code = error && typeof error === "object" && "status" in error ? (error as { status?: number }).status : undefined;
        // Recusa ou item inexistente tiram os dados e as janelas; queda de rede ou do servidor mantém o que já veio.
        if (refusedMark(error).refused || code === 404) {
          setItemFormOpen(false);
          setMovementFormOpen(false);
          setState({ item: null, loading: false, status: code === 404 ? "not-found" : "forbidden" });
        } else {
          setState((prev) => ({ item: prev.item, loading: false, status: "error" }));
        }
      }
    },
    [id, activeContext, context],
  );

  useEffect(() => {
    void loadItem();
  }, [loadItem]);
  // WS-UI-REFRESH — o item e as movimentações recarregam sozinhos em segundo plano (sem botão "Atualizar").
  const refreshAll = useCallback(
    async (background = false) => {
      await Promise.allSettled([loadItem(background), refreshMovements(background)]);
    },
    [loadItem, refreshMovements],
  );
  useAutoRefresh(refreshAll, { enabled: Boolean(id && activeContext) && state.status !== "forbidden" && state.status !== "not-found" });

  const item = state.item;
  const itemStale = state.status === "error" && item !== null;
  // Leitura velha não garante mais o direito de ver custo: ele some até a próxima leitura boa.
  const costsVisible = Boolean(item?.costsVisible) && !itemStale;
  const shownMovements: readonly StockMovement[] = movementsRefused ? NO_MOVEMENTS : movements;
  const rows = useMemo<readonly EstoqueMovementRow[]>(
    () =>
      shownMovements.map((movement) => {
        const row = rotularMovimento(movement, item ?? undefined, workOrderById, vehicleById);
        return costsVisible ? row : { ...row, unitCost: null };
      }),
    [shownMovements, item, workOrderById, vehicleById, costsVisible],
  );
  const movements30d = useMemo(() => countMovements30d(shownMovements), [shownMovements]);
  const recentes = useMemo(() => new Set(shownMovements.filter((movement) => countMovements30d([movement]) === 1).map((movement) => movement.id)), [shownMovements]);
  const semMovimentos = movementsRefused || movementsUnavailable || (movementsLoading && movements.length === 0);

  const denseFilter = useCallback(
    (all: readonly EstoqueMovementRow[]) =>
      all.filter((row) => {
        if (!filtro) return true;
        if (filtro.kind === "tipo") return row.type === filtro.tipo;
        return filtro.kind === "custo" ? row.unitCost !== null : recentes.has(row.id);
      }),
    [filtro, recentes],
  );
  const dense = useDenseList<EstoqueMovementRow>({ items: rows, columns: COLUNAS, filter: denseFilter, defaultSort: { key: "createdAt", dir: "desc" } });

  function aplicarFiltro(proximo: Filtro | null) {
    setFiltro(proximo);
    setAberta(null);
    dense.setPage(1);
  }

  if (!item) {
    return (
      <Shell title="Item de estoque">
        {state.status === "forbidden" ? (
          <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar este item. Fale com um administrador se precisar deste acesso." />
        ) : state.status === "not-found" ? (
          <StatePanel
            tone="not-found"
            title="Item não encontrado"
            detail="O item pode ter sido removido ou o endereço está incorreto. Volte ao estoque e tente novamente."
            actions={<StatePanelAction label="Ir para a lista de itens" onClick={() => navigate("/inventory")} />}
          />
        ) : state.status === "error" && !state.loading ? (
          <StatePanel tone="error" title="Não foi possível carregar o item" detail="Verifique a conexão e tente de novo." actions={<StatePanelAction label="Tentar de novo" onClick={() => refreshAll()} />} />
        ) : (
          <Card>
            <Skeleton lines={6} />
          </Card>
        )}
      </Shell>
    );
  }

  const cortadas = movementsTotal > movements.length && !movementsRefused;
  const janela = cortadas ? `nas primeiras ${movements.length}` : null;
  const cartoes = [
    { filtro: null, icon: Package, label: "Saldo atual", value: formatQuantity(item.saldo, item.unit), hint: `mínimo ${formatQuantity(item.minQuantity, item.unit)}`, alerta: item.belowMin },
    { filtro: { kind: "custo" }, icon: Receipt, label: "Custo médio un.", value: formatValor(costsVisible ? item.avgCost : null), hint: itemStale ? "dados desatualizados" : costsVisible ? "ver movimentações com custo" : "sem acesso ao custo", alerta: false },
    { filtro: { kind: "30d" }, icon: ArrowLeftRight, label: "Movimentações 30d", value: semMovimentos ? "—" : movements30d.toLocaleString("pt-BR"), hint: semMovimentos ? "sem dado agora" : janela ?? "últimos 30 dias", alerta: false },
  ] as const;

  return (
    <Shell
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {item.name}
          <Chip tone={getReplenishmentTone(item.belowMin)}>{getReplenishmentLabel(item.belowMin)}</Chip>
          {!item.isActive ? <Chip tone="default">Inativo</Chip> : null}
        </span>
      }
      subtitle={`${item.sku} · ${item.unit} · Classe ABC: ${getAbcClassLabel(item.abcClass)}`}
      actions={
        <>
          {canUpdateItem ? (
            <button type="button" className="pat-btn" onClick={() => setItemFormOpen(true)}>
              <Pencil size={15} aria-hidden /> Editar
            </button>
          ) : null}
          {canCreateMovement ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => setMovementFormOpen(true)}>
              <Plus size={15} aria-hidden /> Movimento
            </button>
          ) : null}
        </>
      }
    >
      {itemStale || (movementsKept && !movementsRefused) ? <StaleDataBanner lastUpdatedAt={itemStale ? lastGoodAt.current : movementsKept?.at ?? null} onRetry={() => refreshAll()} /> : null}

      {/* alerta real de reposição (saldo × mínimo vindos do servidor) */}
      {item.belowMin ? (
        <Alert title="Abaixo do mínimo" tone="warning">
          {formatQuantity(item.saldo, item.unit)} disponíveis, abaixo do mínimo de {formatQuantity(item.minQuantity, item.unit)}.
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={state.loading || movementsLoading || undefined}>
        {cartoes.map((cartao) => {
          const pressed = cartao.filtro === null ? filtro === null : filtro?.kind === cartao.filtro.kind;
          const marcado = pressed && cartao.filtro !== null;
          // Sem o custo à vista, o cartão dele não filtra: não há o que mostrar.
          const filtra = cartao.filtro?.kind !== "custo" || costsVisible;
          return (
            <KpiStatCard
              key={cartao.label}
              icon={cartao.alerta ? AlertTriangle : cartao.icon}
              iconBg={cartao.alerta ? "var(--ps-aviso-fundo)" : "var(--surface-panel-muted)"}
              iconColor={cartao.alerta ? "var(--ps-aviso)" : "var(--color-status-info)"}
              value={cartao.value}
              label={cartao.label}
              hint={cartao.hint}
              pressed={pressed}
              border={marcado ? PRESSED_BORDER : undefined}
              tag={marcado ? PRESSED_TAG : undefined}
              onClick={filtra ? () => aplicarFiltro(pressed ? null : cartao.filtro) : undefined}
            />
          );
        })}
      </div>

      <MovimentosPorTipo
        movimentos={rows}
        selecionado={filtro?.kind === "tipo" ? filtro.tipo : null}
        onSelecionar={(tipo) => aplicarFiltro(tipo ? { kind: "tipo", tipo } : null)}
      />

      <FilterChip label={filtro ? textoDoFiltro(filtro) : null} onClear={() => aplicarFiltro(null)} />

      {movementsRefused ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar as movimentações deste item." />
      ) : (
        <Card
          title="Movimentações"
          action={
            <span style={countStyle}>
              {dense.total} movimento(s)
              {cortadas ? ` · nas primeiras ${movements.length} de ${movementsTotal}` : ""}
            </span>
          }
        >
          {movementsLoading && movements.length === 0 ? <Skeleton lines={4} /> : null}

          {!movementsLoading && movementsUnavailable ? (
            <StatePanel
              tone="error"
              embedded
              title="Não foi possível carregar as movimentações"
              detail={movementsError ?? "Verifique a conexão e tente de novo."}
              actions={<StatePanelAction label="Tentar de novo" onClick={() => void refreshMovements()} />}
            />
          ) : null}

          {!movementsLoading && !movementsUnavailable && dense.total === 0 ? (
            <StatePanel
              tone="empty"
              embedded
              title={filtro ? "Nenhuma movimentação neste filtro" : "Nenhuma movimentação registrada"}
              detail={
                filtro
                  ? "Tire o filtro para ver as demais movimentações do item."
                  : "Registre uma entrada, saída, consumo ou ajuste pelo botão Movimento — o saldo é calculado a partir delas."
              }
            />
          ) : null}

          {dense.total > 0 ? (
            <>
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(movement) => movement.id}
                columns={COLUNAS}
                cellTitle={(movement, key) => (key === "reason" ? movement.reason ?? undefined : undefined)}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={(movement) => setAberta((atual) => (atual === movement.id ? null : movement.id))}
                expandedKey={aberta}
                renderDetail={(movement) => <MovimentoDetalhe movement={movement} linkDoItem={false} />}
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
      )}

      {itemFormOpen ? (
        <InventoryItemFormModal
          key={item.id}
          item={item}
          context={context}
          costsVisible={costsVisible}
          onClose={() => setItemFormOpen(false)}
          onSaved={() => {
            setItemFormOpen(false);
            void loadItem();
          }}
        />
      ) : null}

      {movementFormOpen ? (
        <StockMovementFormModal
          key={item.id}
          items={[item]}
          initialItemId={item.id}
          workOrders={workOrders}
          vehicles={vehicles}
          context={context}
          costsVisible={costsVisible}
          onClose={() => setMovementFormOpen(false)}
          onSaved={() => {
            setMovementFormOpen(false);
            // Movimento altera o saldo → recarrega item e histórico.
            refreshAll();
          }}
        />
      ) : null}
    </Shell>
  );
}

const NO_MOVEMENTS: readonly StockMovement[] = [];

export default EstoqueDetailPage;
