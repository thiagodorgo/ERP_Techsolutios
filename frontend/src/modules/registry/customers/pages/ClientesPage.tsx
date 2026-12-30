import { Ban, CheckCircle2, FileText, Pencil, Phone, RotateCcw, UserPlus, UserX } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, DENSE_LIST_PARAM, useDenseList } from "../../../../components/dense-list";
import { ActivePill, DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { PartyFinance } from "../../../finance/linked-records/PartyFinance";
import { CustomerFormModal } from "../components/CustomerFormModal";
import { filterCustomers, formatCustomerDate, formatCustomerLocation, getCustomerStatusLabel } from "../customers.adapter";
import { getCustomer, updateCustomer } from "../customers.service";
import type { Customer, CustomersApiContext, CustomersFilters, CustomersStatusFilter } from "../customers.types";
import { useCustomers } from "../useCustomers";

// Lista de "Clientes" (cadastro) — ligada ao endpoint real /api/v1/customers.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
// Tela-modelo: FinancialInstitutionsPage (cartões que filtram, gráfico que filtra, linha que abre o detalhe).
const STABLE_FILTERS: CustomersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STATUS_TABS: readonly { value: CustomersStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

type CardFilter = "active" | "inactive" | "no-document" | "no-phone";
type ListFilter = { readonly kind: "card"; readonly value: CardFilter } | { readonly kind: "city" | "customer"; readonly value: string };

const CARD_LABELS: Record<CardFilter, string> = { active: "Ativos", inactive: "Inativos", "no-document": "Sem documento", "no-phone": "Sem telefone" };
const CARD_MATCHES: Record<CardFilter, (customer: Customer) => boolean> = {
  active: (customer) => customer.isActive,
  inactive: (customer) => !customer.isActive,
  "no-document": (customer) => !customer.document,
  "no-phone": (customer) => !customer.phone,
};
const TOP_CITIES = 8;

/** Trocar de organização recomeça a tela: nada da anterior fica na lista, no filtro ou na janela aberta. */
export function ClientesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const scope = JSON.stringify([session?.sessionId, session?.user.id, activeContext?.tenantId, activeContext?.branchId, activeContext?.role]);
  return <ClientesScreen key={scope} />;
}

function ClientesScreen() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const { items: fetched, pagination, loading, error, source, refresh } = useCustomers(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState<ListFilter | null>(null);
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
    scope: `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`,
  });

  // O servidor confere a chave literal; a tela usa a mesma lista da sessão.
  const canRead = permissions.includes("customers:read");
  const canCreate = permissions.includes("customers:create");
  const canUpdate = permissions.includes("customers:update");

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
  const truncatedHint = total > items.length ? `nos primeiros ${items.length}` : undefined;
  // Sem dado (erro na leitura) o bloco mostra "—", nunca um zero fingido.
  const shown = (card: CardFilter) => (noData ? "—" : items.filter(CARD_MATCHES[card]).length);

  const cities = useMemo(() => {
    const counts = new Map<string, number>();
    for (const customer of items) {
      const city = formatCustomerLocation(customer);
      if (city !== "—") counts.set(city, (counts.get(city) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR")).slice(0, TOP_CITIES);
  }, [items]);

  const baseItems = useMemo(() => {
    if (!filter) return items;
    if (filter.kind === "card") return items.filter(CARD_MATCHES[filter.value]);
    if (filter.kind === "customer") return items.filter((customer) => customer.id === filter.value);
    return items.filter((customer) => formatCustomerLocation(customer) === filter.value);
  }, [filter, items]);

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
      applySaved(saved ?? undefined);
      await refresh();
    } catch {
      setActionError(`Não foi possível ${customer.isActive ? "desativar" : "reativar"} o cliente ${customer.name}. Tente novamente.`);
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<Customer>[] = [
    { key: "name", header: "Nome", width: "30%", sortable: true, sortValue: (customer) => customer.name, render: (customer) => <strong>{customer.name}</strong> },
    { key: "document", header: "Documento", width: "24%", render: (customer) => customer.document ?? "—" },
    { key: "phone", header: "Telefone", width: "20%", render: (customer) => customer.phone ?? "—" },
    { key: "location", header: "Cidade/UF", width: "20%", sortable: true, sortValue: (customer) => customer.city, render: (customer) => formatCustomerLocation(customer) },
    {
      key: "status",
      header: "Situação",
      width: "104px",
      sortable: true,
      sortValue: (customer) => getCustomerStatusLabel(customer.isActive),
      render: (customer) => <ActivePill active={customer.isActive} label={getCustomerStatusLabel(customer.isActive)} />,
    },
  ];

  const dense = useDenseList<Customer>({ items: baseItems, columns, filter: filterCustomers, defaultSort: { key: "name", dir: "asc" } });

  function applyFilter(next: ListFilter | null) {
    setFilter((current) => (current && next && current.kind === next.kind && current.value === next.value ? null : next));
    setExpandedId(null);
    dense.setPage(1);
  }
  const findCustomers = useCallback((search: string) =>
    filterCustomers(items, { search, isActive: "all" }).map((customer) => ({
      id: customer.id,
      label: customer.name,
      open: () => {
        setFilter({ kind: "customer", value: customer.id });
        setExpandedId(customer.id);
        setSearchParams((current) => {
          const next = new URLSearchParams(current);
          next.delete(DENSE_LIST_PARAM.search);
          next.delete(DENSE_LIST_PARAM.status);
          next.delete(DENSE_LIST_PARAM.page);
          return next;
        }, { replace: true });
      },
    })), [items, setSearchParams]);
  usePaletteSource(canRead && !failed && !loading ? findCustomers : null);

  const pressed = (card: CardFilter) => filter?.kind === "card" && filter.value === card;

  const filterLabel = filter?.kind === "card" ? CARD_LABELS[filter.value]
    : filter?.kind === "city" ? `Cidade: ${filter.value}`
    : filter?.kind === "customer" ? (baseItems[0]?.name ?? "Cliente selecionado")
    : dense.search || null;

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Clientes"
      subtitle="Cadastro central de clientes da organização — contato, endereço e situação de atendimento."
      actions={
        canRead && canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
            <UserPlus size={15} aria-hidden /> Novo cliente
          </button>
        ) : null
      }
    />
  );

  if (!canRead) {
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
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown("active")} label="Ativos" hint={truncatedHint} pressed={pressed("active")} onClick={() => applyFilter({ kind: "card", value: "active" })} />
        <KpiStatCard icon={UserX} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={shown("inactive")} label="Inativos" hint={truncatedHint} pressed={pressed("inactive")} onClick={() => applyFilter({ kind: "card", value: "inactive" })} />
        <KpiStatCard icon={FileText} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown("no-document")} label="Sem documento" hint={truncatedHint} pressed={pressed("no-document")} onClick={() => applyFilter({ kind: "card", value: "no-document" })} />
        <KpiStatCard icon={Phone} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown("no-phone")} label="Sem telefone" hint={truncatedHint} pressed={pressed("no-phone")} onClick={() => applyFilter({ kind: "card", value: "no-phone" })} />
      </div>

      {cities.length > 0 ? (
        <Card title="Clientes por cidade" action={truncatedHint ? <span>{truncatedHint}</span> : undefined}>
          <ProportionBars
            ariaLabel="Clientes por cidade"
            pressedKey={filter?.kind === "city" ? filter.value : null}
            onSelect={(city) => applyFilter({ kind: "city", value: city })}
            items={cities.map(([city, count]) => ({ key: city, label: city, value: count, displayValue: String(count), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => { if (filter) applyFilter(null); else dense.setSearch(""); }} />

      <Card title="Clientes cadastrados" action={<span>{noData ? "—" : `${dense.total} registro(s)${truncatedHint ? ` · ${truncatedHint} de ${total}` : ""}`}</span>}>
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
        {!loading && !failed && dense.total === 0 ? (
          <StatePanel
            embedded
            tone="empty"
            title={filter || dense.hasActiveFilters ? "Nenhum cliente neste filtro" : "Nenhum cliente cadastrado"}
            detail={filter || dense.hasActiveFilters ? "Tire o filtro ou ajuste a busca para encontrar clientes." : "Cadastre o primeiro cliente para começar a atender."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(customer) => customer.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={(customer, key) => ({ name: customer.name, document: customer.document ?? undefined, phone: customer.phone ?? undefined, location: formatCustomerLocation(customer) })[key]}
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
        <CustomerFormModal
          key={editing?.id ?? "new"}
          customer={editing}
          context={context}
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
          <DetailProp label="Telefone">{customer.phone ?? "—"}</DetailProp>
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
