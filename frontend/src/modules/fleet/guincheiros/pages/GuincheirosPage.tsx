import { Building2, CheckCircle2, List, MapPin, PauseCircle, Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DENSE_LIST_FETCH_LIMIT, DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { isMockMode } from "../../../../config/env";
import { createLatestRequestGate } from "../../../../hooks/latestRequestGate";
import { useAuth } from "../../../../providers/AuthProvider";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import { getGuincheiroStatusLabel, getGuincheiroStatusTone } from "../guincheiros.adapter";
import { getGuincheiro, readsWholeCompany } from "../guincheiros.service";
import type { GuincheiroItem, GuincheirosFilters } from "../guincheiros.types";
import { readTowDriverEquipment, usualEquipmentText, type TowDriverEquipment } from "../equipment";
import { useTowDriverRead } from "../../../users/user-as-tow-driver-access";
import { GuincheiroFormModal } from "../components/GuincheiroFormModal";
import { useGuincheiros } from "../useGuincheiros";

// Filtros estáveis: busca/paginação client-side na dense-list; o backend recebe só a janela (`limit`).
const STABLE_FILTERS: GuincheirosFilters = { search: "", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
type SummaryFilter = "all" | "active" | "inactive" | "incomplete";
const SUMMARY_FILTER_LABELS: Record<Exclude<SummaryFilter, "all">, string> = {
  active: "Ativos",
  inactive: "Inativos",
  incomplete: "Falta completar",
};

export function GuincheirosPage() {
  const { can } = usePermissions();
  const canRead = can("tow_drivers:read");
  // M-14 (B-CADASTROS-COMPLETOS F9): o predicado único de escrita — mesmo critério da rota (tow_drivers:create).
  const canCreateTowDriver = can("tow_drivers:create");
  const canUpdate = can("tow_drivers:update");
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  const { items, pagination, loading, error, lastUpdatedAt, refresh } = useGuincheiros(STABLE_FILTERS);
  const suppliers = useSuppliers(STABLE_SUPPLIER_FILTERS);
  const yards = useYards(STABLE_YARD_FILTERS);

  const [foundId, setFoundId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<GuincheiroItem | null>(null);
  const [summaryFilter, setSummaryFilter] = useState<SummaryFilter>("all");
  const [details, setDetails] = useState<Record<string, GuincheiroItem>>({});
  const [detailFailedId, setDetailFailedId] = useState<string | null>(null);

  const [wholeCompany, setWholeCompany] = useState<{ readonly tenantId: string; readonly value: boolean } | null>(() => (isMockMode() ? { tenantId: activeContext?.tenantId ?? "", value: true } : null));
  const [editError, setEditError] = useState<string | null>(null);
  const editRequest = useRef(createLatestRequestGate()).current;
  const savedVersion = useRef(0);

  const tenantId = activeContext?.tenantId ?? "";
  const tenantRef = useRef(tenantId);
  tenantRef.current = tenantId;
  const lastTenant = useRef(tenantId);
  useEffect(() => {
    if (lastTenant.current === tenantId) return;
    // Outra organização na mesma sessão: nada da anterior fica de pé.
    lastTenant.current = tenantId;
    setFoundId(null);
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
    setDetails({});
    setDetailFailedId(null);
    setSummaryFilter("all");
    setEditError(null);
    editRequest.invalidate();
  }, [tenantId, editRequest]);

  // O alcance é da organização ativa: a resposta de outra organização nunca vale.
  const reachesAll = wholeCompany?.tenantId === tenantId && wholeCompany.value;
  const listError = suppliers.error || yards.error;

  const supplierById = useMemo(() => new Map(suppliers.items.map((supplier) => [supplier.id, supplier.name])), [suppliers.items]);
  const yardById = useMemo(() => new Map(yards.items.map((yard) => [yard.id, yard.name])), [yards.items]);
  // B-CADASTROS-COMPLETOS (F7): o nome também é critério — guincheiro sem nome conta como "Falta completar".
  const isComplete = (item: GuincheiroItem) => Boolean(item.fullName?.trim()) && Boolean(item.supplierId) && Boolean(item.yardId);
  const counts = useMemo(
    () => ({
      all: items.length,
      active: items.filter((item) => item.isActive).length,
      inactive: items.filter((item) => !item.isActive).length,
      incomplete: items.filter((item) => !isComplete(item)).length,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items],
  );
  const summarizedItems = useMemo(() => {
    return items.filter((item) => {
      if (summaryFilter === "active") return item.isActive;
      if (summaryFilter === "inactive") return !item.isActive;
      if (summaryFilter === "incomplete") return !isComplete(item);
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, summaryFilter]);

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

  // Sem `provider_vehicles:read` a consulta nem sai; a recusa do servidor vale o mesmo.
  const canReadEquipment = can("provider_vehicles:read");
  const equipmentRead = useTowDriverRead(context, canRead && canReadEquipment && Boolean(activeContext), readTowDriverEquipment);
  const equipment: TowDriverEquipment = canReadEquipment ? equipmentRead : { status: "denied", retry: equipmentRead.retry };

  useEffect(() => {
    if (!activeContext || !(canCreateTowDriver || canUpdate)) return;
    let alive = true;
    const askedFor = activeContext.tenantId;
    void readsWholeCompany(context).then((value) => {
      if (alive) setWholeCompany({ tenantId: askedFor, value });
    });
    return () => {
      alive = false;
    };
  }, [activeContext, canCreateTowDriver, canUpdate, context]);

  const narrowList = useNarrowScreen("(max-width: 830px)");
  const columns: DenseColumn<GuincheiroItem>[] = [
    { key: "fullName", header: "Nome", width: "1fr", sortable: true, sortValue: (item) => item.fullName ?? "", render: (item) => <strong title={item.fullName ?? ""}>{item.fullName ?? "—"}</strong> },
    { key: "supplier", header: "Fornecedor", width: "160px", sortable: true, sortValue: (item) => supplierById.get(item.supplierId ?? "") ?? "", render: (item) => <span title={supplierById.get(item.supplierId ?? "")}>{supplierById.get(item.supplierId ?? "") ?? "—"}</span> },
    { key: "yard", header: "Pátio", width: narrowList ? "29%" : "120px", sortable: true, sortValue: (item) => yardById.get(item.yardId ?? "") ?? "", render: (item) => <span title={yardById.get(item.yardId ?? "")}>{yardById.get(item.yardId ?? "") ?? "—"}</span> },
    { key: "isActive", header: "Situação", width: narrowList ? "21%" : "104px", sortable: true, sortValue: (item) => (item.isActive ? 1 : 0), render: (item) => <Chip tone={getGuincheiroStatusTone(item.isActive)}>{getGuincheiroStatusLabel(item.isActive)}</Chip> },
  ];

  const foundItem = summarizedItems.find((item) => item.id === foundId);
  const dense = useDenseList({
    items: foundItem ? [foundItem] : summarizedItems,
    sourceTotal: foundItem ? null : pagination.total,
    columns,
    filter: (source, values) => {
      const query = values.search.toLocaleLowerCase("pt-BR").trim();
      return source.filter((item) =>
        [item.fullName, supplierById.get(item.supplierId ?? "") ?? "", yardById.get(item.yardId ?? "") ?? ""]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase("pt-BR")
          .includes(query),
      );
    },
    defaultSort: { key: "fullName", dir: "asc" },
  });

  const stale = Boolean(error && items.length > 0);

  function selectSummary(next: SummaryFilter) {
    setFoundId(null);
    setExpandedId(null);
    setSummaryFilter(summaryFilter === next ? "all" : next);
  }

  const activeFilterLabel = summaryFilter !== "all" ? SUMMARY_FILTER_LABELS[summaryFilter] : null;
  const anyFilter = activeFilterLabel !== null;

  function openCreate() {
    editRequest.invalidate();
    setEditing(null);
    setModalOpen(true);
  }

  const loadDetail = useCallback(async (item: GuincheiroItem, force = false): Promise<GuincheiroItem> => {
    const cached = details[item.id];
    if (cached && !force) return cached;
    const startedIn = tenantRef.current;
    const version = savedVersion.current;
    const detail = await getGuincheiro(context, item.id);
    if (force && !detail) return item;
    const resolved = detail ?? item;
    if (tenantRef.current === startedIn && savedVersion.current === version) setDetails((current) => ({ ...current, [item.id]: resolved }));
    return resolved;
  }, [context, details]);

  const toggleDetail = useCallback(async (item: GuincheiroItem, keepOpen = false) => {
    if (!keepOpen && expandedId === item.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(item.id);
    setDetailFailedId(null);
    const startedIn = tenantRef.current;
    try {
      await loadDetail(item);
    } catch {
      // A linha continua utilizável mesmo sem o detalhe carregado.
      if (tenantRef.current === startedIn) setDetailFailedId(item.id);
    }
  }, [expandedId, loadDetail]);

  const paletteSource = useCallback((search: string) => {
    const term = search.toLocaleLowerCase("pt-BR");
    return summarizedItems.filter((item) => item.fullName && [item.fullName, supplierById.get(item.supplierId ?? ""), yardById.get(item.yardId ?? "")]
      .filter(Boolean).join(" ").toLocaleLowerCase("pt-BR").includes(term))
      .map((item) => ({
        id: item.id,
        label: [item.fullName, supplierById.get(item.supplierId ?? "")].filter(Boolean).join(" · "),
        open: () => {
          setFoundId(item.id);
          dense.setSearch("");
          void toggleDetail(item, true);
        },
      }));
  }, [dense.setSearch, summarizedItems, supplierById, yardById, toggleDetail]);
  usePaletteSource(canRead && activeContext && !loading && !error ? paletteSource : null);

  // Editar relê do servidor: o que está aberto pode ter mudado desde que a linha foi expandida. Resposta atrasada,
  // ou de outra organização, é descartada.
  async function openEdit(item: GuincheiroItem) {
    setEditError(null);
    const ticket = editRequest.begin();
    const startedIn = tenantRef.current;
    try {
      const fresh = await getGuincheiro(context, item.id);
      if (!editRequest.isLatest(ticket) || tenantRef.current !== startedIn) return;
      if (!fresh) {
        setEditError("Não foi possível ler o guincheiro para editar. Tente de novo.");
        return;
      }
      setDetails((current) => ({ ...current, [item.id]: fresh }));
      setEditing(fresh);
      setModalOpen(true);
    } catch {
      if (!editRequest.isLatest(ticket) || tenantRef.current !== startedIn) return;
      setEditError("Não foi possível ler o guincheiro para editar. Tente de novo.");
    }
  }

  function refreshAll() {
    void refresh();
  }

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        <PageHeader kicker="Cadastros" title="Guincheiros" subtitle="Motoristas terceirizados dos fornecedores." />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar guincheiros. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Cadastros"
        title="Guincheiros"
        subtitle="Motoristas terceirizados dos fornecedores."
        actions={
          <>
            {canCreateTowDriver && reachesAll ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Novo guincheiro
              </button>
            ) : null}
          </>
        }
      />
      {stale ? (
        <div aria-label="Dados desatualizados">
          <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} />
        </div>
      ) : null}
      <div className="pat-kpi-row pat-kpi-row--4" role="group" aria-label="Cadastro" aria-busy={loading || undefined}>
        <KpiStatCard icon={List} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={error && !items.length ? "—" : counts.all} label="Todos" hint="guincheiros cadastrados" pressed={!anyFilter} onClick={() => selectSummary("all")} />
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={error && !items.length ? "—" : counts.active} label="Ativos" hint="aptos para operação" pressed={summaryFilter === "active"} onClick={() => selectSummary("active")} />
        <KpiStatCard icon={PauseCircle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={error && !items.length ? "—" : counts.inactive} label="Inativos" hint="fora de operação" pressed={summaryFilter === "inactive"} onClick={() => selectSummary("inactive")} />
        <KpiStatCard icon={MapPin} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={error && !items.length ? "—" : counts.incomplete} label="Falta completar" hint="sem nome, fornecedor ou pátio" pressed={summaryFilter === "incomplete"} onClick={() => selectSummary("incomplete")} />
      </div>
      <Card title="Guincheiros cadastrados" action={<span>{dense.truncated ? `mostrando os primeiros ${items.length} de ${dense.sourceTotal} — refine a busca` : `${dense.total} registro(s)`}</span>}>
        {listError ? (
          <div role="alert">
            <Alert title="Não foi possível carregar fornecedores ou pátios" tone="danger">
              Os nomes podem aparecer em branco. Atualize a página para tentar de novo.
            </Alert>
          </div>
        ) : null}
        {editError ? (
          <div role="alert">
            <Alert title="Não foi possível abrir a edição" tone="danger">
              {editError}
            </Alert>
          </div>
        ) : null}
        <FilterChip label={foundItem?.fullName ?? null} onClear={() => { setFoundId(null); setExpandedId(null); }} />
        <FilterChip label={activeFilterLabel} onClear={() => selectSummary("all")} />
        {loading && summarizedItems.length === 0 ? (
          <>
            <span className="sr-only">Carregando</span>
            <Skeleton lines={7} />
          </>
        ) : null}
        {!loading && error && !stale ? (
          <StatePanel embedded tone="error" title="Não foi possível carregar os guincheiros" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => refreshAll()} />} />
        ) : null}
        {!loading && !error && dense.total === 0 ? (
          <StatePanel embedded tone="empty" title={anyFilter ? "Nenhum guincheiro neste filtro" : "Nenhum guincheiro cadastrado"} detail={anyFilter ? "Selecione outro filtro." : "Cadastre o primeiro guincheiro da frota."} />
        ) : null}
        {dense.total > 0 ? (
          <>
            <div className="reboques-table-scroll">
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.id}
              columns={narrowList ? columns.filter((column) => column.key !== "supplier") : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => void toggleDetail(item)}
              expandedKey={expandedId}
              renderDetail={(item) => <GuincheiroDetail item={details[item.id] ?? item} pendingText={details[item.id] ? null : detailFailedId === item.id ? "Não foi possível carregar" : "Carregando…"} equipmentText={usualEquipmentText(details[item.id]?.usualVehicleId, equipment)} supplierName={supplierById.get(item.supplierId ?? "") ?? "—"} yardName={yardById.get((details[item.id] ?? item).yardId ?? "") ?? "—"} canUpdate={canUpdate && reachesAll} onEdit={() => void openEdit(item)} />}
            />
            </div>
            <DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} />
          </>
        ) : null}
      </Card>
      {modalOpen ? (
        <GuincheiroFormModal
          key={`${tenantId}:${editing?.id ?? "novo"}`}
          guincheiro={editing}
          context={context}
          equipment={equipment}
          onClose={() => setModalOpen(false)}
          onSaved={(saved) => {
            if (tenantRef.current !== tenantId) return;
            setModalOpen(false);
            setEditing(null);
            savedVersion.current += 1;
            editRequest.invalidate();
            setExpandedId(null);
            setDetails({});
            const row = saved ?? editing;
            if (row) void loadDetail(row, true).catch(() => undefined);
            refreshAll();
          }}
        />
      ) : null}
    </section>
  );
}

function GuincheiroDetail({ item, pendingText, equipmentText, supplierName, yardName, canUpdate, onEdit }: { readonly item: GuincheiroItem; readonly pendingText: string | null; readonly equipmentText: string; readonly supplierName: string; readonly yardName: string; readonly canUpdate: boolean; readonly onEdit: () => void }) {
  // B-CADASTROS-COMPLETOS (F7): os três critérios — nome, fornecedor e pátio — contam para "completo".
  const missingFields = [!item.fullName?.trim() ? "nome" : null, !item.supplierId ? "fornecedor" : null, !item.yardId ? "pátio" : null].filter(Boolean) as string[];
  const missing = missingFields.length > 0;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailField label="Nome">{item.fullName ?? "—"}</DetailField>
          <DetailField label="Situação">{getGuincheiroStatusLabel(item.isActive)}</DetailField>
          <DetailField label="Conta de acesso">{item.userId ? "Ligada a um usuário do sistema" : "Sem usuário ligado"}</DetailField>
        </div>
        <div className="pat-ab-detail-col">
          <DetailField label="Fornecedor">{supplierName}</DetailField>
          <DetailField label="Pátio">{item.yardId === undefined ? pendingText ?? "—" : yardName}</DetailField>
          <DetailField label="Equipamento usual">{pendingText ?? equipmentText}</DetailField>
        </div>
      </div>
      {missing ? (
        <p role="note">
          <Building2 size={14} aria-hidden /> Cadastro incompleto: {missingFields.length > 1 ? `faltam ${missingFields.slice(0, -1).join(", ")} e ${missingFields.at(-1)}` : `falta ${missingFields[0]}`}. Edite para completar.
        </p>
      ) : null}
      <div className="pat-ab-detail-actions">
        {canUpdate ? (
          <Button size="sm" variant="secondary" onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function DetailField({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

export default GuincheirosPage;