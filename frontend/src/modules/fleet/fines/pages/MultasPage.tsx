import { AlarmClock, Ban, ChevronDown, ListChecks, Pencil, Plus, Receipt, RotateCcw } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { listOperatorProfilesFromApi } from "../../../registry/operator-profiles/operator-profiles.service";
import type { OperatorProfileItem } from "../../../registry/operator-profiles/operator-profiles.types";
import { listTenantUsers } from "../../../registry/teams/teams.service";
import type { TenantUser } from "../../../registry/teams/teams.types";
import { useVehicles } from "../../../registry/vehicles/useVehicles";
import type { Vehicle, VehiclesFilters } from "../../../registry/vehicles/vehicles.types";
import { ReviewOldExpenses } from "../../shared/ReviewOldExpenses";
import { finesReviewOperations } from "../../shared/old-expenses-review.service";
import { FineFormModal } from "../components/FineFormModal";
import {
  computeFinesTotals,
  filterFines,
  formatDeadline,
  formatFineDate,
  formatPontos,
  formatValor,
  getFineDispositionLabel,
  getFineDispositionTone,
  getFineStatusLabel,
  getFineStatusTone,
  getValidFineTransitions,
  interpretFineSubmitError,
  isFineStatus,
  resolveFineDisposition,
  DUE_SOON_DAYS,
  FINE_STATUS_OPTIONS,
} from "../fines.adapter";
import type { FineTransition } from "../fines.adapter";
import { listFinesFromApi, updateFine } from "../fines.service";
import type { Fine, FinesFilters, FinesStatusFilter } from "../fines.types";
import { useFines } from "../useFines";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";

// F3 Multas — lista densa ligada ao endpoint real /api/v1/fines.
// A busca por placa/condutor vai ao servidor; os controles locais refinam a janela retornada e avisam o corte.
const STABLE_FILTERS: FinesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_VEHICLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Papéis que autorizam o cancelamento de multas (backend é a autoridade final — 403 cancel_requires_admin).
const ADMIN_ROLES = ["Super Admin", "Administrador"] as const;

const STATUS_TABS: readonly { value: FinesStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const DUE_SOON_LABEL = `A vencer (≤${DUE_SOON_DAYS} dias)`;
const NO_AGENCY = "sem-orgao";
const MAX_BARS = 8;
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 300px", minWidth: 0 };
const tabsRowStyle: CSSProperties = { marginBottom: "var(--space-10)" };
const wrapTabsStyle: CSSProperties = { flexWrap: "wrap" };
const filterGroupStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap", marginLeft: "auto" };
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between", marginBottom: "var(--space-10)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const descriptionStyle: CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const tabularStyle: CSSProperties = { fontVariantNumeric: "tabular-nums" };
const deadlineWrapStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-2)" };
const menuWrapStyle: CSSProperties = { position: "relative", display: "inline-block" };
const menuOverlayStyle: CSSProperties = { position: "fixed", inset: 0, zIndex: 40, background: "transparent", border: "none", cursor: "default" };
const menuPanelStyle: CSSProperties = {
  position: "absolute",
  top: "calc(100% + 4px)",
  right: 0,
  zIndex: 41,
  minWidth: 200,
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-4)",
  padding: "var(--space-6)",
  background: "var(--surface-panel)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-6)",
  boxShadow: "var(--shadow-overlay)",
};
const menuItemStyle: CSSProperties = {
  textAlign: "left",
  padding: "var(--space-6) var(--space-8)",
  borderRadius: "var(--radius-4)",
  border: "none",
  background: "transparent",
  color: "var(--text-primary)",
  font: "inherit",
  cursor: "pointer",
};

// O mesmo órgão digitado com caixa ou espaço diferentes é um grupo só.
function agencyKey(fine: Fine): string {
  return fine.orgao.trim().toLocaleLowerCase("pt-BR") || NO_AGENCY;
}

// O prazo mais próximo entre recurso e pagamento: é o que a lista mostra; os dois estão no detalhe.
function firstDeadline(fine: Fine): string | null {
  const dates = [fine.prazoRecurso, fine.prazoPagamento].filter((iso): iso is string => iso !== null && !Number.isNaN(Date.parse(iso)));
  return dates.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}

// Tela estreita (mesmo corte do Caixa): a data da infração fica só no detalhe, para o nº do auto caber na linha.
const NARROW = "(max-width: 1180px)";

export function MultasPage() {
  const narrow = useNarrowScreen(NARROW);
  // CA-I: abaixo de 800 px, Viatura e Valor ficam só no detalhe.
  const tight = useNarrowScreen("(max-width: 800px)");
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, roles } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const serverSearch = searchParams.get("q")?.trim() ?? "";
  const apiFilters = useMemo(() => ({ ...STABLE_FILTERS, search: serverSearch }), [serverSearch]);
  const { items: fetched, pagination, source, refused, loading, error, refresh } = useFines(apiFilters);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const { items: vehicles } = useVehicles(STABLE_VEHICLE_FILTERS);

  const [drivers, setDrivers] = useState<TenantUser[]>([]);
  const [operatorProfiles, setOperatorProfiles] = useState<OperatorProfileItem[]>([]);
  const [editing, setEditing] = useState<Fine | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização (a falha devolve lista vazia).
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${serverSearch}`;
  const { rows: items, total, kept, unavailable, applySaved } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope });
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;
  const windowNote = truncated ? `nos primeiros ${items.length} de ${total}` : null;

  // O servidor recusou a leitura: nada do que estava na tela fica, nem reabre sozinho se o acesso voltar.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
    setActionError(null);
  }, [refused]);

  const canRead = can("fines:read") && !refused;
  const canCreate = can("fines:create");
  const canUpdate = can("fines:update");
  const isAdmin = useMemo(() => roles.some((role) => (ADMIN_ROLES as readonly string[]).includes(role)), [roles]);

  // "Agora" estável por montagem — coloração de prazo determinística durante a sessão da tela.
  const now = useMemo(() => new Date(), []);

  // Filtros da tela guardados no endereço, preservando os parâmetros da lista.
  const situacaoParam = searchParams.get("situacao");
  const statusFilter = isFineStatus(situacaoParam) ? situacaoParam : undefined;
  const vehicleFilter = searchParams.get("vehicle") ?? "";
  const dueSoonActive = searchParams.get("prazo") === "7d";
  const withValueActive = searchParams.get("valor") === "com";
  const agencyFilter = searchParams.get("orgao") ?? "";

  function setParams(values: Readonly<Record<string, string>>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete("page"); // troca de filtro volta para a primeira página
    setSearchParams(next, { replace: true });
    setExpandedId(null);
  }

  // Cartão, barra e aba de situação ligam um filtro por vez; a busca, a viatura e Ativos/Inativos continuam valendo.
  function applyFilter(next: { readonly situacao?: Fine["status"]; readonly prazo?: "7d"; readonly valor?: "com"; readonly orgao?: string }) {
    setParams({ situacao: next.situacao ?? "", prazo: next.prazo ?? "", valor: next.valor ?? "", orgao: next.orgao ?? "" });
  }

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

  // Carrega os usuários da organização uma vez para popular o seletor de condutor e resolver nomes.
  useEffect(() => {
    if (!activeContext) return;
    let active = true;
    void listTenantUsers(context).then((loaded) => {
      if (active) setDrivers(loaded);
    });
    return () => {
      active = false;
    };
  }, [activeContext, context]);

  // Ω4C PR-07 — carrega os Profissionais ATIVOS para o select de condutor responsável e para resolver o
  // NOME na coluna (§2.8: o DTO da multa NÃO traz o nome; resolvemos aqui pela lista, nunca expondo CNH).
  useEffect(() => {
    if (!activeContext) return;
    let active = true;
    void listOperatorProfilesFromApi(context, { isActive: "active", limit: DENSE_LIST_FETCH_LIMIT }).then((loaded) => {
      if (active) setOperatorProfiles(loaded.items);
    });
    return () => {
      active = false;
    };
  }, [activeContext, context]);

  const vehicleById = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);
  const driverById = useMemo(() => new Map(drivers.map((driver) => [driver.id, driver.name])), [drivers]);
  const responsibleById = useMemo(
    () => new Map(operatorProfiles.map((profile) => [profile.id, profile.fullName?.trim() || null])),
    [operatorProfiles],
  );
  const resolveVehicleName = useCallback(
    (id: string) => {
      const vehicle = vehicleById.get(id);
      return vehicle ? `${vehicle.plate} ${vehicle.model}` : undefined;
    },
    [vehicleById],
  );
  const resolveDriverName = useCallback((id: string) => driverById.get(id), [driverById]);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(fine: Fine) {
    setEditing(fine);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  // Transição direta (PATCH status). Cancelar (admin) → 403 cancel_requires_admin vira Alerta.
  async function applyTransition(fine: Fine, transition: FineTransition) {
    setBusyId(fine.id);
    setActionError(null);
    try {
      applySaved((await updateFine(context, fine.id, { status: transition.to })) ?? undefined);
      await refresh();
    } catch (submitError) {
      const feedback = interpretFineSubmitError(submitError, "transition");
      setActionError(feedback.message);
    } finally {
      setBusyId(null);
    }
  }

  async function toggleActive(fine: Fine) {
    setBusyId(fine.id);
    setActionError(null);
    try {
      applySaved((await updateFine(context, fine.id, { isActive: !fine.isActive })) ?? undefined);
      await refresh();
    } catch {
      setActionError(`Não foi possível ${fine.isActive ? "desativar" : "reativar"} a multa. Tente novamente.`);
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<Fine>[] = [
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: 112,
      sortValue: (fine) => getFineStatusLabel(fine.status),
      render: (fine) => <Chip tone={getFineStatusTone(fine.status)}>{getFineStatusLabel(fine.status)}</Chip>,
    },
    {
      key: "numeroAuto",
      header: "Nº do auto",
      sortable: true,
      sortValue: (fine) => fine.numeroAuto,
      render: (fine) => <strong>{fine.numeroAuto}</strong>,
    },
    {
      key: "vehicle",
      header: "Viatura",
      sortable: true,
      width: 88,
      sortValue: (fine) => vehicleById.get(fine.vehicleId)?.plate ?? "",
      render: (fine) => vehicleById.get(fine.vehicleId)?.plate ?? "—",
    },
    {
      key: "dataInfracao",
      header: "Infração",
      sortable: true,
      tabular: true,
      width: 100,
      sortValue: (fine) => (fine.dataInfracao ? Date.parse(fine.dataInfracao) : null),
      render: (fine) => formatFineDate(fine.dataInfracao),
    },
    {
      key: "deadline",
      header: "Prazo",
      sortable: true,
      tabular: true,
      width: 136,
      sortValue: (fine) => {
        const deadline = firstDeadline(fine);
        return deadline ? Date.parse(deadline) : null;
      },
      render: (fine) => {
        const info = formatDeadline(firstDeadline(fine), fine.status, now);
        return info.tone === "default" ? info.date : <Chip tone={info.tone}>{info.label.replace("dia(s)", "d")}</Chip>;
      },
    },
    {
      key: "valor",
      header: "Valor",
      sortable: true,
      align: "right",
      tabular: true,
      width: 104,
      sortValue: (fine) => fine.valor,
      render: (fine) => formatValor(fine.valor),
    },
  ];

  // Texto inteiro ao passar o mouse na célula que corta; no prazo, as duas datas.
  function cellTitle(fine: Fine, key: string): string | undefined {
    if (key === "numeroAuto") return fine.numeroAuto;
    if (key === "vehicle") return resolveVehicleName(fine.vehicleId);
    if (key === "deadline") return `Recurso: ${formatFineDate(fine.prazoRecurso)} · Pagamento: ${formatFineDate(fine.prazoPagamento)}`;
    return undefined;
  }

  // O recorte da busca, da viatura e de Ativos/Inativos: é sobre ele que os cartões e os gráficos somam, então o número
  // do cartão é o das linhas que aparecem ao clicar nele.
  const scopedFilter = useCallback(
    (rows: readonly Fine[], base: { search: string; isActive: FinesStatusFilter }) =>
      filterFines(rows, { ...base, search: "", vehicleId: vehicleFilter || undefined, now, resolveVehicleName, resolveDriverName }),
    [vehicleFilter, now, resolveVehicleName, resolveDriverName],
  );

  const denseFilter = useCallback(
    (rows: readonly Fine[], base: { search: string; isActive: FinesStatusFilter }) =>
      filterFines(scopedFilter(rows, base), { search: "", isActive: "all", status: statusFilter, dueSoon: dueSoonActive, now }).filter(
        (fine) => (!withValueActive || fine.valor > 0) && (!agencyFilter || agencyKey(fine) === agencyFilter),
      ),
    [scopedFilter, statusFilter, dueSoonActive, withValueActive, agencyFilter, now],
  );

  const dense = useDenseList<Fine>({ items, columns, filter: denseFilter, defaultSort: { key: "dataInfracao", dir: "desc" } });
  const searchFines = useCallback(async (query: string) => {
    const search = query.trim();
    if (search.length < 2) return [];
    const result = await listFinesFromApi(context, { ...STABLE_FILTERS, search, limit: 8 });
    if (result.source === "fallback") throw new Error("Não foi possível consultar as multas.");
    if (result.pagination.total === 0) return [];
    return result.items.map((fine) => ({
      id: fine.id, label: `Multas · ${fine.numeroAuto}`,
      open: () => { dense.setSearch(search); setExpandedId(fine.id); },
    }));
  }, [context, dense.setSearch]);
  usePaletteSource(canRead ? searchFines : null);

  const scoped = useMemo(() => scopedFilter(items, { search: dense.search, isActive: dense.status }), [scopedFilter, items, dense.search, dense.status]);
  const totals = useMemo(() => computeFinesTotals(scoped, now), [scoped, now]);

  const byStatus = FINE_STATUS_OPTIONS.map((option) => ({ ...option, count: scoped.filter((fine) => fine.status === option.value).length })).filter(
    (option) => option.count > 0,
  );
  // A mesma soma do cartão "Valor total", aplicada a cada órgão.
  const byAgency = useMemo(() => {
    const groups = new Map<string, Fine[]>();
    for (const fine of scoped) groups.set(agencyKey(fine), [...(groups.get(agencyKey(fine)) ?? []), fine]);
    return [...groups]
      .map(([key, fines]) => ({ key, label: fines[0].orgao.trim() || "Órgão não informado", value: computeFinesTotals(fines, now).totalValor }))
      .sort((a, b) => b.value - a.value);
  }, [scoped, now]);

  const anyFilter = Boolean(statusFilter) || dueSoonActive || withValueActive || Boolean(agencyFilter);
  const narrowed = anyFilter || Boolean(vehicleFilter) || dense.hasActiveFilters;

  const filterLabel =
    [
      statusFilter ? getFineStatusLabel(statusFilter) : null,
      dueSoonActive ? DUE_SOON_LABEL : null,
      withValueActive ? "Com valor na soma" : null,
      agencyFilter ? byAgency.find((agency) => agency.key === agencyFilter)?.label ?? agencyFilter : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;

  const kpiCards = [
    {
      label: "Total de multas",
      hint: "todas as situações",
      value: totals.count.toLocaleString("pt-BR"),
      icon: ListChecks,
      iconBg: "var(--surface-panel-muted)",
      iconColor: "var(--color-status-info)",
      pressed: !anyFilter,
      onClick: () => applyFilter({}),
    },
    {
      label: "Valor total",
      hint: "soma das multas listadas",
      value: formatValor(totals.totalValor),
      icon: Receipt,
      iconBg: "var(--ps-ok-fundo)",
      iconColor: "var(--ps-ok)",
      pressed: withValueActive,
      onClick: () => applyFilter(withValueActive ? {} : { valor: "com" }),
    },
    {
      label: DUE_SOON_LABEL,
      hint: "recurso ou pagamento, já vencidos incluídos",
      value: totals.dueSoonCount.toLocaleString("pt-BR"),
      icon: AlarmClock,
      iconBg: "var(--ps-aviso-fundo)",
      iconColor: "var(--ps-aviso)",
      pressed: dueSoonActive,
      onClick: () => applyFilter(dueSoonActive ? {} : { prazo: "7d" }),
    },
  ] as const;

  const header = (
    <PageHeader
      kicker="Frota"
      title="Multas"
      subtitle="Multas de trânsito por viatura e condutor, com situação, valor, pontos e prazos de recurso e pagamento."
      actions={
        canRead ? (
          <>
            {can("financial_titles:create") ? <ReviewOldExpenses source="fines" operations={finesReviewOperations} context={context} onLaunched={() => void refresh()} /> : null}
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Nova multa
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
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso às multas da frota. Peça ao administrador da organização." />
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

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={loading || undefined}>
        {kpiCards.map((card, index) => {
          // "Total" ligado é a tela sem filtro: publica o estado, sem o selo.
          const marked = card.pressed && index > 0;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : card.value}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={card.pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={card.onClick}
            />
          );
        })}
      </div>

      {scoped.length > 0 ? (
        <div style={chartRowStyle}>
          <div style={chartStyle}>
            <Card title="Multas por situação" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
              <ProportionBars
                ariaLabel="Multas por situação"
                pressedKey={statusFilter ?? null}
                onSelect={(key) => applyFilter(statusFilter === key || !isFineStatus(key) ? {} : { situacao: key })}
                items={byStatus.map((option) => ({
                  key: option.value,
                  label: option.label,
                  value: option.count,
                  displayValue: option.count.toLocaleString("pt-BR"),
                  color: "var(--color-status-info)",
                }))}
              />
            </Card>
          </div>
          <div style={chartStyle}>
            <Card
              title="Valor por órgão autuador"
              action={<span style={countStyle}>{[byAgency.length > MAX_BARS ? `${MAX_BARS} de ${byAgency.length}` : null, windowNote].filter(Boolean).join(" · ")}</span>}
            >
              <ProportionBars
                ariaLabel="Valor por órgão autuador"
                pressedKey={agencyFilter || null}
                onSelect={(key) => applyFilter(agencyFilter === key ? {} : { orgao: key })}
                items={byAgency.slice(0, MAX_BARS).map((agency) => ({ ...agency, displayValue: formatValor(agency.value), color: "var(--color-status-info)" }))}
              />
            </Card>
          </div>
        </div>
      ) : null}

      <FilterChip label={dense.search || null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={filterLabel} onClear={() => applyFilter({})} />

      <Card
        title="Multas"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        <div style={tabsRowStyle}>
          <div className="pat-os-tabs" role="tablist" aria-label="Filtrar multas por situação" style={wrapTabsStyle}>
            {[{ value: undefined, label: "Todas" }, ...FINE_STATUS_OPTIONS].map((option) => (
              <button
                key={option.label}
                type="button"
                role="tab"
                aria-selected={statusFilter === option.value}
                className={statusFilter === option.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => applyFilter({ situacao: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <div style={filterRowStyle}>
          <div style={filterGroupStyle}>
            <Select
              label="Registro"
              value={dense.status}
              onChange={(event) => {
                setExpandedId(null);
                dense.setStatus(event.target.value as FinesStatusFilter);
              }}
            >
              {STATUS_TABS.map((tab) => (
                <option key={tab.value} value={tab.value}>
                  {tab.label}
                </option>
              ))}
            </Select>
            <Select label="Viatura" value={vehicleFilter} onChange={(event) => setParams({ vehicle: event.target.value })}>
              <option value="">Todas as viaturas</option>
              {vehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {vehicle.plate}
                  {vehicle.model ? ` — ${vehicle.model}` : ""}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as multas"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={narrowed ? "Nenhuma multa neste filtro" : "Nenhuma multa encontrada"}
            detail={
              narrowed
                ? "Ajuste a busca, a situação, a viatura ou o prazo para encontrar multas."
                : "Registre a primeira multa para acompanhar prazos, valores e pontos da frota."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(fine) => fine.id}
              columns={columns.filter((column) => !(narrow && column.key === "dataInfracao") && !(tight && (column.key === "vehicle" || column.key === "valor")))}
              detailColumnWidth={36}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={cellTitle}
              onRowClick={(fine) => setExpandedId((current) => (current === fine.id ? null : fine.id))}
              expandedKey={expandedId}
              renderDetail={(fine) => (
                <FineDetail
                  fine={fine}
                  vehicle={vehicleById.get(fine.vehicleId)}
                  driverName={fine.driverId ? driverById.get(fine.driverId) ?? "Condutor" : null}
                  responsibleName={fine.responsibleOperatorProfileId ? responsibleById.get(fine.responsibleOperatorProfileId) ?? "Profissional" : null}
                  now={now}
                  canUpdate={canUpdate}
                  canCancel={isAdmin}
                  busy={busyId === fine.id}
                  onEdit={() => openEdit(fine)}
                  onTransition={(transition) => void applyTransition(fine, transition)}
                  onToggleActive={() => void toggleActive(fine)}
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
        <FineFormModal
          key={editing?.id ?? "new"}
          fine={editing}
          vehicles={vehicles}
          drivers={drivers}
          operatorProfiles={operatorProfiles}
          context={context}
          canLaunchPayable={can("financial_titles:create")}
          canRemovePayable={can("financial_titles:update")}
          onClose={closeModal}
          onSaved={(saved) => {
            applySaved(saved);
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function FineDetail({
  fine,
  vehicle,
  driverName,
  responsibleName,
  now,
  canUpdate,
  canCancel,
  busy,
  onEdit,
  onTransition,
  onToggleActive,
}: {
  readonly fine: Fine;
  readonly vehicle: Vehicle | undefined;
  readonly driverName: string | null;
  readonly responsibleName: string | null;
  readonly now: Date;
  readonly canUpdate: boolean;
  readonly canCancel: boolean;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onTransition: (transition: FineTransition) => void;
  readonly onToggleActive: () => void;
}) {
  // Referência humana (placa · nº do auto) para o leitor de tela.
  const ref = vehicle ? `${vehicle.plate} · ${fine.numeroAuto}` : fine.numeroAuto;
  // A lista só traz a disposição do extrato; "empresa paga" (contas a pagar) aparece na janela da multa. "—" = sem responsável.
  const disposition = resolveFineDisposition(fine.disposition, false);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação">
            <Chip tone={getFineStatusTone(fine.status)}>{getFineStatusLabel(fine.status)}</Chip>
          </DetailProp>
          <DetailProp label="Nº do auto">{fine.numeroAuto}</DetailProp>
          <DetailProp label="Órgão">{fine.orgao || "—"}</DetailProp>
          <DetailProp label="Viatura">
            {vehicle ? (
              <Link to="/cadastros/viaturas" aria-label={`Ver viatura ${vehicle.plate} em Cadastros`}>
                <strong>{vehicle.plate}</strong> {vehicle.model}
              </Link>
            ) : (
              "—"
            )}
          </DetailProp>
          <DetailProp label="Condutor">
            {driverName ? (
              <Link to="/users" aria-label={`Ver perfil de ${driverName} em Usuários`}>
                {driverName}
              </Link>
            ) : (
              "—"
            )}
          </DetailProp>
          <DetailProp label="Responsável">
            {responsibleName ? (
              <Link to="/cadastros/profissionais" aria-label={`Ver profissional ${responsibleName} em Cadastros`}>
                {responsibleName}
              </Link>
            ) : (
              "—"
            )}
          </DetailProp>
          <DetailProp label="Disposição">
            {disposition === "none" ? "—" : <Chip tone={getFineDispositionTone(disposition)}>{getFineDispositionLabel(disposition)}</Chip>}
          </DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor">{formatValor(fine.valor)}</DetailProp>
          <DetailProp label="Pontos">{formatPontos(fine.pontos)}</DetailProp>
          <DetailProp label="Data da infração">{formatFineDate(fine.dataInfracao)}</DetailProp>
          <DetailProp label="Prazo de recurso">
            <DeadlineCell iso={fine.prazoRecurso} status={fine.status} now={now} />
          </DetailProp>
          <DetailProp label="Prazo de pagamento">
            <DeadlineCell iso={fine.prazoPagamento} status={fine.status} now={now} />
          </DetailProp>
          <DetailProp label="Registro">{fine.isActive ? "Ativo" : "Inativo"}</DetailProp>
          <DetailProp label="Registrada em">{formatFineDate(fine.createdAt)}</DetailProp>
        </div>
      </div>
      <DetailProp label="Descrição">
        <span style={descriptionStyle}>{fine.descricao || "—"}</span>
      </DetailProp>
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar multa ${ref}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
          <StatusTransitionMenu fine={fine} includeCancel={canCancel} disabled={busy} onPick={onTransition} />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={`${fine.isActive ? "Desativar" : "Reativar"} multa ${ref}`}
            onClick={onToggleActive}
          >
            {fine.isActive ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
            {fine.isActive ? "Desativar" : "Reativar"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// Célula de prazo com coloração semântica (R3.2): ≤7d aviso, vencido (não-final) perigo, senão neutro.
// Sempre mostra a data + rótulo acessível — nunca cor sozinha.
function DeadlineCell({ iso, status, now }: { readonly iso: string | null; readonly status: Fine["status"]; readonly now: Date }) {
  const info = formatDeadline(iso, status, now);
  if (!info.hasDate) return <span style={mutedStyle}>—</span>;
  // Situação final: prazo é histórico e o rótulo repete a própria data — mostra só a data (sem linha redundante).
  const showLabelLine = info.label !== info.date;
  return (
    <div style={deadlineWrapStyle}>
      <span style={tabularStyle}>{info.date}</span>
      {info.tone === "default" ? (
        showLabelLine ? <span style={mutedStyle}>{info.label}</span> : null
      ) : (
        <span>
          <Chip tone={info.tone}>{info.label}</Chip>
        </span>
      )}
    </div>
  );
}

// Menu de transição: só oferece as próximas situações válidas a partir da atual.
// Cancelar só entra para administradores (`includeCancel`); o backend é a autoridade final.
function StatusTransitionMenu({
  fine,
  includeCancel,
  disabled,
  onPick,
}: {
  readonly fine: Fine;
  readonly includeCancel: boolean;
  readonly disabled: boolean;
  readonly onPick: (transition: FineTransition) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);
  const transitions = getValidFineTransitions(fine.status, includeCancel);

  // Ao abrir, leva o foco ao primeiro item (navegação por teclado).
  useEffect(() => {
    if (open) firstItemRef.current?.focus();
  }, [open]);

  // Fecha e devolve o foco ao gatilho (dismiss acessível — Escape / clique fora).
  const closeAndReturnFocus = useCallback(() => {
    setOpen(false);
    wrapRef.current?.querySelector<HTMLButtonElement>("[aria-haspopup='menu']")?.focus();
  }, []);

  if (transitions.length === 0) return null;

  return (
    <span ref={wrapRef} style={menuWrapStyle}>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        Avançar situação <ChevronDown size={14} aria-hidden />
      </Button>
      {open ? (
        <>
          <button type="button" aria-hidden tabIndex={-1} style={menuOverlayStyle} onClick={() => setOpen(false)} />
          <div
            role="menu"
            style={menuPanelStyle}
            aria-label={`Próxima situação da multa ${fine.numeroAuto}`}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                closeAndReturnFocus();
              }
            }}
          >
            {transitions.map((transition, index) => (
              <button
                key={transition.to}
                ref={index === 0 ? firstItemRef : undefined}
                type="button"
                role="menuitem"
                className="ui-menu-item"
                style={menuItemStyle}
                onClick={() => {
                  setOpen(false);
                  onPick(transition);
                }}
              >
                {transition.label}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </span>
  );
}

export default MultasPage;
