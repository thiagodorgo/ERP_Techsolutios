import { Ban, CheckCircle2, FileText, Pencil, Phone, RotateCcw, UserPlus, UserX } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseListControls } from "../../../../components/dense-list";
import { ActivePill, DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { formatPhoneBr } from "../../../../lib/mascaras-br";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { PartyFinance } from "../../../finance/linked-records/PartyFinance";
import { CustomerFormModal } from "../components/CustomerFormModal";
import { formatCustomerDate, formatCustomerLocation, getCustomerStatusLabel } from "../customers.adapter";
import { getCustomer, listCustomersFromApi, updateCustomer } from "../customers.service";
import type { Customer, CustomerListSummary, CustomersApiContext, CustomersFilters, CustomersStatusFilter } from "../customers.types";
import { useCustomers } from "../useCustomers";

const SUMMARY_QUERY: CustomersFilters = { search: "", isActive: "all", limit: 1, includeSummary: true };
const SORTABLE_KEYS = ["name", "location", "status"];
const DEFAULT_SORT = { key: "name", dir: "asc" } as const;

const STATUS_TABS: readonly { value: CustomersStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

type CardFilter = "active" | "inactive" | "no-document" | "no-phone";
type Location = CustomerListSummary["locations"][number];
type ListFilter =
  | { readonly kind: "card"; readonly value: CardFilter }
  | { readonly kind: "city"; readonly value: string; readonly location: Location }
  | { readonly kind: "customer"; readonly value: string; readonly name: string };

const CARD_LABELS: Record<CardFilter, string> = { active: "Ativos", inactive: "Inativos", "no-document": "Sem documento", "no-phone": "Sem telefone" };
const SUMMARY_FIELDS = { active: "active", inactive: "inactive", "no-document": "noDocument", "no-phone": "noPhone" } as const;
const TOP_CITIES = 8;

/** Trocar de organização recomeça a tela: nada da anterior fica na lista, no filtro ou na janela aberta. */
export function ClientesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const scope = JSON.stringify([session?.sessionId, session?.user.id, activeContext?.tenantId, activeContext?.branchId, activeContext?.role, activeContext?.permissions]);
  return <ClientesScreen key={scope} />;
}

function ClientesScreen() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const canRead = permissions.includes("customers:read");
  const canCreate = permissions.includes("customers:create");
  const canUpdate = permissions.includes("customers:update");
  const dense = useDenseListControls({ sortableKeys: SORTABLE_KEYS, defaultSort: DEFAULT_SORT });
  const [filter, setFilter] = useState<ListFilter | null>(null);
  const { search, status, page, pageSize, sort } = dense;
  const query = useMemo<CustomersFilters>(() => {
    const card = filter?.kind === "card" ? filter.value : undefined;
    return {
      search,
      isActive: card === "active" || card === "inactive" ? card : status,
      sort: sort?.key,
      direction: sort?.dir,
      limit: pageSize,
      offset: (page - 1) * pageSize,
      customerId: filter?.kind === "customer" ? filter.value : undefined,
      city: filter?.kind === "city" ? filter.location.city : undefined,
      state: filter?.kind === "city" ? filter.location.state : undefined,
      withoutDocument: card === "no-document",
      withoutPhone: card === "no-phone",
    };
  }, [filter, page, pageSize, search, sort, status]);
  const list = useCustomers(query, canRead);
  const dashboard = useCustomers(SUMMARY_QUERY, canRead);
  const { items: fetched, pagination, loading, error, source } = list;
  const reloadList = list.refresh;
  const reloadDashboard = dashboard.refresh;
  const refresh = useCallback(async (background = false) => {
    await Promise.all([reloadList(background), reloadDashboard(background)]);
  }, [reloadList, reloadDashboard]);
  useAutoRefresh(refresh, { enabled: canRead && Boolean(activeContext) });
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Última leitura boa: se a atualização falhar, a lista continua na tela com a faixa de dados desatualizados.
  // O registro salvo entra nela na hora, para a próxima edição não partir do valor velho.
  const failed = source === "fallback";
  const { rows: items, total, kept, applySaved } = useKeptList<Customer>({
    items: fetched,
    total: pagination.total,
    failed,
    scope: JSON.stringify([query, canRead, source === "denied"]),
  });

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

  const noData = failed && items.length === 0;
  const shown = (card: CardFilter) => dashboard.summary?.[SUMMARY_FIELDS[card]] ?? "—";
  const cities = useMemo(() => (dashboard.summary?.locations ?? [])
    .map((location) => ({
      location,
      label: formatCustomerLocation(location),
      key: JSON.stringify([location.city, location.state]),
    }))
    .filter(({ label }) => label !== "—")
    .sort((a, b) => b.location.count - a.location.count || a.label.localeCompare(b.label, "pt-BR"))
    .slice(0, TOP_CITIES), [dashboard.summary]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const setPage = dense.setPage;
  useEffect(() => {
    if (!loading && source === "api" && page > totalPages) setPage(totalPages);
  }, [loading, page, setPage, source, totalPages]);

  function keepSaved(saved?: Customer) {
    if (saved && items.some((row) => row.id === saved.id)) applySaved(saved);
  }

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(customer: Customer) {
    setEditing(customer);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  async function toggleActive(customer: Customer) {
    setBusyId(customer.id);
    setActionError(null);
    try {
      const saved = await updateCustomer(context, customer.id, { isActive: !customer.isActive });
      keepSaved(saved ?? undefined);
      await refresh();
    } catch {
      setActionError(`Não foi possível ${customer.isActive ? "desativar" : "reativar"} o cliente ${customer.name}. Tente novamente.`);
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<Customer>[] = [
    { key: "name", header: "Nome", width: "26%", sortable: true, render: (customer) => customer.name },
    { key: "document", header: "Documento", width: "23%", tabular: true, render: (customer) => customer.document ?? "—" },
    { key: "phone", header: "Telefone", width: "20%", tabular: true, render: (customer) => formatPhoneBr(customer.phone) || "—" },
    { key: "location", header: "Cidade/UF", width: "17%", sortable: true, render: (customer) => formatCustomerLocation(customer) },
    {
      key: "status",
      header: "Situação",
      width: "14%",
      sortable: true,
      render: (customer) => <ActivePill active={customer.isActive} label={getCustomerStatusLabel(customer.isActive)} />,
    },
  ];

  function applyFilter(next: ListFilter | null) {
    setFilter((current) => (current && next && current.kind === next.kind && current.value === next.value ? null : next));
    setExpandedId(null);
    if (next?.kind === "card" && (next.value === "active" || next.value === "inactive")) dense.setStatus("all");
    else dense.setPage(1);
  }

  const searchAcrossStatuses = dense.searchAcrossStatuses;
  const findCustomers = useCallback(async (search: string) => {
    const result = await listCustomersFromApi(context, { search, limit: 7, sort: "name" });
    if (result.source === "fallback" || result.source === "denied") throw new Error(result.fallbackReason);

    const suggestions = result.items.map(({ id, name }) => ({
      id,
      label: name,
      open: () => {
        setFilter({ kind: "customer", value: id, name });
        setExpandedId(id);
        searchAcrossStatuses("");
      },
    }));
    const matches = result.pagination.total;
    if (matches > 1) {
      suggestions.unshift({
        id: "all-customers",
        label: `Ver todos os ${matches.toLocaleString("pt-BR")} clientes`,
        open: () => {
          setFilter(null);
          setExpandedId(null);
          searchAcrossStatuses(search);
        },
      });
    }
    return suggestions;
  }, [context, searchAcrossStatuses]);
  usePaletteSource(canRead && source !== "denied" ? findCustomers : null, 1);

  const pressed = (card: CardFilter) => filter?.kind === "card" && filter.value === card;

  const filterLabel = filter?.kind === "card" ? CARD_LABELS[filter.value]
    : filter?.kind === "city" ? `Cidade: ${formatCustomerLocation(filter.location)}`
    : filter?.kind === "customer" ? (items[0]?.name ?? filter.name)
    : dense.search || null;

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Clientes"
      subtitle="Cadastro central de clientes da organização — contato, endereço e situação de atendimento."
      actions={
        canRead && source !== "denied" && canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
            <UserPlus size={15} aria-hidden /> Novo cliente
          </button>
        ) : null
      }
    />
  );

  if (!canRead || source === "denied") {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de clientes. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {failed && !noData ? <StaleDataBanner lastUpdatedAt={kept?.at ?? null} onRetry={() => void refresh()} /> : null}
      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown("active")} label="Ativos" pressed={pressed("active")} onClick={() => applyFilter({ kind: "card", value: "active" })} />
        <KpiStatCard icon={UserX} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={shown("inactive")} label="Inativos" pressed={pressed("inactive")} onClick={() => applyFilter({ kind: "card", value: "inactive" })} />
        <KpiStatCard icon={FileText} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown("no-document")} label="Sem documento" pressed={pressed("no-document")} onClick={() => applyFilter({ kind: "card", value: "no-document" })} />
        <KpiStatCard icon={Phone} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown("no-phone")} label="Sem telefone" pressed={pressed("no-phone")} onClick={() => applyFilter({ kind: "card", value: "no-phone" })} />
      </div>

      {cities.length > 0 ? (
        <Card title="Clientes por cidade">
          <ProportionBars
            ariaLabel="Clientes por cidade"
            pressedKey={filter?.kind === "city" ? filter.value : null}
            onSelect={(key) => {
              const city = cities.find((entry) => entry.key === key);
              if (city) applyFilter({ kind: "city", value: city.key, location: city.location });
            }}
            items={cities.map(({ key, label, location }) => ({ key, label, value: location.count, displayValue: String(location.count), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => { if (filter) applyFilter(null); else dense.setSearch(""); }} />

      <Card title="Clientes cadastrados" action={<span>{noData || (loading && items.length === 0) ? "—" : `${total} ${total === 1 ? "registro" : "registros"}`}</span>}>
        <div className="pat-os-tabs" role="tablist" aria-label="Filtrar clientes por situação">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={dense.status === tab.value}
              className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              onClick={() => {
                setExpandedId(null);
                if (filter?.kind === "customer" || (filter?.kind === "card" && (filter.value === "active" || filter.value === "inactive"))) setFilter(null);
                dense.setStatus(tab.value);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}
        {!loading && noData ? (
          <StatePanel
            embedded
            tone="error"
            title="Não foi possível carregar os clientes"
            detail={error ?? "Tente novamente em instantes."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}
        {!loading && !failed && total === 0 ? (
          <StatePanel
            embedded
            tone="empty"
            title={filter || dense.hasActiveFilters ? "Nenhum cliente neste filtro" : "Nenhum cliente cadastrado"}
            detail={filter || dense.hasActiveFilters ? "Tire o filtro ou ajuste a busca para encontrar clientes." : "Cadastre o primeiro cliente para começar a atender."}
          />
        ) : null}

        {items.length > 0 ? (
          <>
            <DenseTable
              rows={items}
              keyForRow={(customer) => customer.id}
              columns={columns}
              detailColumnWidth={32}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={(customer, key) => ({ name: customer.name, document: customer.document ?? undefined, phone: formatPhoneBr(customer.phone) || undefined, location: formatCustomerLocation(customer) })[key]}
              onRowClick={(customer) => setExpandedId((current) => (current === customer.id ? null : customer.id))}
              expandedKey={expandedId}
              renderDetail={(customer) => (
                <CustomerDetail
                  customer={customer}
                  context={context}
                  canUpdate={canUpdate}
                  canReadOrders={permissions.includes("work_orders:read")}
                  busy={busyId === customer.id}
                  onEdit={openEdit}
                  onToggle={() => void toggleActive(customer)}
                />
              )}
            />
            <DenseListPagination
              page={dense.page}
              pageSize={dense.pageSize}
              pageSizeOptions={dense.pageSizeOptions}
              total={total}
              totalPages={totalPages}
              pageStart={pagination.offset + 1}
              pageEnd={pagination.offset + items.length}
              onPageChange={dense.setPage}
              onPageSizeChange={dense.setPageSize}
            />
          </>
        ) : null}
      </Card>

      {modalOpen ? (
        <CustomerFormModal
          key={editing?.id ?? "new"}
          customer={editing}
          context={context}
          onClose={closeModal}
          onSaved={(saved) => {
            keepSaved(saved);
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

// Endereço, CEP e observações não vêm na lista: o detalhe aberto lê o cadastro completo.
function CustomerDetail({
  customer,
  context,
  canUpdate,
  canReadOrders,
  busy,
  onEdit,
  onToggle,
}: {
  readonly customer: Customer;
  readonly context: CustomersApiContext;
  readonly canUpdate: boolean;
  readonly canReadOrders: boolean;
  readonly busy: boolean;
  readonly onEdit: (customer: Customer) => void;
  readonly onToggle: () => void;
}) {
  const [full, setFull] = useState<Customer | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    getCustomer(context, customer.id).then(
      (next) => {
        if (!live) return;
        setFull(next);
        setFailed(!next);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [context, customer]);

  // Linha mais nova que o detalhe lido = é o cadastro recém-salvo (completo): vale ela, não a leitura anterior.
  const record = full && full.updatedAt < customer.updatedAt ? customer : full;
  const shown = record ?? customer;
  const complete = (value: string | null | undefined) => (record ? value || "—" : failed ? "não foi possível carregar" : "carregando…");

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome"><strong>{customer.name}</strong></DetailProp>
          <DetailProp label="Documento">{customer.document ?? "—"}</DetailProp>
          <DetailProp label="Telefone">{formatPhoneBr(customer.phone) || "—"}</DetailProp>
          <DetailProp label="E-mail">{customer.email ?? "—"}</DetailProp>
          <DetailProp label="Situação">{getCustomerStatusLabel(customer.isActive)}</DetailProp>
          <DetailProp label="Cadastrado em">{formatCustomerDate(customer.createdAt)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Endereço">{complete(record?.address)}</DetailProp>
          <DetailProp label="Cidade/UF">{formatCustomerLocation(shown)}</DetailProp>
          <DetailProp label="CEP">{complete(record?.zipCode)}</DetailProp>
          <DetailProp label="Observações">{complete(record?.notes)}</DetailProp>
        </div>
      </div>
      <PartyFinance party="customer" partyId={customer.id} />
      {canUpdate || canReadOrders ? (
        <div className="pat-ab-detail-actions">
          {canUpdate ? (
            <>
              <Button type="button" size="sm" variant="secondary" aria-label={`Editar ${customer.name}`} onClick={() => onEdit(shown)}>
                <Pencil size={14} aria-hidden /> Editar
              </Button>
              <Button type="button" size="sm" variant={customer.isActive ? "danger" : "secondary"} disabled={busy} aria-label={`${customer.isActive ? "Desativar" : "Reativar"} ${customer.name}`} onClick={onToggle}>
                {customer.isActive ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
                {customer.isActive ? "Desativar" : "Reativar"}
              </Button>
            </>
          ) : null}
          {canReadOrders ? (
            <Link className="pat-btn" to={`/work-orders?cliente=${encodeURIComponent(customer.id)}`}>
              Ver as OS
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default ClientesPage;
