import { Ban, Droplets, Fuel, Gauge, Pencil, Plus, Receipt, RotateCcw, SlidersHorizontal } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, DENSE_LIST_PARAM, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useServerRead } from "../../../finance/useServerRead";
import { useVehicles } from "../../../registry/vehicles/useVehicles";
import type { Vehicle, VehiclesFilters } from "../../../registry/vehicles/vehicles.types";
import { ReviewOldExpenses } from "../../shared/ReviewOldExpenses";
import { fuelReviewOperations } from "../../shared/old-expenses-review.service";
import { FleetConsumptionPanel } from "../components/FleetConsumptionPanel";
import { FuelLogFormModal } from "../components/FuelLogFormModal";
import {
  computeFuelTotals,
  filterFuelLogs,
  formatBRL,
  formatFuelDate,
  formatKmPerLiter,
  formatLiters,
  formatOdometer,
  getFuelStatusLabel,
  getFuelStatusTone,
  getFuelTypeLabel,
  getStationTypeLabel,
} from "../fuel-logs.adapter";
import { getFuelLog, listFuelLogsFromApi, updateFuelLog } from "../fuel-logs.service";
import type { FuelLog, FuelLogsFilters, FuelLogsStatusFilter } from "../fuel-logs.types";
import { useFuelLogs } from "../useFuelLogs";
import { withdrawnExpenseMessage } from "../../withdrawn-expense";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";

// F1 Abastecimento — lista densa de lançamentos ligada ao endpoint real /api/v1/fuel-logs.
// Janela carregada uma vez (limit); busca/ordenação/paginação/filtros são client-side sobre ela.
const STABLE_FILTERS: FuelLogsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_VEHICLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STATUS_TABS: readonly { value: FuelLogsStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

// Filtro ligado por um cartão ou por uma barra de gráfico: um de cada vez, com o mesmo chip. Só filtra o que já veio.
type ListFilter = { readonly kind: "liters" | "value" | "efficiency" } | { readonly kind: "vehicle" | "fuel"; readonly key: string };

const UNKNOWN_VEHICLE = "nao-identificada";
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 320px", minWidth: 0 };

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const filterFieldStyle: CSSProperties = { minWidth: 180 };

// A mesma condição com que `computeFuelTotals` põe o lançamento na média de consumo.
function hasEfficiency(log: FuelLog): boolean {
  return log.kmPerLiter != null && log.distanceKm != null && log.distanceKm > 0 && log.liters > 0;
}

export function AbastecimentoPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  const { items: fetched, pagination, source, loading, error, refresh } = useFuelLogs(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const { items: vehicles } = useVehicles(STABLE_VEHICLE_FILTERS);

  const [searchParams, setSearchParams] = useSearchParams();
  const [editing, setEditing] = useState<FuelLog | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalScope, setModalScope] = useState("");
  const [editRevision, setEditRevision] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [, setSavedTick] = useState(0);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização (a falha devolve lista vazia).
  const failed = source === "fallback";
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${session?.user.id ?? ""}`;
  const showModal = modalOpen && modalScope === scope;
  const initial = useRef(fetched); // o vazio de antes da primeira resposta não é uma leitura
  const seen = useRef<readonly FuelLog[]>(fetched);
  const lastGood = useRef<{ scope: string; items: readonly FuelLog[]; total: number; at: string } | null>(null);
  if (!failed && !loading && fetched !== initial.current && seen.current !== fetched) {
    seen.current = fetched;
    lastGood.current = { scope, items: fetched, total: pagination.total, at: new Date().toISOString() };
  }
  const good = lastGood.current?.scope === scope ? lastGood.current : null;
  const held = failed || loading ? good : null;
  const items = held ? held.items : fetched;
  const total = held ? held.total : pagination.total;
  const stale = failed && good !== null;
  const loadError = failed && good === null;
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = loadError || (loading && items.length === 0);
  const truncated = total > items.length;

  // O que o servidor devolveu ao gravar vale já: se a recarga falhar, a próxima edição parte deste registro.
  const applySaved = useCallback(
    (saved: FuelLog) => {
      const current = lastGood.current?.scope === scope ? lastGood.current : null;
      if (!current) return;
      const known = current.items.some((log) => log.id === saved.id);
      lastGood.current = {
        ...current,
        items: known ? current.items.map((log) => (log.id === saved.id ? saved : log)) : [saved, ...current.items],
        total: known ? current.total : current.total + 1,
      };
      setSavedTick((tick) => tick + 1);
    },
    [scope],
  );

  const canRead = can("fuel_logs:read");
  const canCreate = can("fuel_logs:create");
  const canUpdate = can("fuel_logs:update");

  // Filtros específicos de F1 (viatura/período) persistidos na URL, preservando os params da dense-list.
  const vehicleFilter = searchParams.get("vehicle") ?? "";
  const fromFilter = searchParams.get("from") ?? "";
  const toFilter = searchParams.get("to") ?? "";
  const recordFilter = searchParams.get("record") ?? "";
  const unpricedOnly = searchParams.get("pricing") === "unpriced";
  const pricingScope = JSON.stringify([scope, fromFilter, toFilter]);
  const [unpriced, setUnpriced] = useState<{ scope: string; ids: readonly string[] }>();
  const onUnpriced = useCallback((ids: readonly string[]) => {
    setUnpriced((previous) => previous?.scope === pricingScope && previous.ids === ids ? previous : { scope: pricingScope, ids });
  }, [pricingScope]);
  const unpricedSet = useMemo(() => new Set(unpriced?.scope === pricingScope ? unpriced.ids : []), [unpriced, pricingScope]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const advancedFilterCount = [vehicleFilter, fromFilter, toFilter].filter(Boolean).length;
  function clearAdvancedFilters() {
    const next = new URLSearchParams(searchParams);
    for (const key of ["vehicle", "from", "to", "page"]) next.delete(key);
    setExpandedId(null);
    setSearchParams(next, { replace: true });
  }

  const setExtraParam = useCallback(
    (key: "vehicle" | "from" | "to", value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value) next.set(key, value);
      else next.delete(key);
      next.delete("page"); // troca de filtro volta para a primeira página
      setExpandedId(null);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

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
  const linked = useServerRead(`${scope}|linked|${recordFilter}`, async () => {
    const row = await getFuelLog(context, recordFilter);
    if (!row) throw new Error("Abastecimento indisponível");
    return row;
  }, Boolean(recordFilter && canRead && can("screen:fleet.fuel") && context.tenantId));
  const editRead = useServerRead(`${scope}|${editing?.id ?? ""}|${editRevision}`, async () => {
    const detail = editing ? await getFuelLog(context, editing.id) : null;
    if (!detail) throw new Error("Abastecimento indisponível");
    return detail;
  }, showModal && editing !== null);

  const vehicleById = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);
  const resolveVehicleName = useCallback(
    (id: string) => {
      const vehicle = vehicleById.get(id);
      return vehicle ? `${vehicle.plate} ${vehicle.model}` : undefined;
    },
    [vehicleById],
  );

  function openCreate() {
    setSavedNotice(null);
    setEditing(null);
    setModalScope(scope);
    setModalOpen(true);
  }

  function openEdit(log: FuelLog) {
    setSavedNotice(null);
    setEditing(log);
    setModalScope(scope);
    setEditRevision((revision) => revision + 1);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  async function toggleActive(log: FuelLog) {
    setBusyId(log.id);
    setActionError(null);
    try {
      const saved = await updateFuelLog(context, log.id, { isActive: !log.isActive });
      if (saved) applySaved(saved);
      await refresh();
    } catch (cause) {
      setActionError(withdrawnExpenseMessage(cause, `Não foi possível ${log.isActive ? "desativar" : "reativar"} o lançamento. Tente novamente.`));
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<FuelLog>[] = [
    {
      key: "fueledAt",
      header: "Data",
      width: "18%",
      sortable: true,
      tabular: true,
      sortValue: (log) => log.fueledAt,
      // Só a data na linha; a hora está no detalhe (e no passar do mouse).
      render: (log) => formatFuelDate(log.fueledAt).slice(0, 10),
    },
    {
      key: "vehicle",
      header: "Viatura",
      width: "19%",
      sortable: true,
      sortValue: (log) => vehicleById.get(log.vehicleId)?.plate ?? "",
      render: (log) => {
        const vehicle = vehicleById.get(log.vehicleId);
        if (!vehicle) return <span style={mutedStyle}>—</span>;
        return (
          <span>
            <strong>{vehicle.plate}</strong>
            {vehicle.model ? <span style={mutedStyle}> {vehicle.model}</span> : null}
          </span>
        );
      },
    },
    {
      key: "fuelType",
      header: "Combustível",
      width: "17%",
      sortable: true,
      sortValue: (log) => getFuelTypeLabel(log.fuelType),
      render: (log) => getFuelTypeLabel(log.fuelType),
    },
    {
      key: "stationType",
      header: "Posto",
      width: "17%",
      sortable: true,
      sortValue: (log) => getStationTypeLabel(log.stationType),
      render: (log) => (
        <StatusPill
          sm
          label={getStationTypeLabel(log.stationType)}
          bg={log.stationType === "internal" ? "var(--surface-panel-muted)" : "var(--ps-superficie-2)"}
          fg={log.stationType === "internal" ? "var(--color-status-info)" : "var(--ps-texto-mudo)"}
        />
      ),
    },
    {
      key: "liters",
      header: "Litros",
      width: "13%",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (log) => log.liters,
      render: (log) => formatLiters(log.liters),
    },
    {
      key: "totalValue",
      header: "Valor",
      width: "16%",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (log) => log.totalValue,
      render: (log) => formatBRL(log.totalValue),
    },
  ];

  const denseFilter = useCallback(
    (rows: readonly FuelLog[], base: { search: string; isActive: FuelLogsStatusFilter }) =>
      filterFuelLogs(rows, { ...base, vehicleId: vehicleFilter, from: fromFilter, to: toFilter, resolveVehicleName }),
    [vehicleFilter, fromFilter, toFilter, resolveVehicleName],
  );

  // O filtro de cartão ou de barra só recorta a lista carregada: não vai à consulta nem ao endereço.
  const listItems = useMemo(
    () =>
      (recordFilter ? linked.data ? [linked.data] : [] : items).filter((log) => {
        if (unpricedOnly && !unpricedSet.has(log.id)) return false;
        if (!listFilter) return true;
        if (listFilter.kind === "liters") return log.liters > 0;
        if (listFilter.kind === "value") return log.totalValue > 0;
        if (listFilter.kind === "efficiency") return hasEfficiency(log);
        if (listFilter.kind === "fuel") return log.fuelType === listFilter.key;
        return listFilter.kind === "vehicle" && (vehicleById.has(log.vehicleId) ? log.vehicleId : UNKNOWN_VEHICLE) === listFilter.key;
      }),
    [items, listFilter, linked.data, recordFilter, unpricedOnly, unpricedSet, vehicleById],
  );

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<FuelLog>({ items: listItems, columns, filter: denseFilter, defaultSort: { key: "fueledAt", dir: "desc" } });
  const searchStatus = dense.status;
  const openPaletteRecord = useCallback((id: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const key of ["vehicle", "from", "to", "pricing", DENSE_LIST_PARAM.search, DENSE_LIST_PARAM.status, DENSE_LIST_PARAM.page]) {
        next.delete(key);
      }
      next.set("record", id);
      return next;
    }, { replace: true });
    setListFilter(null);
    setExpandedId(id);
  }, [setSearchParams]);

  // A resposta do servidor cobre também viaturas que não vieram na página do cadastro.
  const paletteSource = useCallback(
    async (search: string) => {
      const local = denseFilter(items, { search, isActive: searchStatus });
      const response = await listFuelLogsFromApi(context, { search, isActive: searchStatus, limit: 8 });
      const remote = response.source === "api" ? response.items : [];
      const seen = new Set<string>();
      const merged: FuelLog[] = [];
      for (const log of [...remote, ...local]) {
        if (seen.has(log.id)) continue;
        seen.add(log.id);
        merged.push(log);
      }
      return merged.slice(0, 8).map((log) => ({
        id: log.id,
        label: `${resolveVehicleName(log.vehicleId) ?? "Viatura"} · ${formatFuelDate(log.fueledAt)}`,
        open: () => openPaletteRecord(log.id),
      }));
    },
    [context, denseFilter, items, openPaletteRecord, resolveVehicleName, searchStatus],
  );
  usePaletteSource(source === "api" && can("fuel_logs:read") && can("screen:fleet.fuel") ? paletteSource : null);

  // Totais da janela filtrada (viatura/período/busca/situação): os cartões e os gráficos não mudam com o filtro deles.
  const totalsBase = useMemo(
    () => denseFilter(items, { search: dense.search, isActive: dense.status }),
    [denseFilter, items, dense.search, dense.status],
  );
  const totals = useMemo(() => computeFuelTotals(totalsBase), [totalsBase]);

  // Gráficos: a mesma soma dos cartões, aplicada a cada grupo do que já está carregado.
  function groupBy(keyOf: (log: FuelLog) => string) {
    const groups = new Map<string, FuelLog[]>();
    for (const log of totalsBase) {
      const key = keyOf(log);
      groups.set(key, [...(groups.get(key) ?? []), log]);
    }
    return [...groups].map(([key, logs]) => ({ key, totals: computeFuelTotals(logs) }));
  }

  const valueByVehicle = groupBy((log) => (vehicleById.has(log.vehicleId) ? log.vehicleId : UNKNOWN_VEHICLE)).sort(
    (a, b) => b.totals.totalValue - a.totals.totalValue,
  );
  const litersByFuel = groupBy((log) => log.fuelType).sort((a, b) => b.totals.totalLiters - a.totals.totalLiters);

  function vehicleLabel(key: string): string {
    return vehicleById.get(key)?.plate ?? "Viatura não identificada";
  }

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  function toggleGroup(kind: "vehicle" | "fuel", key: string) {
    applyFilter(listFilter?.kind === kind && listFilter.key === key ? null : { kind, key });
  }

  function filterText(filter: ListFilter): string {
    if (filter.kind === "vehicle") return vehicleLabel(filter.key);
    if (filter.kind === "fuel") return getFuelTypeLabel(filter.key);
    return { liters: "Com litros na soma", value: "Com valor na soma", efficiency: "Com consumo calculado" }[filter.kind];
  }

  const kpiCards = [
    { kind: null, label: "Lançamentos na janela", hint: "após os filtros", icon: Fuel, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", value: totals.count.toLocaleString("pt-BR") },
    { kind: "liters", label: "Total de litros", hint: "soma da janela", icon: Droplets, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", value: formatLiters(totals.totalLiters) },
    { kind: "value", label: "Total em R$", hint: "gasto na janela", icon: Receipt, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)", value: formatBRL(totals.totalValue) },
    {
      kind: "efficiency",
      label: "km/L médio da frota",
      hint: totals.vehiclesWithEfficiency > 0 ? `${totals.vehiclesWithEfficiency} viatura(s) com consumo derivado` : "Sem consumo derivado na janela",
      icon: Gauge,
      iconBg: "var(--ps-aviso-fundo)",
      iconColor: "var(--ps-aviso)",
      value: formatKmPerLiter(totals.fleetKmPerL),
    },
  ] as const;

  const header = (
    <PageHeader
      kicker="Frota"
      title="Abastecimento"
      subtitle="Lançamentos de combustível por viatura e período, com consumo (km/L) derivado entre abastecimentos."
      actions={
        canRead ? (
          <>
            <button type="button" className={advancedFilterCount ? "pat-btn pat-btn--engaged" : "pat-btn"}
              aria-expanded={filtersOpen} aria-controls="fuel-advanced-filters" onClick={() => setFiltersOpen((open) => !open)}>
              <SlidersHorizontal size={15} aria-hidden /> Filtrar
              {advancedFilterCount ? <span className="pat-btn__count" aria-label={`${advancedFilterCount} filtros ativos`}>{advancedFilterCount}</span> : null}
            </button>
            {can("financial_titles:create") ? (
              <ReviewOldExpenses
                source="fuel-logs"
                operations={fuelReviewOperations}
                context={context}
                labelFor={(id) => {
                  const log = items.find((entry) => entry.id === id);
                  return log ? resolveVehicleName(log.vehicleId) : undefined;
                }}
                onLaunched={() => void refresh()}
              />
            ) : null}
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Novo lançamento
              </button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos abastecimentos. Peça ao administrador da organização." />
      </section>
    );
  }

  const narrowed = Boolean(listFilter || dense.hasActiveFilters || vehicleFilter || fromFilter || toFilter || recordFilter || unpricedOnly);

  return (
    <section className="page-stack work-orders-page">
      {header}

      {stale && good ? <StaleDataBanner lastUpdatedAt={good.at} onRetry={() => void refresh()} /> : null}

      {savedNotice ? (
        <Alert title="Conta gerada">
          {savedNotice}
        </Alert>
      ) : null}

      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div id="fuel-advanced-filters" hidden={!filtersOpen}>
        <Card title="Filtros de abastecimento" action={advancedFilterCount ? <Button variant="secondary" size="sm" onClick={clearAdvancedFilters}>Limpar filtros</Button> : undefined}>
          <div style={filterRowStyle}>
            <div style={filterFieldStyle}>
              <Select label="Viatura" value={vehicleFilter} onChange={(event) => setExtraParam("vehicle", event.target.value)}>
                <option value="">Todas as viaturas</option>
                {vehicles.map((vehicle) => (
                  <option key={vehicle.id} value={vehicle.id}>
                    {vehicle.plate}
                    {vehicle.model ? ` — ${vehicle.model}` : ""}
                  </option>
                ))}
              </Select>
            </div>
            <div style={filterFieldStyle}>
              <Input label="De" type="date" value={fromFilter} max={toFilter || undefined} onChange={(event) => setExtraParam("from", event.target.value)} />
            </div>
            <div style={filterFieldStyle}>
              <Input label="Até" type="date" value={toFilter} min={fromFilter || undefined} onChange={(event) => setExtraParam("to", event.target.value)} />
            </div>
          </div>
        </Card>
      </div>

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = card.kind === null ? listFilter === null : listFilter?.kind === card.kind;
          const marked = pressed && card.kind !== null;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={<span style={{ fontSize: "clamp(var(--text-lg), 2vw, 1em)", overflowWrap: "anywhere" }}>{noData ? "—" : card.value}</span>}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(card.kind === null || listFilter?.kind === card.kind ? null : { kind: card.kind })}
            />
          );
        })}
      </div>

      {totalsBase.length > 0 ? (
        <div style={chartRowStyle}>
          <div style={chartStyle}>
            <Card title="Valor por viatura">
              <ProportionBars
                ariaLabel="Valor por viatura"
                pressedKey={listFilter?.kind === "vehicle" ? listFilter.key : null}
                onSelect={(key) => toggleGroup("vehicle", key)}
                items={valueByVehicle.map((group) => ({
                  key: group.key,
                  label: vehicleLabel(group.key),
                  value: group.totals.totalValue,
                  displayValue: formatBRL(group.totals.totalValue),
                  color: "var(--color-status-info)",
                }))}
              />
            </Card>
          </div>
          <div style={chartStyle}>
            <Card title="Litros por combustível">
              <ProportionBars
                ariaLabel="Litros por combustível"
                pressedKey={listFilter?.kind === "fuel" ? listFilter.key : null}
                onSelect={(key) => toggleGroup("fuel", key)}
                items={litersByFuel.map((group) => ({
                  key: group.key,
                  label: getFuelTypeLabel(group.key),
                  value: group.totals.totalLiters,
                  displayValue: formatLiters(group.totals.totalLiters),
                  color: "var(--color-status-info)",
                }))}
              />
            </Card>
          </div>
        </div>
      ) : null}

      <FilterChip label={dense.search || null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FleetConsumptionPanel from={fromFilter || undefined} to={toFilter || undefined}
        showUnpriced={unpricedOnly} onUnpriced={onUnpriced}
        onVehicle={(id) => setExtraParam("vehicle", id === vehicleFilter ? "" : id)}
        onFuel={() => { setExtraParam("vehicle", ""); applyFilter(null); }} />
      <FilterChip label={unpricedOnly ? "Sem preço" : recordFilter ? "Lançamento vinculado" : null}
        onClear={() => {
          const next = new URLSearchParams(searchParams);
          for (const key of ["pricing", "record", "page"]) next.delete(key);
          setSearchParams(next, { replace: true });
        }} />

      <FilterChip label={listFilter ? filterText(listFilter) : null} onClear={() => applyFilter(null)} />

      <Card
        title="Abastecimentos"
        action={
          <span style={countStyle}>
            {dense.total} {dense.total === 1 ? "registro" : "registros"}
            {truncated ? ` · nos primeiros ${items.length} de ${total}` : ""}
          </span>
        }
      >
        <div className="pat-os-tabs" role="tablist" aria-label="Filtrar abastecimentos por situação">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={dense.status === tab.value}
              className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              onClick={() => {
                setExpandedId(null);
                dense.setStatus(tab.value);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {recordFilter && linked.status === "loading" ? <Skeleton lines={3} /> : null}
        {recordFilter && linked.status === "error" ? <StatePanel embedded tone="error" title="Não foi possível consultar o lançamento" detail="Confira o lançamento ou tente de novo."
          actions={<StatePanelAction label="Tentar novamente" onClick={() => void linked.refresh()} />} /> : null}
        {loading && items.length === 0 && !recordFilter ? <Skeleton lines={5} /> : null}

        {!loading && loadError ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os abastecimentos"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !loadError && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={narrowed ? "Nenhum abastecimento neste filtro" : "Nenhum abastecimento registrado"}
            detail={narrowed ? "Ajuste a busca, a viatura ou o período para encontrar lançamentos." : "Registre o primeiro abastecimento para acompanhar consumo e custos da frota."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(log) => log.id}
              columns={tight ? columns.filter((column) => !["fuelType", "stationType"].includes(column.key)) : columns}
              cellTitle={(log, key) => {
                if (key === "fueledAt") return formatFuelDate(log.fueledAt);
                const vehicle = vehicleById.get(log.vehicleId);
                return key === "vehicle" && vehicle ? `${vehicle.plate} ${vehicle.model}` : undefined;
              }}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(log) => setExpandedId((current) => (current === log.id ? null : log.id))}
              expandedKey={expandedId}
              renderDetail={(log) => (
                <FuelLogDetail
                  log={log}
                  vehicle={vehicleById.get(log.vehicleId)}
                  canUpdate={canUpdate}
                  busy={busyId === log.id}
                  onEdit={() => openEdit(log)}
                  onToggle={() => void toggleActive(log)}
                />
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

      {showModal && editing && !editRead.data ? (
        <Modal title="Editar abastecimento" open onClose={closeModal}>
          {editRead.status === "loading" ? <Skeleton lines={4} /> : editRead.status === "forbidden" ? (
            <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar este abastecimento." />
          ) : (
            <StatePanel tone="error" title="Não foi possível consultar o abastecimento" detail="Tente carregar os dados de novo para editar."
              actions={<StatePanelAction label="Tentar novamente" onClick={() => void editRead.refresh()} />} />
          )}
        </Modal>
      ) : showModal ? (
        <FuelLogFormModal
          key={`${scope}|${editing?.id ?? "new"}`}
          log={editing ? editRead.data : null}
          vehicles={vehicles}
          context={context}
          canReadUsers={permissions.includes("users.read")}
          canReadInventory={can("inventory_items:read")}
          canSettleNow={Boolean(activeContext?.enabledModules?.includes("finance") && can("financial_entries:create"))}
          canReadFinancialAccounts={can("financial_accounts:read")}
          currentUser={session?.user}
          canReadPayable={can("financial_titles:read")}
          onClose={closeModal}
          onSaved={(saved, notice) => {
            setSavedNotice(notice ?? null);
            if (saved) applySaved(saved);
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function FuelLogDetail({
  log,
  vehicle,
  canUpdate,
  busy,
  onEdit,
  onToggle,
}: {
  readonly log: FuelLog;
  readonly vehicle: Vehicle | undefined;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onToggle: () => void;
}) {
  // Referência humana (placa · data) para o leitor de tela.
  const ref = vehicle ? `${vehicle.plate} · ${formatFuelDate(log.fueledAt)}` : formatFuelDate(log.fueledAt);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Data e hora">{formatFuelDate(log.fueledAt)}</DetailProp>
          <DetailProp label="Viatura">
            {vehicle ? (
              <Link to="/cadastros/viaturas" aria-label={`Ver viatura ${vehicle.plate} em Cadastros`}>
                <strong>{vehicle.plate}</strong> {vehicle.model}
              </Link>
            ) : (
              "—"
            )}
          </DetailProp>
          <DetailProp label="Combustível">{getFuelTypeLabel(log.fuelType)}</DetailProp>
          <DetailProp label="Litros">{formatLiters(log.liters)}</DetailProp>
          <DetailProp label="Valor total">{formatBRL(log.totalValue)}</DetailProp>
          <DetailProp label="Posto">{getStationTypeLabel(log.stationType)}</DetailProp>
          <DetailProp label="Identificação do posto">{log.station ?? "—"}</DetailProp>
          <DetailProp label="Fornecedor">{log.supplierName ?? "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Odômetro">{formatOdometer(log.odometer)}</DetailProp>
          <DetailProp label="Distância percorrida">{formatOdometer(log.distanceKm)}</DetailProp>
          <DetailProp label="Consumo (km/L)">{formatKmPerLiter(log.kmPerLiter)}</DetailProp>
          <DetailProp label="Situação"><Chip tone={getFuelStatusTone(log.isActive)}>{getFuelStatusLabel(log.isActive)}</Chip></DetailProp>
          <DetailProp label="Observação">{log.notes ?? "—"}</DetailProp>
          <DetailProp label="Registrado em">{formatFuelDate(log.createdAt)}</DetailProp>
          <DetailProp label="Atualizado em">{formatFuelDate(log.updatedAt)}</DetailProp>
        </div>
      </div>
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar lançamento ${ref}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
          <Button
            type="button"
            size="sm"
            variant={log.isActive ? "danger" : "secondary"}
            disabled={busy}
            aria-label={`${log.isActive ? "Desativar" : "Reativar"} lançamento ${ref}`}
            onClick={onToggle}
          >
            {log.isActive ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
            {log.isActive ? "Desativar" : "Reativar"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default AbastecimentoPage;
