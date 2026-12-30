import { Ban, CheckCircle2, MapPinOff, Pencil, Plus, RotateCcw, Tags } from "lucide-react";
import type { CSSProperties } from "react";
import { useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";

import type { DenseColumn } from "../../../../components/dense-list";
import { useDenseListPalette } from "../../../../components/dense-list/useDenseListPalette";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import { VehicleFormModal } from "../components/VehicleFormModal";
import {
  describeVehicleError,
  filterVehicles,
  formatVehicleDate,
  formatVehicleYear,
  getVehicleOperationalStatusLabel,
  getVehicleStatusLabel,
  getVehicleStatusTone,
} from "../vehicles.adapter";
import { updateVehicle } from "../vehicles.service";
import type { Vehicle, VehiclesFilters, VehiclesStatusFilter } from "../vehicles.types";
import { useVehicles } from "../useVehicles";

// Lista de "Viaturas" (cadastro) — ligada ao endpoint real /api/v1/vehicles.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STABLE_YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STATUS_TABS: readonly { value: VehiclesStatusFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "active", label: "Ativas" },
  { value: "inactive", label: "Inativas" },
];

// Filtro ligado por um indicador ou por uma barra do gráfico: um de cada vez, com o mesmo chip.
type ListFilter = { readonly kind: "active" | "inactive" | "no-yard" | "no-type" } | { readonly kind: "yard"; readonly key: string };

const NO_YARD = "sem-patio";
const UNKNOWN_YARD = "nao-identificado";
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
// O indicador ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

export function ViaturasPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items: fetched, pagination: fetchedPagination, source, loading, error, refresh } = useVehicles(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const yards = useYards(STABLE_YARD_FILTERS);
  const yardNames = useMemo(() => new Map(yards.items.map((yard) => [yard.id, yard.name])), [yards.items]);
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização (a falha devolve lista vazia).
  const failed = source === "fallback";
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const seen = useRef<readonly Vehicle[] | null>(null);
  const lastGood = useRef<{ scope: string; items: readonly Vehicle[]; total: number; at: string } | null>(null);
  if (!failed && !loading && seen.current !== fetched) {
    seen.current = fetched;
    lastGood.current = { scope, items: fetched, total: fetchedPagination.total, at: new Date().toISOString() };
  }
  const kept = failed && lastGood.current?.scope === scope && lastGood.current.items.length > 0 ? lastGood.current : null;
  const items = kept ? kept.items : fetched;
  const total = kept ? kept.total : fetchedPagination.total;
  // Sem dado (erro ou primeira carga) o indicador mostra "—", nunca um zero fingido.
  const noData = (failed || loading) && items.length === 0;
  const truncated = total > items.length;

  const canRead = can("vehicles:read");
  const canCreate = can("vehicles:create");
  const canUpdate = can("vehicles:update");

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

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(vehicle: Vehicle) {
    setEditing(vehicle);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  async function toggleActive(vehicle: Vehicle) {
    setBusyId(vehicle.id);
    setActionError(null);
    try {
      await updateVehicle(context, vehicle.id, { isActive: !vehicle.isActive });
      await refresh();
    } catch (error) {
      setActionError(`Não foi possível ${vehicle.isActive ? "desativar" : "reativar"} a viatura ${vehicle.plate}. ${describeVehicleError(error)}`);
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<Vehicle>[] = [
    { key: "plate", header: "Placa", sortable: true, sortValue: (vehicle) => vehicle.plate, render: (vehicle) => <strong>{vehicle.plate}</strong> },
    { key: "model", header: "Modelo", sortable: true, sortValue: (vehicle) => vehicle.model, render: (vehicle) => vehicle.model },
    {
      key: "baseYard",
      header: "Pátio de base",
      sortable: true,
      sortValue: (vehicle) => (vehicle.baseYardId ? yardNames.get(vehicle.baseYardId) : undefined),
      render: (vehicle) => (vehicle.baseYardId ? (yardNames.get(vehicle.baseYardId) ?? "—") : "—"),
    },
    { key: "type", header: "Tipo", sortable: true, sortValue: (vehicle) => vehicle.type, render: (vehicle) => vehicle.type ?? "—" },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      sortValue: (vehicle) => getVehicleStatusLabel(vehicle.isActive),
      render: (vehicle) =>
        vehicle.isActive ? (
          <StatusPill sm label={getVehicleStatusLabel(true)} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
        ) : (
          <StatusPill sm label={getVehicleStatusLabel(false)} bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
        ),
    },
  ];

  const baseItems = useMemo(
    () =>
      items.filter((vehicle) => {
        if (!listFilter) return true;
        if (listFilter.kind === "active") return vehicle.isActive;
        if (listFilter.kind === "inactive") return !vehicle.isActive;
        if (listFilter.kind === "no-yard") return !vehicle.baseYardId;
        if (listFilter.kind === "no-type") return !vehicle.type;
        return listFilter.kind === "yard" && yardKey(vehicle) === listFilter.key;
      }),
    // `yardKey` só depende dos nomes dos pátios.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, listFilter, yardNames],
  );

  const dense = useDenseList<Vehicle>({ items: baseItems, columns, filter: filterVehicles, defaultSort: { key: "plate", dir: "asc" } });
  useDenseListPalette(canRead && !failed, dense, vehicle => vehicle.plate, vehicle => setExpandedId(vehicle.id));

  function yardKey(vehicle: Vehicle): string {
    if (!vehicle.baseYardId) return NO_YARD;
    return yardNames.has(vehicle.baseYardId) ? vehicle.baseYardId : UNKNOWN_YARD;
  }

  function yardLabel(key: string): string {
    if (key === NO_YARD) return "Sem pátio de base";
    return yardNames.get(key) ?? "Pátio não identificado";
  }

  const yardCounts = new Map<string, number>();
  for (const vehicle of items) yardCounts.set(yardKey(vehicle), (yardCounts.get(yardKey(vehicle)) ?? 0) + 1);

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  function toggleKpi(kind: "active" | "inactive" | "no-yard" | "no-type") {
    applyFilter(listFilter?.kind === kind ? null : { kind });
  }

  const kpiCards = [
    { kind: "active", label: "Ativas", hint: "em uso no cadastro", icon: CheckCircle2, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)", value: items.filter((vehicle) => vehicle.isActive).length },
    { kind: "inactive", label: "Inativas", hint: "desativadas", icon: Ban, iconBg: "var(--ps-superficie-2)", iconColor: "var(--text-secondary)", value: items.filter((vehicle) => !vehicle.isActive).length },
    { kind: "no-yard", label: "Sem pátio de base", hint: "falta escolher o pátio", icon: MapPinOff, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)", value: items.filter((vehicle) => !vehicle.baseYardId).length },
    { kind: "no-type", label: "Sem tipo", hint: "tipo não informado", icon: Tags, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", value: items.filter((vehicle) => !vehicle.type).length },
  ] as const;

  const filterLabel = !listFilter ? null : listFilter.kind === "yard" ? yardLabel(listFilter.key) : (kpiCards.find((card) => card.kind === listFilter.kind)?.label ?? null);

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Viaturas"
      subtitle="Cadastro central da frota da organização — placa, modelo, tipo e situação operacional."
      actions={
        canRead ? (
          <>
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Nova viatura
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
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de viaturas. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = listFilter?.kind === card.kind;
          return (
            <KpiStatCard
              key={card.kind}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : card.value}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={pressed}
              border={pressed ? PRESSED_BORDER : undefined}
              tag={pressed ? PRESSED_TAG : undefined}
              onClick={() => toggleKpi(card.kind)}
            />
          );
        })}
      </div>

      {items.length > 0 ? (
        <Card title="Viaturas por pátio de base">
          {yards.source === "fallback" ? (
            <p role="status" style={mutedStyle}>Não foi possível carregar os pátios; o gráfico por pátio fica indisponível.</p>
          ) : yards.loading ? (
            <Skeleton lines={3} />
          ) : (
            <ProportionBars
              ariaLabel="Viaturas por pátio de base"
              pressedKey={listFilter?.kind === "yard" ? listFilter.key : null}
              onSelect={(key) => applyFilter(listFilter?.kind === "yard" && listFilter.key === key ? null : { kind: "yard", key })}
              items={[...yardCounts]
                .sort((a, b) => b[1] - a[1])
                .map(([key, count]) => ({ key, label: yardLabel(key), value: count, displayValue: String(count), color: "var(--color-status-info)" }))}
            />
          )}
        </Card>
      ) : null}

      <FilterChip label={dense.search || null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />

      <Card
        title="Viaturas cadastradas"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {truncated ? ` · nos primeiros ${items.length} de ${total}` : ""}
          </span>
        }
      >
        <div className="pat-os-tabs" role="tablist" aria-label="Filtrar viaturas por situação">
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

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && failed && items.length === 0 ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as viaturas"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !failed && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={listFilter || dense.hasActiveFilters ? "Nenhuma viatura neste filtro" : "Nenhuma viatura cadastrada"}
            detail={listFilter || dense.hasActiveFilters ? "Tire o filtro ou ajuste a busca para ver outras viaturas." : "Cadastre a primeira viatura para começar a operar."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(vehicle) => vehicle.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(vehicle) => setExpandedId((current) => (current === vehicle.id ? null : vehicle.id))}
              expandedKey={expandedId}
              renderDetail={(vehicle) => (
                <VehicleDetail
                  vehicle={vehicle}
                  yardName={vehicle.baseYardId ? (yardNames.get(vehicle.baseYardId) ?? "—") : "—"}
                  canUpdate={canUpdate}
                  busy={busyId === vehicle.id}
                  onEdit={() => openEdit(vehicle)}
                  onToggle={() => void toggleActive(vehicle)}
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

      {modalOpen ? (
        <VehicleFormModal
          key={editing?.id ?? "new"}
          vehicle={editing}
          context={context}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function VehicleDetail({
  vehicle,
  yardName,
  canUpdate,
  busy,
  onEdit,
  onToggle,
}: {
  readonly vehicle: Vehicle;
  readonly yardName: string;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onToggle: () => void;
}) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Placa"><strong>{vehicle.plate}</strong></DetailProp>
          <DetailProp label="Modelo">{vehicle.model}</DetailProp>
          <DetailProp label="Pátio de base">{yardName}</DetailProp>
          <DetailProp label="Tipo">{vehicle.type ?? "—"}</DetailProp>
          <DetailProp label="Ano">{formatVehicleYear(vehicle.year)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação"><Chip tone={getVehicleStatusTone(vehicle.isActive)}>{getVehicleStatusLabel(vehicle.isActive)}</Chip></DetailProp>
          <DetailProp label="Estado operacional">{getVehicleOperationalStatusLabel(vehicle.status)}</DetailProp>
          <DetailProp label="Observações">{vehicle.notes ?? "—"}</DetailProp>
          <DetailProp label="Cadastrada em">{formatVehicleDate(vehicle.createdAt)}</DetailProp>
          <DetailProp label="Atualizada em">{formatVehicleDate(vehicle.updatedAt)}</DetailProp>
        </div>
      </div>
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar ${vehicle.plate}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
          <Button
            type="button"
            size="sm"
            variant={vehicle.isActive ? "danger" : "secondary"}
            disabled={busy}
            aria-label={vehicle.isActive ? `Desativar ${vehicle.plate}` : `Reativar ${vehicle.plate}`}
            onClick={onToggle}
          >
            {vehicle.isActive ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
            {vehicle.isActive ? "Desativar" : "Reativar"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default ViaturasPage;
