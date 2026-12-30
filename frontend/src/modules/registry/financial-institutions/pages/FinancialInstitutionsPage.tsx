import { CheckCircle2, Landmark, Lock, Pencil, Plus, Tags } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { FinancialInstitutionFormModal } from "../components/FinancialInstitutionFormModal";
import { describeFinancialInstitutionError } from "../financial-institutions.errors";
import type { FinancialInstitutionItem } from "../financial-institutions.types";
import { getFinancialInstitution, updateFinancialInstitution } from "../financial-institutions.service";
import { useFinancialInstitutions } from "../useFinancialInstitutions";

type KpiFilter = "active" | "inactive" | "aliases" | "global" | "financed";
const labels: Record<KpiFilter, string> = { active: "Ativas", inactive: "Inativas", aliases: "Com outros nomes", global: "Comuns a todas", financed: "Com veículo em pátio" };

// Trocar de organização (ou de filial) remonta a página: lista, filtro, detalhe e janela da anterior não aparecem na nova.
export function FinancialInstitutionsPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return <FinancialInstitutionsContent key={`${session?.user.id ?? ""}:${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`} />;
}

function FinancialInstitutionsContent() {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const { items, refused, lastUpdatedAt, loading, error, refresh, context } = useFinancialInstitutions();
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });
  const [filter, setFilter] = useState<KpiFilter | null>(null);
  const [status, setStatus] = useState<"all" | "active" | "inactive">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<FinancialInstitutionItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [institutionId, setInstitutionId] = useState<string | null>(null);
  const canRead = can("financial_institutions:read") && !refused;
  const canManage = can("financial_institutions:manage");
  const openRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!canRead || !canManage) openRequest.current?.abort();
    return () => openRequest.current?.abort();
  }, [canRead, canManage]);

  // A recusa limpa os detalhes e o erro anterior. A janela mantém apenas a digitação da pessoa.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setActionError(null);
  }, [refused]);
  // Sem leitura boa nenhuma: erro. Com leitura boa e falha depois: dados desatualizados.
  const unavailable = Boolean(error) && !lastUpdatedAt;
  const noData = unavailable || (loading && items.length === 0);

  const counts = useMemo(() => ({
    active: items.filter((item) => item.isActive).length,
    inactive: items.filter((item) => !item.isActive).length,
    aliases: items.filter((item) => item.aliases.length > 0).length,
    global: items.filter((item) => item.isGlobal).length,
    financed: items.reduce((sum, item) => sum + item.processCount, 0),
  }), [items]);
  // Sem dado (erro ou primeira carga) o bloco mostra "—", nunca um zero fingido.
  const shown = (value: number) => (noData ? "—" : value);
  const baseItems = useMemo(() => items.filter((item) => {
    if (institutionId && item.id !== institutionId) return false;
    if (status === "active" && !item.isActive) return false;
    if (status === "inactive" && item.isActive) return false;
    if (filter === "active") return item.isActive;
    if (filter === "inactive") return !item.isActive;
    if (filter === "aliases") return item.aliases.length > 0;
    if (filter === "global") return item.isGlobal;
    if (filter === "financed") return item.processCount > 0;
    return true;
  }), [filter, institutionId, items, status]);

  const columns: DenseColumn<FinancialInstitutionItem>[] = [
    { key: "name", header: "Nome", width: "35%", sortable: true, sortValue: (item) => item.name, render: (item) => <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-6)" }}><strong title={item.name}>{item.name}</strong>{item.isGlobal ? <StatusPill sm label="Comum" bg="var(--ps-superficie-2)" fg="var(--color-status-audit)" icon={<Lock size={10} />} /> : null}</span> },
    { key: "aliases", header: "Também conhecida como", width: "26%", sortValue: (item) => item.aliases.join(" "), render: (item) => item.aliases.length ? <span title={item.aliases.join(", ")}>{item.aliases.join(" · ")}</span> : <span className="pat-cell-muted">—</span> },
    { key: "status", header: "Situação", width: "16%", sortable: true, sortValue: (item) => item.isActive ? "Ativa" : "Inativa", render: (item) => item.isActive ? <StatusPill sm label="Ativa" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" /> : <StatusPill sm label="Inativa" bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" /> },
    { key: "vehicles", header: "Veículos", width: "15%", align: "right", tabular: true, sortable: true, sortValue: (item) => item.processCount, render: (item) => item.processCount },
  ];
  const dense = useDenseList({ items: baseItems, columns, filter: filterItems, defaultSort: { key: "name", dir: "asc" } });

  function toggleFilter(next: KpiFilter) {
    setFilter((current) => current === next ? null : next);
    setExpandedId(null);
  }
  function selectInstitution(id: string) {
    setInstitutionId((current) => current === id ? null : id);
    setExpandedId(null);
    dense.setPage(1);
  }
  function showInList(item: FinancialInstitutionItem) {
    setModalOpen(false);
    setFilter(null);
    setInstitutionId(null);
    setStatus("all");
    dense.setSearch(item.name);
    setExpandedId(item.id);
  }
  const paletteSource = (search: string) =>
    filterItems(items, { search, isActive: "all" }).map((item) => ({
      id: item.id,
      label: item.name,
      open: () => {
        setFilter(null);
        setStatus("all");
        setInstitutionId(item.id);
        dense.setSearch("");
        setExpandedId(item.id);
      },
    }));
  usePaletteSource(canRead ? paletteSource : null);

  function openCreate() {
    openRequest.current?.abort();
    setActionError(null);
    setEditing(null);
    setModalOpen(true);
  }
  async function openEdit(item: FinancialInstitutionItem) {
    if (item.isGlobal) return;
    openRequest.current?.abort();
    const request = new AbortController();
    openRequest.current = request;
    setActionError(null);
    try {
      const fresh = await getFinancialInstitution(context, item.id, request.signal);
      if (request.signal.aborted) return;
      setEditing(fresh);
      setModalOpen(true);
    } catch (cause) {
      if (!request.signal.aborted) setActionError(describeFinancialInstitutionError(cause, "Não foi possível abrir a edição."));
    }
  }
  const sending = useRef(false);
  async function toggleActive(item: FinancialInstitutionItem) {
    if (sending.current) return;
    if (item.isActive && !window.confirm(`Inativar ${item.name}?`)) return;
    sending.current = true;
    setActionError(null);
    try {
      await updateFinancialInstitution(context, item.id, { is_active: !item.isActive });
      await refresh();
    } catch (cause) {
      setActionError(describeFinancialInstitutionError(cause, "Não foi possível alterar a situação."));
    } finally {
      sending.current = false;
    }
  }

  const financed = items.filter((item) => item.processCount > 0);
  const chosen = items.find((item) => item.id === institutionId);

  return (
    <section className="page-stack work-orders-page">
      <PageHeader kicker="Cadastros" title="Financeiras" subtitle="Bancos e financeiras credoras dos veículos financiados que entram no pátio." actions={canRead && canManage ? <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}><Plus size={15} aria-hidden /> Nova financeira</button> : undefined} />
      {!canRead ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de financeiras. Peça ao administrador da organização." /> : null}
      {canRead ? <>
      {error && lastUpdatedAt ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}
      {actionError ? <Alert title="Ação não concluída" tone="danger">{actionError}</Alert> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown(counts.active)} label="Ativas" hint="aparecem na escolha do dossiê" pressed={filter === "active"} onClick={() => toggleFilter("active")} />
        <KpiStatCard icon={Landmark} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(counts.inactive)} label="Inativas" hint="guardadas, fora da escolha" pressed={filter === "inactive"} onClick={() => toggleFilter("inactive")} />
        <KpiStatCard icon={Tags} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(counts.aliases)} label="Com outros nomes" hint="nomes fundidos da migração" pressed={filter === "aliases"} onClick={() => toggleFilter("aliases")} />
        <KpiStatCard icon={Lock} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={shown(counts.global)} label="Comuns a todas" hint="catálogo da plataforma" pressed={filter === "global"} onClick={() => toggleFilter("global")} />
      </div>

      {!noData ? <Card title="Veículos financiados em pátio, por financeira" action={
        <Button type="button" variant="secondary" size="sm" aria-pressed={filter === "financed"} onClick={() => toggleFilter("financed")}>
          {counts.financed} {counts.financed === 1 ? "veículo financiado" : "veículos financiados"}
        </Button>
      }>
        {financed.length > 0 ? <><ProportionBars ariaLabel="Veículos financiados por financeira" pressedKey={institutionId} onSelect={selectInstitution} items={financed.map((item) => ({ key: item.id, label: item.name, value: item.processCount, displayValue: String(item.processCount), color: "var(--color-status-info)" }))} /><p className="pat-cell-muted">Clique numa barra para filtrar a lista.</p></> : <p className="pat-cell-muted">Nenhum veículo financiado em pátio. O gráfico aparece quando um processo em pátio estiver ligado a uma financeira.</p>}
      </Card> : null}

      <FilterChip label={dense.search ? `Busca: ${dense.search}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={filter ? labels[filter] : null} onClear={() => setFilter(null)} />
      <FilterChip label={chosen ? chosen.name : null} onClear={() => setInstitutionId(null)} />

      <Card title="Financeiras cadastradas" action={<span>{noData ? "—" : `${dense.total} ${dense.total === 1 ? "registro" : "registros"}`}</span>}>
          <div className="pat-os-tabs" role="tablist" aria-label="Filtrar financeiras por situação">
            {(["all", "active", "inactive"] as const).map((value) => <button key={value} type="button" role="tab" aria-selected={status === value} className={status === value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => { setStatus(value); setExpandedId(null); }}>{value === "all" ? "Todas" : value === "active" ? "Ativas" : "Inativas"}</button>)}
          </div>
          {loading && items.length === 0 ? <Skeleton lines={7} /> : null}
          {!loading && unavailable ? <StatePanel embedded tone="error" title="Não foi possível carregar as financeiras" detail="Verifique a conexão e tente de novo." actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} /> : null}
          {!loading && !unavailable && dense.total === 0 ? <StatePanel embedded tone="empty" title={filter || institutionId || dense.search ? "Nenhuma financeira neste filtro" : "Nenhuma financeira cadastrada"} detail={filter || institutionId || dense.search ? "Tire o filtro ou ajuste a busca para ver outras financeiras." : "Cadastre as financeiras usadas pelos veículos do pátio."} /> : null}
          {dense.total > 0 ? <><DenseTable rows={dense.visibleItems} keyForRow={(item) => item.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} onRowClick={(item) => setExpandedId((current) => current === item.id ? null : item.id)} expandedKey={expandedId} renderDetail={(item) => <Detail item={item} canManage={canManage} onEdit={() => openEdit(item)} onToggle={() => void toggleActive(item)} onProcesses={() => navigate(`/patios/processos?financeira=${item.id}`)} />} /><DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} /></> : null}
      </Card>
      </> : null}
      {modalOpen ? <FinancialInstitutionFormModal accessRefused={!canRead || !canManage} institution={editing} context={context} suggestions={items} onClose={() => setModalOpen(false)} onUseExisting={showInList} onSaved={(saved) => { setModalOpen(false); setExpandedId(saved.id); void refresh(); }} /> : null}
    </section>
  );
}

function Detail({ item, canManage, onEdit, onToggle, onProcesses }: { readonly item: FinancialInstitutionItem; readonly canManage: boolean; readonly onEdit: () => void; readonly onToggle: () => void; readonly onProcesses: () => void }) {
  return <div className="pat-ab-detail-content"><div className="pat-ab-detail-grid pat-ab-detail-grid--2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}><div className="pat-ab-detail-col"><DetailProp label="Nome"><strong>{item.name}</strong></DetailProp><DetailProp label="Também conhecida como">{item.aliases.join(" · ") || "—"}</DetailProp><DetailProp label="Situação"><Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativa" : "Inativa"}</Chip></DetailProp></div><div className="pat-ab-detail-col"><DetailProp label="Comum a todas as organizações">{item.isGlobal ? <span><Lock size={12} aria-hidden /> sim, não se edita aqui</span> : "não, só desta organização"}</DetailProp><DetailProp label="Veículos em pátio"><button type="button" className="pat-link" onClick={onProcesses}>{item.processCount} · ver os processos</button></DetailProp><DetailProp label="Cadastrada em">{formatDate(item.createdAt)} <span className="pat-cell-muted">por {item.createdByName ?? "não informado"}</span></DetailProp></div></div><div className="pat-ab-detail-actions">{item.isGlobal ? <span className="pat-cell-muted"><Lock size={12} aria-hidden /> Financeira comum: só a plataforma altera.</span> : canManage ? <><Button type="button" size="sm" variant="secondary" onClick={onEdit}><Pencil size={14} aria-hidden /> Editar</Button><Button type="button" size="sm" variant={item.isActive ? "danger" : "secondary"} onClick={onToggle}>{item.isActive ? "Inativar" : "Reativar"}</Button></> : null}</div></div>;
}

function filterItems(items: readonly FinancialInstitutionItem[], filters: { readonly search: string; readonly isActive: "all" | "active" | "inactive" }): FinancialInstitutionItem[] { const query = filters.search.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim(); return items.filter((item) => { const activeMatches = filters.isActive === "all" || (filters.isActive === "active" ? item.isActive : !item.isActive); return activeMatches && [item.name, ...item.aliases].join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes(query); }); }
function formatDate(value: string): string { if (!value) return "data não informada"; return new Intl.DateTimeFormat("pt-BR").format(new Date(value)); }

export default FinancialInstitutionsPage;
