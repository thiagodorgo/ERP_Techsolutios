import { Archive, ArchiveRestore, Ban, CalendarClock, CheckCircle2, FileWarning, Pencil, Plus, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { CategoryDonut } from "../../../../components/charts/CategoryDonut";
import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { useDenseListPalette } from "../../../../components/dense-list/useDenseListPalette";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import type { Vehicle, VehiclesFilters } from "../../../registry/vehicles/vehicles.types";
import { useVehicles } from "../../../registry/vehicles/useVehicles";
import { InsurancePolicyFormModal } from "../components/InsurancePolicyFormModal";
import {
  computeInsuranceTotals,
  computeVigencia,
  filterInsurancePolicies,
  formatPolicyDate,
  formatValor,
  getInsuranceToggleAction,
  getPolicyStatusLabel,
  getPolicyStatusTone,
  interpretInsuranceSubmitError,
  isInsuranceStatus,
  isMissingCoverage,
  EXPIRING_SOON_DAYS,
} from "../insurance.adapter";
import { updateInsurancePolicy } from "../insurance.service";
import type { InsurancePolicy, InsuranceFilters, InsuranceStatus, InsuranceStatusFilter } from "../insurance.types";
import { useInsurancePolicies } from "../useInsurance";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";

// F4 Seguros — lista ligada ao endpoint real /api/v1/insurance-policies.
// Janela carregada uma vez (limit); os filtros, a busca, a ordenação e a paginação recortam o que já veio.
const STABLE_FILTERS: InsuranceFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_VEHICLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STATUS_TABS: readonly { value: InsuranceStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const STATUS_FILTER_LABEL: Record<InsuranceStatus, string> = { vigente: "Vigentes", vencida: "Vencidas", cancelada: "Canceladas" };
const EXPIRING_LABEL = `A vencer (≤${EXPIRING_SOON_DAYS} dias)`;

const STATUS_PILL: Record<InsuranceStatus, { bg: string; fg: string }> = {
  vigente: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  vencida: { bg: "var(--ps-perigo-fundo)", fg: "var(--ps-perigo)" },
  cancelada: { bg: "var(--ps-superficie-2)", fg: "var(--ps-texto-mudo)" },
};

// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

const NO_INSURER = "sem-seguradora";
const INCOMPLETE_LABEL = "Apólices incompletas";
const insurerCellStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minWidth: 0 };
const insurerNameStyle: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 };
const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 300px", minWidth: 0 };
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between", marginBottom: "var(--space-10)" };
const filterGroupStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const coverageStyle: CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };

// Barra de vigência (progressbar acessível). Track + preenchimento tingido pela proximidade do fim.
const vigenciaWrapStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-2)", minWidth: 150 };
const vigenciaTrackStyle: CSSProperties = {
  position: "relative",
  height: 6,
  width: 140,
  maxWidth: "100%",
  borderRadius: "var(--radius-4)",
  background: "var(--surface-panel-muted)",
  border: "1px solid var(--border-subtle)",
  overflow: "hidden",
};
const vigenciaFillStyle: CSSProperties = { display: "block", height: "100%", borderRadius: "var(--radius-4)" };

const VIGENCIA_BAR_COLOR: Record<"default" | "warning" | "danger", string> = {
  default: "var(--color-status-success)",
  warning: "var(--color-status-warning)",
  danger: "var(--color-status-danger)",
};

// A mesma seguradora digitada com caixa ou espaço diferentes é um grupo só.
function insurerKey(policy: InsurancePolicy): string {
  return policy.seguradora.trim().toLocaleLowerCase("pt-BR") || NO_INSURER;
}

// O que o servidor devolveu ao gravar vale até a lista trazer uma versão igual ou mais nova: nem a recarga que falha
// nem a que saiu antes de gravar e chegou depois desfazem na tela o que a pessoa acabou de salvar.
function useSavedPolicies(rows: readonly InsurancePolicy[], total: number, scope: string, unavailable: boolean) {
  const [saved, setSaved] = useState<{ readonly scope: string; readonly items: readonly InsurancePolicy[] }>({ scope, items: [] });

  const merged = useMemo(() => {
    if (unavailable || saved.scope !== scope) return rows;
    const pending = new Map(saved.items.map((policy) => [policy.id, policy]));
    const known = rows.map((row) => {
      const mine = pending.get(row.id);
      pending.delete(row.id);
      return mine && Date.parse(mine.updatedAt) > Date.parse(row.updatedAt) ? mine : row;
    });
    return [...known, ...pending.values()];
  }, [rows, saved, scope, unavailable]);

  const applySaved = useCallback(
    (policy: InsurancePolicy | null | undefined) => {
      if (!policy) return;
      setSaved((current) => {
        const items = current.scope === scope ? current.items : [];
        const previous = items.find((item) => item.id === policy.id);
        if (previous && Date.parse(previous.updatedAt) > Date.parse(policy.updatedAt)) return current;
        return { scope, items: [...items.filter((item) => item.id !== policy.id), policy] };
      });
    },
    [scope],
  );

  const forgetSaved = useCallback(() => setSaved({ scope: "", items: [] }), []);

  return { items: merged, total: Math.max(total, merged.length), applySaved, forgetSaved };
}

export function SegurosPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items: fetched, pagination, source, refused, loading, error, refresh } = useInsurancePolicies(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const { items: vehicles } = useVehicles(STABLE_VEHICLE_FILTERS);

  const [searchParams, setSearchParams] = useSearchParams();
  const [editing, setEditing] = useState<InsurancePolicy | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização (a falha devolve lista vazia).
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const { rows, total: loadedTotal, kept, unavailable } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope });
  const { items, total, applySaved, forgetSaved } = useSavedPolicies(rows, loadedTotal, scope, unavailable);
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;

  // O servidor recusou a leitura: nada do que estava na tela fica, nem reabre sozinho se o acesso voltar.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
    setActionError(null);
    forgetSaved();
  }, [refused, forgetSaved]);

  const canRead = can("insurance_policies:read") && !refused;
  const canCreate = can("insurance_policies:create");
  const canUpdate = can("insurance_policies:update");

  // "Agora" estável por montagem — coloração de vigência determinística durante a sessão da tela.
  const now = useMemo(() => new Date(), []);

  // Filtros próprios da tela guardados no endereço, preservando os parâmetros da lista.
  const statusParam = searchParams.get("situacao");
  const statusFilter = isInsuranceStatus(statusParam) ? statusParam : undefined;
  const expiringActive = searchParams.get("vencimento") === "30d";
  const insurerFilter = searchParams.get("seguradora") ?? "";
  const vehicleFilter = searchParams.get("vehicle") ?? "";
  // O servidor não filtra nem conta apólice sem cobertura: o filtro só existe com a lista inteira carregada.
  const incompleteActive = searchParams.get("cadastro") === "incompleto" && !truncated;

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

  // Cartão, rosca, barra e botão ligam um filtro por vez; a busca, a viatura e Ativos/Inativos continuam valendo.
  function applyFilter(next: { readonly situacao?: InsuranceStatus; readonly vencimento?: "30d"; readonly seguradora?: string; readonly cadastro?: "incompleto" }) {
    setParams({ situacao: next.situacao ?? "", vencimento: next.vencimento ?? "", seguradora: next.seguradora ?? "", cadastro: next.cadastro ?? "" });
  }

  function toggleStatusFilter(status: InsuranceStatus) {
    applyFilter(statusFilter === status ? {} : { situacao: status });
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

  const vehicleById = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);
  const resolveVehicleName = useCallback(
    (id: string) => {
      const vehicle = vehicleById.get(id);
      return vehicle ? `${vehicle.plate} ${vehicle.model}` : undefined;
    },
    [vehicleById],
  );

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(policy: InsurancePolicy) {
    setEditing(policy);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  // Alternância de situação (PATCH status). Nunca envia "vencida" (derivada); a recusa do servidor vira aviso.
  async function toggleStatus(policy: InsurancePolicy) {
    const action = getInsuranceToggleAction(policy.status);
    setBusyId(policy.id);
    setActionError(null);
    try {
      applySaved(await updateInsurancePolicy(context, policy.id, { status: action.to }));
      await refresh();
    } catch (submitError) {
      setActionError(interpretInsuranceSubmitError(submitError, "transition").message);
      void refresh(true); // a resposta pode ter se perdido depois de gravar
    } finally {
      setBusyId(null);
    }
  }

  async function toggleActive(policy: InsurancePolicy) {
    setBusyId(policy.id);
    setActionError(null);
    try {
      applySaved(await updateInsurancePolicy(context, policy.id, { isActive: !policy.isActive }));
      await refresh();
    } catch (submitError) {
      const feedback = interpretInsuranceSubmitError(submitError, "transition");
      setActionError(feedback.reason === "coverage_required" ? feedback.message : `Não foi possível ${policy.isActive ? "desativar" : "reativar"} o registro da apólice. Tente novamente.`);
      void refresh(true);
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<InsurancePolicy>[] = [
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: 90,
      sortValue: (policy) => getPolicyStatusLabel(policy.status),
      render: (policy) => <StatusPill sm label={getPolicyStatusLabel(policy.status)} {...STATUS_PILL[policy.status]} dot={STATUS_PILL[policy.status].fg} />,
    },
    {
      key: "seguradora",
      header: "Seguradora",
      sortable: true,
      sortValue: (policy) => policy.seguradora,
      render: (policy) =>
        isMissingCoverage(policy) ? (
          <span style={insurerCellStyle}>
            <strong style={insurerNameStyle}>{policy.seguradora || "—"}</strong>
            <StatusPill sm label="Sem cobertura" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" />
          </span>
        ) : (
          <strong>{policy.seguradora || "—"}</strong>
        ),
    },
    {
      key: "numeroApolice",
      header: "Nº da apólice",
      sortable: true,
      sortValue: (policy) => policy.numeroApolice,
      render: (policy) => policy.numeroApolice,
    },
    {
      key: "vehicle",
      header: "Viatura",
      sortable: true,
      width: 84,
      sortValue: (policy) => vehicleById.get(policy.vehicleId)?.plate ?? "",
      render: (policy) => vehicleById.get(policy.vehicleId)?.plate ?? "—",
    },
    {
      key: "vigencia",
      header: "Vigência",
      sortable: true,
      tabular: true,
      width: 114,
      sortValue: (policy) => (policy.vigenciaFim ? Date.parse(policy.vigenciaFim) : null),
      render: (policy) => (policy.vigenciaFim ? `até ${formatPolicyDate(policy.vigenciaFim)}` : "—"),
    },
    {
      key: "valor",
      header: "Valor",
      sortable: true,
      align: "right",
      tabular: true,
      width: 104,
      sortValue: (policy) => policy.valor,
      render: (policy) => formatValor(policy.valor),
    },
  ];

  // Texto inteiro ao passar o mouse na célula que corta; na vigência, o período inteiro e quanto falta.
  function cellTitle(policy: InsurancePolicy, key: string): string | undefined {
    if (key === "seguradora") return policy.seguradora || undefined;
    if (key === "numeroApolice") return policy.numeroApolice;
    if (key === "vehicle") return resolveVehicleName(policy.vehicleId);
    if (key === "vigencia") return `${vigenciaText(policy)} · ${computeVigencia(policy.vigenciaInicio, policy.vigenciaFim, now, policy.status).label}`;
    return undefined;
  }

  // O recorte da busca, da viatura e de Ativos/Inativos: é sobre ele que os cartões e os gráficos contam, então o
  // número do cartão é o de linhas que aparecem ao clicar nele.
  const scopedFilter = useCallback(
    (list: readonly InsurancePolicy[], base: { search: string; isActive: InsuranceStatusFilter }) =>
      filterInsurancePolicies(list, { ...base, vehicleId: vehicleFilter || undefined, now, resolveVehicleName }),
    [vehicleFilter, now, resolveVehicleName],
  );

  const denseFilter = useCallback(
    (list: readonly InsurancePolicy[], base: { search: string; isActive: InsuranceStatusFilter }) => {
      const narrowedList = filterInsurancePolicies(scopedFilter(list, base), {
        search: "",
        isActive: "all",
        status: statusFilter,
        expiringSoon: expiringActive,
        now,
      });
      // A barra da seguradora soma só apólices vigentes; o filtro dela mostra exatamente as que entraram na soma.
      if (incompleteActive) return narrowedList.filter(isMissingCoverage);
      return insurerFilter ? narrowedList.filter((policy) => policy.status === "vigente" && insurerKey(policy) === insurerFilter) : narrowedList;
    },
    [scopedFilter, statusFilter, expiringActive, insurerFilter, incompleteActive, now],
  );

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 1024px)");
  const dense = useDenseList<InsurancePolicy>({ items, columns, filter: denseFilter, defaultSort: { key: "vigencia", dir: "asc" } });
  useDenseListPalette(
    canRead,
    dense,
    policy => [policy.seguradora, policy.numeroApolice].filter(Boolean).join(" · ") || "Seguro",
    policy => setExpandedId(policy.id),
  );

  const scoped = useMemo(() => scopedFilter(items, { search: dense.search, isActive: dense.status }), [scopedFilter, items, dense.search, dense.status]);
  const totals = useMemo(() => computeInsuranceTotals(scoped, now), [scoped, now]);
  const canceledCount = scoped.filter((policy) => policy.status === "cancelada").length;
  const incompleteCount = scoped.filter(isMissingCoverage).length;

  const insurers = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; value: number }>();
    for (const policy of scoped) {
      if (policy.status !== "vigente") continue;
      const key = insurerKey(policy);
      const group = groups.get(key) ?? { key, label: policy.seguradora.trim() || "Seguradora não informada", value: 0 };
      groups.set(key, { ...group, value: group.value + policy.valor });
    }
    return [...groups.values()].sort((a, b) => b.value - a.value);
  }, [scoped]);

  const anyFilter = Boolean(statusFilter) || expiringActive || Boolean(insurerFilter) || incompleteActive;
  const narrowed = anyFilter || Boolean(vehicleFilter) || dense.hasActiveFilters;
  const windowNote = truncated ? `nos primeiros ${items.length} de ${total}` : null;

  const filterLabel =
    [
      statusFilter ? STATUS_FILTER_LABEL[statusFilter] : null,
      expiringActive ? EXPIRING_LABEL : null,
      incompleteActive ? INCOMPLETE_LABEL : null,
      insurerFilter ? `Vigentes de ${insurers.find((insurer) => insurer.key === insurerFilter)?.label ?? insurerFilter}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;

  const kpiCards = [
    {
      label: "Total de apólices",
      hint: "todas as situações",
      value: totals.count,
      icon: ShieldCheck,
      iconBg: "var(--surface-panel-muted)",
      iconColor: "var(--color-status-info)",
      pressed: !anyFilter,
      onClick: () => applyFilter({}),
    },
    {
      label: "Vigentes",
      hint: "vigência em curso",
      value: totals.vigenteCount,
      icon: CheckCircle2,
      iconBg: "var(--ps-ok-fundo)",
      iconColor: "var(--ps-ok)",
      pressed: statusFilter === "vigente",
      onClick: () => toggleStatusFilter("vigente"),
    },
    {
      label: EXPIRING_LABEL,
      hint: "vigentes perto do fim",
      value: totals.expiringSoonCount,
      icon: CalendarClock,
      iconBg: "var(--ps-aviso-fundo)",
      iconColor: "var(--ps-aviso)",
      pressed: expiringActive,
      onClick: () => applyFilter(expiringActive ? {} : { vencimento: "30d" }),
    },
    {
      label: "Vencidas",
      hint: "vigência encerrada",
      value: totals.vencidaCount,
      icon: ShieldAlert,
      iconBg: "var(--ps-perigo-fundo)",
      iconColor: "var(--ps-perigo)",
      pressed: statusFilter === "vencida",
      onClick: () => toggleStatusFilter("vencida"),
    },
  ] as const;

  const header = (
    <PageHeader
      kicker="Frota"
      title="Seguros"
      subtitle="Apólices de seguro por viatura, com situação, vigência, valor e cobertura. A situação “vencida” é derivada das datas."
      actions={
        canRead ? (
          <>
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Nova apólice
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
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos seguros da frota. Peça ao administrador da organização." />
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
        {kpiCards.map((card, index) => {
          // "Total" ligado é a tela sem filtro: publica o estado, sem o selo.
          const marked = card.pressed && index > 0;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : card.value.toLocaleString("pt-BR")}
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
            <Card title="Apólices por situação" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
              <CategoryDonut
                ariaLabel="Apólices por situação"
                centerValue={totals.count}
                centerLabel="apólices"
                pressedKey={statusFilter ?? null}
                onSelect={(key) => toggleStatusFilter(key as InsuranceStatus)}
                segments={[
                  { key: "vigente", label: STATUS_FILTER_LABEL.vigente, count: totals.vigenteCount, color: "var(--color-status-success)" },
                  { key: "vencida", label: STATUS_FILTER_LABEL.vencida, count: totals.vencidaCount, color: "var(--color-status-danger)" },
                  { key: "cancelada", label: STATUS_FILTER_LABEL.cancelada, count: canceledCount, color: "var(--text-muted)" },
                ]}
              />
            </Card>
          </div>
          <div style={chartStyle}>
            <Card title="Valor das apólices vigentes por seguradora" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
              {insurers.length > 0 ? (
                <ProportionBars
                  ariaLabel="Valor das apólices vigentes por seguradora"
                  pressedKey={insurerFilter || null}
                  onSelect={(key) => applyFilter(insurerFilter === key ? {} : { seguradora: key })}
                  items={insurers.map((insurer) => ({ ...insurer, displayValue: formatValor(insurer.value), color: "var(--color-status-info)" }))}
                />
              ) : (
                <p style={mutedStyle}>Nenhuma apólice vigente para somar.</p>
              )}
            </Card>
          </div>
        </div>
      ) : null}

      <FilterChip label={dense.search || null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={filterLabel} onClear={() => applyFilter({})} />

      <Card
        title="Apólices de seguro"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        <div style={filterRowStyle}>
          <div style={filterGroupStyle}>
            <div className="pat-os-tabs" role="tablist" aria-label="Filtrar apólices por registro ativo ou inativo">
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
            <Button
              type="button"
              size="sm"
              variant={statusFilter === "cancelada" ? "primary" : "ghost"}
              aria-pressed={statusFilter === "cancelada"}
              onClick={() => toggleStatusFilter("cancelada")}
            >
              <Ban size={14} aria-hidden /> Canceladas
            </Button>
            {!truncated && !noData ? (
              <Button
                type="button"
                size="sm"
                variant={incompleteActive ? "primary" : "ghost"}
                aria-pressed={incompleteActive}
                onClick={() => applyFilter(incompleteActive ? {} : { cadastro: "incompleto" })}
              >
                <FileWarning size={14} aria-hidden /> {INCOMPLETE_LABEL} ({incompleteCount.toLocaleString("pt-BR")})
              </Button>
            ) : null}
          </div>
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

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as apólices"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={narrowed ? "Nenhuma apólice neste filtro" : "Nenhuma apólice encontrada"}
            detail={
              narrowed
                ? "Ajuste a busca, a situação, a viatura ou o vencimento para encontrar apólices."
                : "Registre a primeira apólice para acompanhar vigências, valores e cobertura da frota."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(policy) => policy.id}
              columns={tight ? columns.filter((column) => !["numeroApolice", "vehicle", "valor"].includes(column.key)) : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={cellTitle}
              onRowClick={(policy) => setExpandedId((current) => (current === policy.id ? null : policy.id))}
              expandedKey={expandedId}
              renderDetail={(policy) => (
                <PolicyDetail
                  policy={policy}
                  vehicle={vehicleById.get(policy.vehicleId)}
                  now={now}
                  canUpdate={canUpdate}
                  busy={busyId === policy.id}
                  onEdit={() => openEdit(policy)}
                  onToggleStatus={() => void toggleStatus(policy)}
                  onToggleActive={() => void toggleActive(policy)}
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
        <InsurancePolicyFormModal
          key={editing?.id ?? "new"}
          policy={editing}
          vehicles={vehicles}
          context={context}
          canLaunchPayable={can("financial_titles:create")}
          canRemovePayable={can("financial_titles:update")}
          onClose={() => {
            closeModal();
            void refresh(true); // a apólice pode ter sido salva mesmo com aviso na janela
          }}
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

function vigenciaText(policy: InsurancePolicy): string {
  return `${formatPolicyDate(policy.vigenciaInicio)} – ${formatPolicyDate(policy.vigenciaFim)}`;
}

function PolicyDetail({
  policy,
  vehicle,
  now,
  canUpdate,
  busy,
  onEdit,
  onToggleStatus,
  onToggleActive,
}: {
  readonly policy: InsurancePolicy;
  readonly vehicle: Vehicle | undefined;
  readonly now: Date;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onToggleStatus: () => void;
  readonly onToggleActive: () => void;
}) {
  // Referência humana (placa · nº da apólice) para o leitor de tela.
  const ref = vehicle ? `${vehicle.plate} · ${policy.numeroApolice}` : policy.numeroApolice;
  const statusAction = getInsuranceToggleAction(policy.status);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação">
            <Chip tone={getPolicyStatusTone(policy.status)}>{getPolicyStatusLabel(policy.status)}</Chip>
          </DetailProp>
          <DetailProp label="Seguradora">{policy.seguradora || "—"}</DetailProp>
          <DetailProp label="Nº da apólice">{policy.numeroApolice}</DetailProp>
          <DetailProp label="Viatura">
            {vehicle ? (
              <Link to="/cadastros/viaturas" aria-label={`Ver viatura ${vehicle.plate} em Cadastros`}>
                <strong>{vehicle.plate}</strong> {vehicle.model}
              </Link>
            ) : (
              "—"
            )}
          </DetailProp>
          <DetailProp label="Valor">{formatValor(policy.valor)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Vigência">
            <VigenciaCell policy={policy} now={now} />
          </DetailProp>
          <DetailProp label="Registro">{policy.isActive ? "Ativo" : "Inativo"}</DetailProp>
          <DetailProp label="Cadastrada em">{formatPolicyDate(policy.createdAt)}</DetailProp>
          <DetailProp label="Atualizada em">{formatPolicyDate(policy.updatedAt)}</DetailProp>
        </div>
      </div>
      <DetailProp label="Cobertura">
        <span style={coverageStyle}>{isMissingCoverage(policy) ? "Sem cobertura. Informe em Editar." : policy.cobertura}</span>
      </DetailProp>
      {canUpdate ? (
        <>
          <div className="pat-ab-detail-actions">
            <Button type="button" size="sm" variant="secondary" aria-label={`Editar apólice ${ref}`} onClick={onEdit}>
              <Pencil size={14} aria-hidden /> Editar
            </Button>
            <Button
              type="button"
              size="sm"
              variant={statusAction.kind === "cancel" ? "danger" : "secondary"}
              disabled={busy}
              aria-label={`${statusAction.label} apólice ${ref}`}
              onClick={onToggleStatus}
            >
              {statusAction.kind === "cancel" ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
              {statusAction.label} apólice
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`${policy.isActive ? "Desativar" : "Reativar"} registro da apólice ${ref}`}
              onClick={onToggleActive}
            >
              {policy.isActive ? <Archive size={14} aria-hidden /> : <ArchiveRestore size={14} aria-hidden />}
              {policy.isActive ? "Desativar" : "Reativar"} registro
            </Button>
          </div>
          <p style={mutedStyle}>Cancelar ou reativar a apólice muda a situação dela. Desativar o registro só o tira dos ativos; a situação não muda.</p>
        </>
      ) : null}
    </div>
  );
}

// Célula de vigência: janela início–fim + barra de progresso (tempo decorrido) tingida pela proximidade do fim.
// Sempre acompanha rótulo textual acessível ("Vence em N dias"/"Vencida há N dias") — nunca cor sozinha.
function VigenciaCell({ policy, now }: { readonly policy: InsurancePolicy; readonly now: Date }) {
  const info = computeVigencia(policy.vigenciaInicio, policy.vigenciaFim, now, policy.status);
  if (!info.hasRange) return <span style={mutedStyle}>—</span>;
  const barColor = VIGENCIA_BAR_COLOR[info.tone];
  return (
    <div style={vigenciaWrapStyle}>
      <span style={{ fontVariantNumeric: "tabular-nums" }}>
        {info.start} – {info.end}
      </span>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(info.percent)}
        aria-label={info.label}
        style={vigenciaTrackStyle}
      >
        <span style={{ ...vigenciaFillStyle, width: `${info.percent}%`, background: barColor }} />
      </div>
      {info.tone === "default" ? (
        <span style={mutedStyle}>{info.label}</span>
      ) : (
        <span>
          <Chip tone={info.tone}>{info.label}</Chip>
        </span>
      )}
    </div>
  );
}

export default SegurosPage;
