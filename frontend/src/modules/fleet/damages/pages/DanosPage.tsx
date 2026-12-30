import { Archive, ArchiveRestore, CheckCircle2, ChevronDown, ClipboardList, Eye, Pencil, Plus, Scale, ShieldAlert, Wrench } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import type { DenseColumn } from "../../../../components/dense-list";
import { useDenseListPalette } from "../../../../components/dense-list/useDenseListPalette";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, DetailProp, FilterChip } from "../../../../components/patterns";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { Button, Card, Chip, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { listOperatorProfilesFromApi } from "../../../registry/operator-profiles/operator-profiles.service";
import type { OperatorProfileItem } from "../../../registry/operator-profiles/operator-profiles.types";
import { useVehicles } from "../../../registry/vehicles/useVehicles";
import type { VehiclesFilters } from "../../../registry/vehicles/vehicles.types";
import { useWorkOrders } from "../../../work-orders/useWorkOrders";
import type { WorkOrdersFilters } from "../../../work-orders/work-orders.types";
import { withdrawnExpenseMessage } from "../../withdrawn-expense";
import { DamageDetailModal, DamageDiscountDecisionPanel } from "../components/DamageDetailModal";
import { DamageFormModal } from "../components/DamageFormModal";
import {
  countDamagesByDiscountFilter,
  DAMAGE_DISCOUNT_FILTERS,
  DAMAGE_GRAVIDADE_OPTIONS,
  filterDamages,
  filterDamagesByDiscount,
  formatDamageDate,
  formatValor,
  getDamageDiscountLabel,
  getDamageDiscountTone,
  getDamageStatusLabel,
  getDamageStatusTone,
  getGravidadeLabel,
  getGravidadeTone,
  getValidDamageTransitions,
  interpretDamageSubmitError,
  isDamageDiscountFilter,
  isDamageGravidade,
  isDamageStatus,
} from "../damages.adapter";
import type { DamageTransition } from "../damages.adapter";
import { getDamage, updateDamage } from "../damages.service";
import type { Damage, DamageDiscountFilter, DamageFilters, DamageStatus, DamageStatusFilter } from "../damages.types";
import { useDamages } from "../useDamages";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";

// B-FROTA-DANO-APROVACAO F2 — Frota · Danos refeita pela opção A da referência aprovada
// `docs/claude-code-handoff/screen-refs/frota-danos-3opcoes.reference.html` ("Operacional fiel"), no padrão do sistema
// (D-TELAS-SEGUEM-O-PADRAO; modelo `FinanceiroViewA`) e de blocos clicáveis (D-PADRAO-BLOCOS-CLICAVEIS):
// cinco blocos que FILTRAM (com "Aguardando decisão"), faixa de custos, lista de uma linha com o motorista e o selo do
// desconto, e o detalhe aberto logo abaixo da linha com as propriedades, "Cobrar do motorista"/"Não cobrar" e as ações.
// Janela carregada uma vez (limit); filtros, busca, ordenação e paginação são client-side, como antes.
const STABLE_FILTERS: DamageFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_VEHICLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_WORK_ORDER_FILTERS: WorkOrdersFilters = { search: "", status: "all", priority: "all", assignedOperatorId: "", from: "", to: "" };

const STATUS_TABS: readonly { value: DamageStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const SITUACAO_FILTER_LABEL: Record<DamageStatus, string> = { registrado: "Registrados", em_tratativa: "Em tratativa", resolvido: "Resolvidos" };

const statusRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between" };
const filterFieldStyle: CSSProperties = { minWidth: 200 };
const filterGroupStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const costStripStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "var(--space-16)",
  alignItems: "baseline",
  padding: "var(--space-8) var(--space-12)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-6)",
  background: "var(--surface-panel)",
  fontSize: "var(--text-sm)",
  color: "var(--text-secondary)",
  fontVariantNumeric: "tabular-nums",
};
const costValueStyle: CSSProperties = { color: "var(--text-primary)", fontWeight: 700 };
const bannerStyle: CSSProperties = { display: "flex", justifyContent: "space-between", gap: "var(--space-8)", alignItems: "center" };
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

/** Fundo do ícone do bloco a partir do token de status (sem hex: catraca de cores). */
function tint(token: string): string {
  return `color-mix(in srgb, ${token} 14%, transparent)`;
}

function sumOf(rows: readonly Damage[], pick: (damage: Damage) => number | null): number {
  return rows.reduce((total, damage) => {
    const value = pick(damage);
    return value !== null && Number.isFinite(value) ? total + value : total;
  }, 0);
}

export function DanosPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, forbidden, stale, lastUpdatedAt, refresh } = useDamages(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const { items: vehicles } = useVehicles(STABLE_VEHICLE_FILTERS);
  const { items: workOrders } = useWorkOrders(STABLE_WORK_ORDER_FILTERS);

  const [searchParams, setSearchParams] = useSearchParams();
  const [operatorProfiles, setOperatorProfiles] = useState<OperatorProfileItem[]>([]);
  const [editing, setEditing] = useState<Damage | null>(null);
  const [editingRead, setEditingRead] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [openingEditId, setOpeningEditId] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Damage | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [message, setMessage] = useState<{ readonly tone: "error" | "info"; readonly text: string } | null>(null);

  const canCreate = can("damages:create");
  const canUpdate = can("damages:update");
  // B-FROTA-DANO-APROVACAO (CA-16) — a tela esconde a decisão de quem não tem a permissão; o servidor decide (403).
  const canApproveDiscount = can("damages:approve_discount");
  const currentUserId = session?.user.id ?? null;

  // Filtros na URL (preservando os params da dense-list): situação, desconto, gravidade e viatura.
  const statusFilter = isDamageStatus(searchParams.get("situacao")) ? (searchParams.get("situacao") as DamageStatus) : undefined;
  const discountParam = searchParams.get("desconto");
  const discountFilter: DamageDiscountFilter | undefined = isDamageDiscountFilter(discountParam) ? discountParam : undefined;
  const gravidadeFilter = isDamageGravidade(searchParams.get("gravidade")) ? (searchParams.get("gravidade") as Damage["gravidade"]) : undefined;
  const vehicleFilter = searchParams.get("vehicle") ?? "";

  const setParams = useCallback(
    (changes: Partial<Record<"situacao" | "desconto" | "gravidade" | "vehicle", string>>) => {
      const next = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      next.delete("page"); // troca de filtro volta para a primeira página
      setSearchParams(next, { replace: true });
      setOpenKey(null);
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

  // Ω4C PR-09 — Profissionais ATIVOS para o select de motorista e para o NOME na coluna (§2.8: o DTO não traz o
  // nome; resolvemos pela lista, nunca expondo CNH).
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
  const workOrderById = useMemo(() => new Map(workOrders.map((workOrder) => [workOrder.id, workOrder])), [workOrders]);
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
  const resolveWorkOrderCode = useCallback((id: string) => workOrderById.get(id)?.code, [workOrderById]);
  const driverLabel = useCallback(
    (damage: Damage) => {
      if (damage.discountStatus === "no_driver") return "Em garagem";
      if (!damage.responsibleOperatorProfileId) return "—";
      return responsibleById.get(damage.responsibleOperatorProfileId) ?? "Profissional";
    },
    [responsibleById],
  );

  function openCreate() {
    setEditing(null);
    setFormOpen(true);
  }

  // Busca o DETALHE (GET /:id) antes de editar — a lista não traz statementDebit/análise interna/objeto/origem.
  async function openEdit(damage: Damage) {
    setOpeningEditId(damage.id);
    setMessage(null);
    try {
      const fresh = await getDamage(context, damage.id);
      setEditing(fresh ?? damage);
      setEditingRead(fresh !== null);
    } catch {
      setEditing(damage);
      setEditingRead(false);
    } finally {
      setOpeningEditId(null);
      setFormOpen(true);
    }
  }

  function closeForm() {
    setFormOpen(false);
    setEditing(null);
  }

  // Transição direta (PATCH status). 422 invalid_status_transition vira aviso.
  async function applyTransition(damage: Damage, transition: DamageTransition) {
    setBusyId(damage.id);
    setMessage(null);
    try {
      await updateDamage(context, damage.id, { status: transition.to });
      await refresh();
    } catch (submitError) {
      setMessage({ tone: "error", text: interpretDamageSubmitError(submitError, "transition").message });
    } finally {
      setBusyId(null);
    }
  }

  async function toggleActive(damage: Damage) {
    setBusyId(damage.id);
    setMessage(null);
    try {
      await updateDamage(context, damage.id, { isActive: !damage.isActive });
      await refresh();
    } catch (submitError) {
      // 409 damage_statement_locked: desativar um dano com desconto ativo no extrato → mensagem honesta do AutEM.
      const feedback = interpretDamageSubmitError(submitError, "toggle-active");
      setMessage({
        tone: "error",
        text:
          feedback.reason === "damage_statement_locked"
            ? feedback.message
            : withdrawnExpenseMessage(submitError, `Não foi possível ${damage.isActive ? "desativar" : "reativar"} o dano. Tente novamente.`),
      });
    } finally {
      setBusyId(null);
    }
  }

  // Lista de UMA linha (sem botão): situação, gravidade, viatura, OS, motorista, data, custo estimado e o selo.
  const columns: DenseColumn<Damage>[] = [
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: "12%",
      sortValue: (damage) => getDamageStatusLabel(damage.status),
      render: (damage) => <Chip tone={getDamageStatusTone(damage.status)}>{getDamageStatusLabel(damage.status)}</Chip>,
    },
    {
      key: "gravidade",
      header: "Gravidade",
      sortable: true,
      width: "10%",
      sortValue: (damage) => getGravidadeLabel(damage.gravidade),
      render: (damage) => <Chip tone={getGravidadeTone(damage.gravidade)}>{getGravidadeLabel(damage.gravidade)}</Chip>,
    },
    {
      key: "vehicle",
      header: "Viatura",
      sortable: true,
      width: "10%",
      sortValue: (damage) => vehicleById.get(damage.vehicleId)?.plate ?? "",
      render: (damage) => <strong>{vehicleById.get(damage.vehicleId)?.plate ?? "—"}</strong>,
    },
    {
      key: "workOrder",
      header: "OS de origem",
      sortable: true,
      width: "13%",
      sortValue: (damage) => (damage.workOrderId ? workOrderById.get(damage.workOrderId)?.code ?? "" : ""),
      render: (damage) => (damage.workOrderId ? workOrderById.get(damage.workOrderId)?.code ?? "OS vinculada" : <span style={mutedStyle}>—</span>),
    },
    {
      key: "driver",
      header: "Motorista",
      sortable: true,
      width: "15%",
      sortValue: (damage) => driverLabel(damage),
      render: (damage) => <span style={damage.discountStatus === "no_driver" ? mutedStyle : undefined}>{driverLabel(damage)}</span>,
    },
    {
      key: "data",
      header: "Data",
      sortable: true,
      tabular: true,
      width: "10%",
      sortValue: (damage) => (damage.data ? Date.parse(damage.data) : null),
      render: (damage) => formatDamageDate(damage.data),
    },
    {
      key: "custoEstimado",
      header: "Custo estimado",
      sortable: true,
      align: "right",
      tabular: true,
      width: "12%",
      sortValue: (damage) => damage.custoEstimado,
      render: (damage) => formatValor(damage.custoEstimado),
    },
    {
      key: "discount",
      header: "Desconto",
      sortable: true,
      width: "18%",
      sortValue: (damage) => getDamageDiscountLabel(damage.discountStatus),
      render: (damage) =>
        damage.discountStatus === "legacy" ? <span style={mutedStyle}>—</span> : <Chip tone={getDamageDiscountTone(damage.discountStatus)}>{getDamageDiscountLabel(damage.discountStatus)}</Chip>,
    },
  ];

  const cellTitle = useCallback(
    (damage: Damage, key: string): string | undefined => {
      if (key === "vehicle") return resolveVehicleName(damage.vehicleId);
      if (key === "driver") return driverLabel(damage);
      if (key === "discount") return getDamageDiscountLabel(damage.discountStatus);
      if (key === "status") return damage.descricao;
      return undefined;
    },
    [driverLabel, resolveVehicleName],
  );

  // Base dos BLOCOS: busca, ativos, gravidade e viatura (os blocos não somem uns aos outros ao filtrar).
  const baseFilter = useCallback(
    (rows: readonly Damage[], base: { search: string; isActive: DamageStatusFilter }) =>
      filterDamages(rows, { ...base, gravidade: gravidadeFilter, vehicleId: vehicleFilter || undefined, resolveVehicleName, resolveWorkOrderCode }),
    [gravidadeFilter, vehicleFilter, resolveVehicleName, resolveWorkOrderCode],
  );
  const denseFilter = useCallback(
    (rows: readonly Damage[], base: { search: string; isActive: DamageStatusFilter }) =>
      filterDamagesByDiscount(
        baseFilter(rows, base).filter((damage) => !statusFilter || damage.status === statusFilter),
        discountFilter,
      ),
    [baseFilter, statusFilter, discountFilter],
  );

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 1024px)");
  const dense = useDenseList<Damage>({ items, columns, filter: denseFilter, defaultSort: { key: "data", dir: "desc" } });
  useDenseListPalette(
    can("damages:read") && !forbidden,
    dense,
    damage => damage.descricao || resolveVehicleName(damage.vehicleId) || "Dano da frota",
    damage => setOpenKey(damage.id),
  );
  const kpiBase = useMemo(() => baseFilter(items, { search: dense.search, isActive: dense.status }), [baseFilter, items, dense.search, dense.status]);
  const listed = useMemo(() => denseFilter(items, { search: dense.search, isActive: dense.status }), [denseFilter, items, dense.search, dense.status]);
  const awaiting = countDamagesByDiscountFilter(kpiBase, "aguardando");
  const countBy = (status: DamageStatus) => kpiBase.filter((damage) => damage.status === status).length;

  const activeFilterLabel = discountFilter ? DAMAGE_DISCOUNT_FILTERS[discountFilter] : statusFilter ? SITUACAO_FILTER_LABEL[statusFilter] : null;
  const hasExtraFilters = Boolean(statusFilter) || Boolean(discountFilter) || Boolean(gravidadeFilter) || Boolean(vehicleFilter);
  const pick = (changes: { situacao?: DamageStatus; desconto?: DamageDiscountFilter }) => {
    const same = (changes.situacao ?? "") === (statusFilter ?? "") && (changes.desconto ?? "") === (discountFilter ?? "");
    // Clicar de novo no bloco ativo tira o filtro.
    setParams(same ? { situacao: "", desconto: "" } : { situacao: changes.situacao ?? "", desconto: changes.desconto ?? "" });
  };

  function afterDecision(text: string) {
    setMessage({ tone: "info", text });
    void refresh();
  }

  const header = (
    <PageHeader
      kicker="FROTA"
      title="Danos"
      subtitle="Danos por viatura, com situação, gravidade, OS de origem, custos, fotos e a decisão de cobrar ou não do motorista."
      actions={
        <>
          {canCreate ? (
            <Button type="button" onClick={openCreate}>
              <Plus size={16} aria-hidden /> Registrar dano
            </Button>
          ) : null}
        </>
      }
    />
  );

  if (forbidden) {
    return (
      <section className="page-stack">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar os danos da frota desta organização. Fale com o administrador da sua organização." />
      </section>
    );
  }

  const failedWithoutData = Boolean(error) && !stale && items.length === 0;

  return (
    <section className="page-stack">
      {header}

      {message ? (
        <div role={message.tone === "error" ? "alert" : "status"} className={message.tone === "error" ? "pat-banner pat-banner--error" : "pat-banner pat-banner--info"} style={bannerStyle}>
          <span>{message.text}</span>
          <button type="button" className="pat-link" onClick={() => setMessage(null)}>
            Fechar
          </button>
        </div>
      ) : null}
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--5">
        <KpiStatCard
          icon={ShieldAlert}
          iconColor="var(--color-core-primary)"
          iconBg={tint("var(--color-core-primary)")}
          value={kpiBase.length.toLocaleString("pt-BR")}
          label="Total de danos"
          hint="clique para ver todos"
          pressed={!statusFilter && !discountFilter}
          onClick={() => setParams({ situacao: "", desconto: "" })}
          ariaLabel={`Total de danos: ${kpiBase.length} — ver todos`}
        />
        <KpiStatCard
          icon={Scale}
          iconColor="var(--color-status-warning)"
          iconBg={tint("var(--color-status-warning)")}
          value={awaiting.toLocaleString("pt-BR")}
          label="Aguardando decisão"
          hint="cobrar ou não do motorista"
          border={awaiting > 0 ? "var(--color-status-warning)" : undefined}
          pressed={discountFilter === "aguardando"}
          onClick={() => pick({ desconto: "aguardando" })}
          ariaLabel={`Aguardando decisão: ${awaiting} — filtrar a lista`}
        />
        <KpiStatCard
          icon={ClipboardList}
          iconColor="var(--color-status-audit)"
          iconBg={tint("var(--color-status-audit)")}
          value={countBy("registrado").toLocaleString("pt-BR")}
          label="Registrados"
          hint="aguardando tratativa"
          pressed={statusFilter === "registrado" && !discountFilter}
          onClick={() => pick({ situacao: "registrado" })}
          ariaLabel={`Registrados: ${countBy("registrado")} — filtrar a lista`}
        />
        <KpiStatCard
          icon={Wrench}
          iconColor="var(--color-status-warning)"
          iconBg={tint("var(--color-status-warning)")}
          value={countBy("em_tratativa").toLocaleString("pt-BR")}
          label="Em tratativa"
          hint="em reparo ou negociação"
          pressed={statusFilter === "em_tratativa" && !discountFilter}
          onClick={() => pick({ situacao: "em_tratativa" })}
          ariaLabel={`Em tratativa: ${countBy("em_tratativa")} — filtrar a lista`}
        />
        <KpiStatCard
          icon={CheckCircle2}
          iconColor="var(--color-status-success)"
          iconBg={tint("var(--color-status-success)")}
          value={countBy("resolvido").toLocaleString("pt-BR")}
          label="Resolvidos"
          hint="com custo real"
          pressed={statusFilter === "resolvido" && !discountFilter}
          onClick={() => pick({ situacao: "resolvido" })}
          ariaLabel={`Resolvidos: ${countBy("resolvido")} — filtrar a lista`}
        />
      </div>

      <div style={costStripStyle} aria-label="Custos da seleção">
        <span>Na seleção:</span>
        <span>
          Custo estimado <span style={costValueStyle}>{formatValor(sumOf(listed, (damage) => damage.custoEstimado))}</span>
        </span>
        <span>
          Custo real <span style={costValueStyle}>{formatValor(sumOf(listed, (damage) => damage.custoReal))}</span>
        </span>
      </div>

      <div style={filterRowStyle}>
        <div style={statusRowStyle}>
          {STATUS_TABS.map((tab) => (
            <Button key={tab.value} type="button" size="sm" variant={dense.status === tab.value ? "primary" : "ghost"} aria-pressed={dense.status === tab.value} onClick={() => dense.setStatus(tab.value)}>
              {tab.label}
            </Button>
          ))}
        </div>
        <div style={filterGroupStyle}>
          <div style={filterFieldStyle}>
            <Select label="Gravidade" value={gravidadeFilter ?? ""} onChange={(event) => setParams({ gravidade: event.target.value })}>
              <option value="">Todas as gravidades</option>
              {DAMAGE_GRAVIDADE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div style={filterFieldStyle}>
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
      </div>

      <Card
        title="Danos"
        action={
          <span style={countStyle}>
            {dense.total} registro(s) · pela data do dano
            {pagination.total > items.length ? ` · janela: primeiros ${items.length} de ${pagination.total}` : ""}
          </span>
        }
      >
        <FilterChip label={dense.search || null} onClear={() => { dense.setSearch(""); setOpenKey(null); }} />
        <FilterChip label={activeFilterLabel} clearLabel="Limpar o filtro da lista" onClear={() => setParams({ situacao: "", desconto: "" })} />

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {failedWithoutData && !loading ? (
          <StatePanel
            tone="error"
            title="Não foi possível carregar os danos"
            detail="A consulta ao servidor falhou. Nada foi alterado. Tente de novo em instantes."
            actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />}
            embedded
          />
        ) : null}

        {!loading && !failedWithoutData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            title="Nenhum dano encontrado"
            detail={
              dense.hasActiveFilters || hasExtraFilters
                ? "Ajuste a busca, a situação, a gravidade ou a viatura para encontrar danos."
                : "Registre o primeiro dano para acompanhar gravidade, custos e fotos da frota."
            }
            embedded
          />
        ) : null}

        {!failedWithoutData && dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(damage) => damage.id}
              columns={tight ? columns.filter((column) => !["vehicle", "workOrder", "driver", "data", "custoEstimado"].includes(column.key)).map((column) => ({ ...column, width: undefined })) : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              expandedKey={openKey}
              onRowClick={(damage) => setOpenKey((current) => (current === damage.id ? null : damage.id))}
              cellTitle={cellTitle}
              renderDetail={(damage) => (
                <DamageRowDetail
                  damage={damage}
                  context={context}
                  vehicleLabel={resolveVehicleName(damage.vehicleId)}
                  workOrderCode={damage.workOrderId ? resolveWorkOrderCode(damage.workOrderId) : undefined}
                  driverName={driverLabel(damage)}
                  responsibleName={damage.responsibleOperatorProfileId ? responsibleById.get(damage.responsibleOperatorProfileId) ?? null : null}
                  currentUserId={currentUserId}
                  canApproveDiscount={canApproveDiscount}
                  canUpdate={canUpdate}
                  busy={busyId === damage.id}
                  openingEdit={openingEditId === damage.id}
                  onPhotos={() => setPhotos(damage)}
                  onEdit={() => void openEdit(damage)}
                  onTransition={(transition) => void applyTransition(damage, transition)}
                  onToggleActive={() => void toggleActive(damage)}
                  onDecided={afterDecision}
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

      {formOpen ? (
        <DamageFormModal
          key={editing?.id ?? "new"}
          damage={editing}
          vehicles={vehicles}
          workOrders={workOrders}
          operatorProfiles={operatorProfiles}
          detailRead={editingRead}
          context={context}
          onClose={closeForm}
          onSaved={() => {
            closeForm();
            void refresh();
          }}
        />
      ) : null}

      {photos ? (
        <DamageDetailModal
          key={photos.id}
          damage={photos}
          vehicleLabel={resolveVehicleName(photos.vehicleId)}
          workOrderCode={photos.workOrderId ? resolveWorkOrderCode(photos.workOrderId) : undefined}
          responsibleName={photos.responsibleOperatorProfileId ? responsibleById.get(photos.responsibleOperatorProfileId) ?? null : null}
          canUpload={canUpdate}
          canDelete={canUpdate}
          context={context}
          onClose={() => setPhotos(null)}
          onChanged={() => void refresh()}
        />
      ) : null}
    </section>
  );
}

// Detalhe aberto LOGO ABAIXO da linha (D-PADRAO-BLOCOS-CLICAVEIS): propriedades, a decisão do desconto e as ações.
// Busca o detalhe (`GET /:id`): só ele traz quem registrou (desliga a decisão para o registrante) e o LANÇADO.
function DamageRowDetail({
  damage,
  context,
  vehicleLabel,
  workOrderCode,
  driverName,
  responsibleName,
  currentUserId,
  canApproveDiscount,
  canUpdate,
  busy,
  openingEdit,
  onPhotos,
  onEdit,
  onTransition,
  onToggleActive,
  onDecided,
}: {
  readonly damage: Damage;
  readonly context: Parameters<typeof getDamage>[0];
  readonly vehicleLabel?: string;
  readonly workOrderCode?: string;
  readonly driverName: string;
  readonly responsibleName: string | null;
  readonly currentUserId: string | null;
  readonly canApproveDiscount: boolean;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly openingEdit: boolean;
  readonly onPhotos: () => void;
  readonly onEdit: () => void;
  readonly onTransition: (transition: DamageTransition) => void;
  readonly onToggleActive: () => void;
  readonly onDecided: (message: string) => void;
}) {
  const [fresh, setFresh] = useState<Damage | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFresh(null);
    setLoadFailed(false);
    getDamage(context, damage.id)
      .then((loaded) => {
        if (active) setFresh(loaded ?? null);
        if (active && !loaded) setLoadFailed(true);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
    // Recarrega quando a lista traz uma versão nova do dano (depois de decidir ou editar).
  }, [context, damage.id, damage.updatedAt, damage.discountStatus]);

  const current = fresh ?? damage;
  const fields: Array<[string, string]> = [
    ["Descrição", current.descricao],
    ["Viatura", vehicleLabel ?? "—"],
    ["OS de origem", workOrderCode ?? (current.workOrderId ? "OS vinculada" : "—")],
    ["Data", formatDamageDate(current.data)],
    ["Motorista que estava", current.discountStatus === "no_driver" ? "Em garagem — sem motorista" : driverName],
    ["Custo estimado", formatValor(current.custoEstimado)],
    ["Custo real", formatValor(current.custoReal)],
  ];
  if (fresh && currentUserId && fresh.createdBy === currentUserId) fields.push(["Registrado por", "Você"]);

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          {fields.map(([label, value]) => (
            <DetailProp key={label} label={label}>
              {value}
            </DetailProp>
          ))}
        </div>
        <div className="pat-ab-detail-col">
          {fresh ? (
            <DamageDiscountDecisionPanel
              key={fresh.id}
              damage={fresh}
              responsibleName={responsibleName}
              canApproveDiscount={canApproveDiscount}
              currentUserId={currentUserId}
              context={context}
              onDecided={onDecided}
            />
          ) : loadFailed ? (
            <p role="alert" style={mutedStyle}>
              Não foi possível carregar a decisão do desconto deste dano. Feche e abra a linha de novo.
            </p>
          ) : (
            <Skeleton lines={3} />
          )}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        <Button type="button" size="sm" variant="secondary" onClick={onPhotos}>
          <Eye size={14} aria-hidden /> Detalhes e fotos
        </Button>
        {canUpdate ? (
          <>
            <Button type="button" size="sm" variant="secondary" disabled={openingEdit} onClick={onEdit}>
              <Pencil size={14} aria-hidden /> {openingEdit ? "Abrindo…" : "Editar"}
            </Button>
            <StatusTransitionMenu damage={current} disabled={busy} onPick={onTransition} />
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onToggleActive}>
              {current.isActive ? <Archive size={14} aria-hidden /> : <ArchiveRestore size={14} aria-hidden />}
              {current.isActive ? "Desativar" : "Reativar"}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

// Menu de transição: só oferece as próximas situações válidas a partir da atual (registrado→em_tratativa→resolvido).
function StatusTransitionMenu({
  damage,
  disabled,
  onPick,
}: {
  readonly damage: Damage;
  readonly disabled: boolean;
  readonly onPick: (transition: DamageTransition) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);
  const transitions = getValidDamageTransitions(damage.status);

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
            aria-label={`Próxima situação do dano ${formatDamageDate(damage.data)}`}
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

export default DanosPage;
