import { Car, CheckCircle2, Landmark, Lock, Pencil, Plus, RefreshCw, Tags, X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { FinancialInstitutionFormModal } from "../components/FinancialInstitutionFormModal";
import { describeFinancialInstitutionError } from "../financial-institutions.errors";
import type { FinancialInstitutionItem } from "../financial-institutions.types";
import { updateFinancialInstitution } from "../financial-institutions.service";
import { useFinancialInstitutions } from "../useFinancialInstitutions";

type KpiFilter = "active" | "inactive" | "aliases" | "global" | "financed";
const labels: Record<KpiFilter, string> = { active: "Ativas", inactive: "Inativas", aliases: "Com outros nomes", global: "Comuns a todas", financed: "Com veículo em pátio" };
const muted: CSSProperties = { color: "var(--text-secondary)" };
const grid: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const mainColumn: CSSProperties = { flex: "2 1 560px", minWidth: 0 };
const sideColumn: CSSProperties = { flex: "1 1 300px", minWidth: 0 };

export function FinancialInstitutionsPage() {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const { items, loading, error, stale, refresh, context } = useFinancialInstitutions();
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });
  const [filter, setFilter] = useState<KpiFilter | null>(null);
  const [status, setStatus] = useState<"all" | "active" | "inactive">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<FinancialInstitutionItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const canRead = can("financial_institutions:read");
  const canManage = can("financial_institutions:manage");

  const counts = useMemo(() => ({
    active: items.filter((item) => item.isActive).length,
    inactive: items.filter((item) => !item.isActive).length,
    aliases: items.filter((item) => item.aliases.length > 0).length,
    global: items.filter((item) => item.isGlobal).length,
    financed: items.reduce((sum, item) => sum + item.processCount, 0),
  }), [items]);
  // Sem dado (erro na primeira carga) o bloco mostra "—", nunca um zero fingido.
  const shown = (value: number) => (error && items.length === 0 ? "—" : value);
  const baseItems = useMemo(() => items.filter((item) => {
    if (status === "active" && !item.isActive) return false;
    if (status === "inactive" && item.isActive) return false;
    if (filter === "active") return item.isActive;
    if (filter === "inactive") return !item.isActive;
    if (filter === "aliases") return item.aliases.length > 0;
    if (filter === "global") return item.isGlobal;
    if (filter === "financed") return item.processCount > 0;
    return true;
  }), [filter, items, status]);

  const columns: DenseColumn<FinancialInstitutionItem>[] = [
    { key: "name", header: "Nome", width: "35%", sortable: true, sortValue: (item) => item.name, render: (item) => <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-6)" }}><strong title={item.name}>{item.name}</strong>{item.isGlobal ? <StatusPill sm label="Comum" bg="var(--ps-superficie-2)" fg="var(--color-status-audit)" icon={<Lock size={10} />} /> : null}</span> },
    { key: "aliases", header: "Também conhecida como", width: "26%", sortValue: (item) => item.aliases.join(" "), render: (item) => item.aliases.length ? <span title={item.aliases.join(", ")}>{item.aliases.join(" · ")}</span> : <span style={muted}>—</span> },
    { key: "status", header: "Situação", width: "16%", sortable: true, sortValue: (item) => item.isActive ? "Ativa" : "Inativa", render: (item) => item.isActive ? <StatusPill sm label="Ativa" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" /> : <StatusPill sm label="Inativa" bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" /> },
    { key: "vehicles", header: "Veículos", width: "15%", align: "right", tabular: true, sortable: true, sortValue: (item) => item.processCount, render: (item) => item.processCount },
  ];
  const dense = useDenseList({ items: baseItems, columns, filter: filterItems, defaultSort: { key: "name", dir: "asc" } });

  function toggleFilter(next: KpiFilter) {
    setFilter((current) => current === next ? null : next);
    setExpandedId(null);
  }
  function showInList(item: FinancialInstitutionItem) {
    setModalOpen(false);
    setFilter(null);
    setStatus("all");
    dense.setSearch(item.name);
    setExpandedId(item.id);
  }
  function openCreate() { setEditing(null); setModalOpen(true); }
  function openEdit(item: FinancialInstitutionItem) { if (!item.isGlobal) { setEditing(item); setModalOpen(true); } }
  async function toggleActive(item: FinancialInstitutionItem) {
    setActionError(null);
    try {
      await updateFinancialInstitution(context, item.id, { name: item.name, aliases: item.aliases, is_active: !item.isActive });
      await refresh();
    } catch (cause) {
      setActionError(describeFinancialInstitutionError(cause, "Não foi possível alterar a situação."));
    }
  }

  if (!canRead) return <section className="page-stack work-orders-page"><PageHeader kicker="Cadastros" title="Financeiras" subtitle="Bancos e financeiras credoras dos veículos financiados que entram no pátio." /><Alert title="Acesso não permitido" tone="warning">Seu perfil não tem acesso ao cadastro de financeiras. Peça ao administrador da organização.</Alert></section>;

  return (
    <section className="page-stack work-orders-page">
      <PageHeader kicker="Cadastros" title="Financeiras" subtitle="Bancos e financeiras credoras dos veículos financiados que entram no pátio." actions={<><SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar pelo nome…" />{canManage ? <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}><Plus size={15} aria-hidden /> Nova financeira</button> : null}</>} />
      {error ? <Alert title={stale ? "Dados desatualizados" : "Não foi possível carregar as financeiras"} tone="warning">{error} <Button size="sm" variant="secondary" onClick={() => void refresh()}><RefreshCw size={14} aria-hidden /> Tentar novamente</Button></Alert> : null}
      {actionError ? <Alert title="Ação não concluída" tone="danger">{actionError}</Alert> : null}

      <div className="pat-kpi-row pat-kpi-row--5" aria-busy={loading || undefined}>
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown(counts.active)} label="Ativas" hint="aparecem na escolha do dossiê" pressed={filter === "active"} onClick={() => toggleFilter("active")} />
        <KpiStatCard icon={Landmark} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(counts.inactive)} label="Inativas" hint="guardadas, fora da escolha" pressed={filter === "inactive"} onClick={() => toggleFilter("inactive")} />
        <KpiStatCard icon={Tags} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(counts.aliases)} label="Com outros nomes" hint="nomes fundidos da migração" pressed={filter === "aliases"} onClick={() => toggleFilter("aliases")} />
        <KpiStatCard icon={Lock} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={shown(counts.global)} label="Comuns a todas" hint="catálogo da plataforma" pressed={filter === "global"} onClick={() => toggleFilter("global")} />
        <KpiStatCard icon={Car} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(counts.financed)} label="Veículos financiados em pátio" hint={error && items.length === 0 ? "sem dado agora" : `em ${items.filter((item) => item.processCount > 0).length} financeiras`} pressed={filter === "financed"} onClick={() => toggleFilter("financed")} />
      </div>

      {filter ? <div className="pat-filtro-chip-bar"><span className="pat-filtro-chip">{labels[filter]}<button type="button" aria-label={`Limpar o filtro ${labels[filter]}`} onClick={() => setFilter(null)}><X size={11} aria-hidden /></button></span></div> : null}

      <div style={grid}>
        <div style={mainColumn}><Card title="Financeiras cadastradas" action={<span>{dense.total} registro(s)</span>}>
          <div className="pat-os-tabs" role="tablist" aria-label="Filtrar financeiras por situação">
            {(["all", "active", "inactive"] as const).map((value) => <button key={value} type="button" role="tab" aria-selected={status === value} className={status === value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => { setStatus(value); setExpandedId(null); }}>{value === "all" ? "Todas" : value === "active" ? "Ativas" : "Inativas"}</button>)}
          </div>
          {loading && items.length === 0 ? <Skeleton lines={7} /> : null}
          {!loading && !error && dense.total === 0 ? <EmptyState title={filter || dense.search ? "Nenhuma financeira neste filtro" : "Nenhuma financeira cadastrada"} detail={filter || dense.search ? "Tire o filtro ou ajuste a busca para ver outras financeiras." : "Cadastre as financeiras usadas pelos veículos do pátio."} /> : null}
          {dense.total > 0 ? <><DenseTable rows={dense.visibleItems} keyForRow={(item) => item.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} onRowClick={(item) => setExpandedId((current) => current === item.id ? null : item.id)} expandedKey={expandedId} renderDetail={(item) => <Detail item={item} canManage={canManage} onEdit={() => openEdit(item)} onToggle={() => void toggleActive(item)} onProcesses={() => navigate(`/patios/processos?financeira=${item.id}`)} />} /><DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} /></> : null}
        </Card></div>
        <div style={sideColumn}><Card title="Veículos financiados em pátio, por financeira">
          {items.some((item) => item.processCount > 0) ? <><ProportionBars ariaLabel="Veículos financiados por financeira" pressedKey={expandedId} onSelect={(key) => setExpandedId(key)} items={items.filter((item) => item.processCount > 0).map((item) => ({ key: item.id, label: item.name, value: item.processCount, displayValue: String(item.processCount), color: "var(--color-status-info)" }))} /><p style={muted}>Clique numa barra para abrir a financeira na lista.</p></> : <EmptyState title="Nenhum veículo financiado em pátio" detail="O gráfico aparece quando um processo em pátio estiver ligado a uma financeira." />}
          <Alert title="Nomes parecidos" tone="info">Ao cadastrar, a tela avisa quando o nome lembra um que já existe (pelo nome ou pelos outros nomes), para não nascer duplicata.</Alert>
        </Card></div>
      </div>
      {modalOpen ? <FinancialInstitutionFormModal institution={editing} context={context} suggestions={items} onClose={() => setModalOpen(false)} onUseExisting={showInList} onSaved={(saved) => { setModalOpen(false); setExpandedId(saved.id); void refresh(); }} /> : null}
    </section>
  );
}

function Detail({ item, canManage, onEdit, onToggle, onProcesses }: { readonly item: FinancialInstitutionItem; readonly canManage: boolean; readonly onEdit: () => void; readonly onToggle: () => void; readonly onProcesses: () => void }) {
  return <div className="pat-ab-detail-content"><div className="pat-ab-detail-grid pat-ab-detail-grid--2"><div className="pat-ab-detail-col"><Prop label="Nome"><strong>{item.name}</strong></Prop><Prop label="Também conhecida como">{item.aliases.join(" · ") || "—"}</Prop><Prop label="Situação"><Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativa" : "Inativa"}</Chip></Prop></div><div className="pat-ab-detail-col"><Prop label="Comum a todas as organizações">{item.isGlobal ? <span><Lock size={12} aria-hidden /> sim, não se edita aqui</span> : "não, só desta organização"}</Prop><Prop label="Veículos em pátio"><button type="button" className="pat-link" onClick={onProcesses}>{item.processCount} · ver os processos</button></Prop><Prop label="Cadastrada em">{formatDate(item.createdAt)} <span style={muted}>por {item.createdByName ?? "não informado"}</span></Prop></div></div><div className="pat-ab-detail-actions">{item.isGlobal ? <span style={muted}><Lock size={12} aria-hidden /> Financeira comum: só a plataforma altera.</span> : canManage ? <><Button type="button" size="sm" variant="secondary" onClick={onEdit}><Pencil size={14} aria-hidden /> Editar</Button><Button type="button" size="sm" variant={item.isActive ? "danger" : "secondary"} onClick={onToggle}>{item.isActive ? "Inativar" : "Reativar"}</Button></> : null}</div></div>;
}

function Prop({ label, children }: { readonly label: string; readonly children: ReactNode }) { return <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">{label}</span><span className="pat-ab-detail-val">{children}</span></div>; }
function filterItems(items: readonly FinancialInstitutionItem[], filters: { readonly search: string; readonly isActive: "all" | "active" | "inactive" }): FinancialInstitutionItem[] { const query = filters.search.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim(); return items.filter((item) => { const activeMatches = filters.isActive === "all" || (filters.isActive === "active" ? item.isActive : !item.isActive); return activeMatches && [item.name, ...item.aliases].join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes(query); }); }
function formatDate(value: string): string { if (!value) return "data não informada"; return new Intl.DateTimeFormat("pt-BR").format(new Date(value)); }

export default FinancialInstitutionsPage;
