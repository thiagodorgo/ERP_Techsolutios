import { CheckCircle2, CircleOff, Coins, Pencil, Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { CostCenterFormModal } from "../components/CostCenterFormModal";
import { describeCostCenterError } from "../cost-centers.errors";
import { updateCostCenter } from "../cost-centers.service";
import type { CostCenterApiContext, CostCenterItem, CostCenterPagination, CostCentersData } from "../cost-centers.types";
import { useCostCenters } from "../useCostCenters";

type StatusFilter = "all" | "active" | "inactive";
type ContentProps = {
  readonly items: readonly CostCenterItem[];
  readonly pagination: CostCenterPagination;
  readonly source: CostCentersData["source"];
  readonly loading: boolean;
  readonly error: string | null;
  readonly stale: boolean;
  readonly canRead: boolean;
  readonly canCreate: boolean;
  readonly canUpdate: boolean;
  readonly expandedId: string | null;
  readonly onExpandedChange: (id: string | null) => void;
  readonly onCreate: () => void;
  readonly onEdit: (item: CostCenterItem) => void;
  readonly onToggle: (item: CostCenterItem) => void;
  readonly onRefresh: () => void;
  readonly page?: number;
  readonly onPageChange?: (page: number) => void;
  readonly onPageSizeChange?: (size: number) => void;
};

export function CostCentersContent(props: ContentProps) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const normalizedSearch = normalize(search);
  const visible = useMemo(() => props.items.filter((item) => {
    if (status === "active" && !item.isActive) return false;
    if (status === "inactive" && item.isActive) return false;
    return normalize(`${item.name} ${item.description ?? ""}`).includes(normalizedSearch);
  }), [normalizedSearch, props.items, status]);
  const active = props.items.filter((item) => item.isActive).length;
  const inactive = props.items.length - active;
  const columns: DenseColumn<CostCenterItem>[] = [
    { key: "name", header: "Nome", width: "38%", sortable: true, sortValue: (item) => item.name, render: (item) => <strong title={item.name}>{item.name}</strong> },
    { key: "description", header: "Descrição", width: "44%", render: (item) => <span title={item.description ?? "Sem descrição"}>{item.description ?? "—"}</span> },
    { key: "status", header: "Situação", width: "18%", sortable: true, sortValue: (item) => item.isActive ? "Ativo" : "Inativo", render: (item) => item.isActive ? <StatusPill sm label="Ativo" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" /> : <StatusPill sm label="Inativo" bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" /> },
  ];

  if (!props.canRead) {
    return <section className="page-stack work-orders-page"><PageHeader kicker="Cadastros" title="Centros de Custo" subtitle="Organize os lançamentos financeiros da organização." /><StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de centros de custo." /></section>;
  }

  const page = props.page ?? Math.floor(props.pagination.offset / Math.max(props.pagination.limit, 1)) + 1;
  const totalPages = Math.max(1, Math.ceil(props.pagination.total / Math.max(props.pagination.limit, 1)));
  const pageStart = props.pagination.total === 0 ? 0 : props.pagination.offset + 1;
  const pageEnd = Math.min(props.pagination.offset + props.items.length, props.pagination.total);
  return (
    <section className="page-stack work-orders-page">
      <PageHeader kicker="Cadastros" title="Centros de Custo" subtitle="Organize os lançamentos financeiros da organização." actions={<><SearchBar value={search} onChange={setSearch} placeholder="Buscar por nome ou descrição…" />{props.canCreate ? <button type="button" className="pat-btn pat-btn--primary" onClick={props.onCreate}><Plus size={15} aria-hidden /> Novo centro de custo</button> : null}</>} />
      {props.stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRefresh} /> : null}
      {props.error && !props.stale ? <StatePanel tone="error" title="Não foi possível carregar os centros de custo" detail={props.error} actions={<StatePanelAction label="Tentar novamente" onClick={props.onRefresh} />} /> : null}
      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={props.loading || undefined}>
        <KpiStatCard icon={Coins} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={props.error && !props.items.length ? "—" : props.pagination.total} label="Cadastrados" hint="na organização" pressed={status === "all"} onClick={() => setStatus("all")} />
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={props.error && !props.items.length ? "—" : active} label="Ativos nesta página" hint="disponíveis para uso" pressed={status === "active"} onClick={() => setStatus("active")} />
        <KpiStatCard icon={CircleOff} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={props.error && !props.items.length ? "—" : inactive} label="Inativos nesta página" hint="mantidos no histórico" pressed={status === "inactive"} onClick={() => setStatus("inactive")} />
      </div>
      {status !== "all" ? <div className="pat-filtro-chip-bar"><span className="pat-filtro-chip">{status === "active" ? "Ativos" : "Inativos"}<button type="button" aria-label="Limpar filtro de situação" onClick={() => setStatus("all")}><X size={11} aria-hidden /></button></span></div> : null}
      <Card title="Centros de custo cadastrados" action={<span>{props.pagination.total} registro(s)</span>}>
        {props.loading && !props.items.length ? <Skeleton lines={7} /> : null}
        {!props.loading && !props.error && visible.length === 0 ? <StatePanel tone="empty" embedded title={search || status !== "all" ? "Nenhum centro de custo neste filtro" : "Nenhum centro de custo cadastrado"} detail={search || status !== "all" ? "Limpe o filtro ou ajuste a busca." : "Cadastre o primeiro centro de custo para organizar os lançamentos."} /> : null}
        {visible.length ? <><DenseTable rows={visible} keyForRow={(item) => item.id} columns={columns} sort={null} onSort={() => undefined} onRowClick={(item) => props.onExpandedChange(props.expandedId === item.id ? null : item.id)} expandedKey={props.expandedId} renderDetail={(item) => <CostCenterDetail item={item} canUpdate={props.canUpdate} onEdit={() => props.onEdit(item)} onToggle={() => props.onToggle(item)} />} /><DenseListPagination page={page} pageSize={props.pagination.limit} pageSizeOptions={[20, 50, 100]} total={props.pagination.total} totalPages={totalPages} pageStart={pageStart} pageEnd={pageEnd} onPageChange={props.onPageChange ?? (() => undefined)} onPageSizeChange={props.onPageSizeChange ?? (() => undefined)} /></> : null}
      </Card>
    </section>
  );
}

export function CostCentersPage() {
  const { can } = usePermissions();
  const canRead = can("cost_centers:read") && can("screen:registry.costCenters");
  const canCreate = canRead && can("cost_centers:create");
  const canUpdate = canRead && can("cost_centers:update");
  const data = useCostCenters({ enabled: canRead });
  useAutoRefresh(() => data.refresh(), { enabled: canRead });
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<CostCenterItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const page = Math.floor(data.pagination.offset / Math.max(data.pagination.limit, 1)) + 1;

  async function toggle(item: CostCenterItem) {
    setActionError(null);
    try {
      await updateCostCenter(data.context, item.id, { name: item.name, description: item.description, isActive: !item.isActive });
      await data.refresh();
    } catch (cause) {
      setActionError(describeCostCenterError(cause, "Não foi possível alterar a situação do centro de custo."));
    }
  }

  return <>{actionError ? <Alert title="Ação não concluída" tone="danger">{actionError}</Alert> : null}<CostCentersContent {...data} canRead={canRead && !data.forbidden} canCreate={canCreate} canUpdate={canUpdate} expandedId={expandedId} onExpandedChange={setExpandedId} onCreate={() => { setEditing(null); setModalOpen(true); }} onEdit={(item) => { setEditing(item); setModalOpen(true); }} onToggle={(item) => void toggle(item)} onRefresh={() => void data.refresh()} page={page} onPageChange={data.setPage} onPageSizeChange={data.setPageSize} />{modalOpen ? <CostCenterFormModal center={editing} context={data.context} onClose={() => setModalOpen(false)} onSaved={(saved) => { setModalOpen(false); setExpandedId(saved.id); void data.refresh(); }} /> : null}</>;
}

function CostCenterDetail({ item, canUpdate, onEdit, onToggle }: { readonly item: CostCenterItem; readonly canUpdate: boolean; readonly onEdit: () => void; readonly onToggle: () => void }) {
  return <div className="pat-ab-detail-content"><div className="pat-ab-detail-grid pat-ab-detail-grid--2"><div className="pat-ab-detail-col"><Prop label="Nome"><strong>{item.name}</strong></Prop><Prop label="Descrição">{item.description ?? "Sem descrição"}</Prop></div><div className="pat-ab-detail-col"><Prop label="Situação"><Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativo" : "Inativo"}</Chip></Prop><Prop label="Cadastrado em">{formatDate(item.createdAt)}</Prop></div></div>{canUpdate ? <div className="pat-ab-detail-actions"><Button type="button" size="sm" variant="secondary" onClick={onEdit}><Pencil size={14} aria-hidden /> Editar</Button><Button type="button" size="sm" variant={item.isActive ? "danger" : "secondary"} onClick={onToggle}>{item.isActive ? "Inativar" : "Reativar"}</Button></div> : null}</div>;
}

function Prop({ label, children }: { readonly label: string; readonly children: ReactNode }) { return <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">{label}</span><span className="pat-ab-detail-val">{children}</span></div>; }
function normalize(value: string): string { return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim(); }
function formatDate(value: string): string { return new Intl.DateTimeFormat("pt-BR").format(new Date(value)); }

export default CostCentersPage;
