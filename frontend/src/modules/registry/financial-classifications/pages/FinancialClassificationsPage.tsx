import { Activity, CirclePause, Layers3, LockKeyhole, Plus, ReceiptText } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { formatCents, labelForType } from "../financial-classifications.adapter";
import { updateClassification } from "../financial-classifications.service";
import type { ClassificationApiContext, ClassificationFilter, ClassificationItem, ClassificationPagination, ClassificationStatus, ClassificationType, ClassificationUsage } from "../financial-classifications.types";
import { useFinancialClassifications } from "../useFinancialClassifications";
import { FinancialClassificationModal } from "../components/FinancialClassificationModal";

const PAGE_SIZE = 20;
const tabs: readonly { type: ClassificationType; label: string; permission: string }[] = [
  { type: "costCenter", label: "Centros de custo", permission: "cost_centers:read" },
  { type: "origin", label: "Origens das contas", permission: "financial_categories:read" },
  { type: "history", label: "Históricos bancários", permission: "financial_categories:read" },
];
const cardGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-12)" };
const twoColumns: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: "var(--space-16)" };
const detailGrid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "var(--space-12)" };
const rowAction: CSSProperties = { display: "flex", gap: "var(--space-8)", flexWrap: "wrap", marginTop: "var(--space-12)" };

export function FinancialClassificationsPage() {
  const { permissions, can } = usePermissions();
  const allowedTabs = tabs.filter((tab) => can(tab.permission));
  const [type, setType] = useState<ClassificationType>(allowedTabs[0]?.type ?? "costCenter");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ClassificationStatus>("all");
  const [filter, setFilter] = useState<ClassificationFilter>("all");
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ClassificationItem | null | undefined>(undefined);
  const query = useMemo(() => ({ search, status, limit: PAGE_SIZE, offset }), [offset, search, status]);
  const model = useFinancialClassifications(type, query);

  useEffect(() => {
    if (!allowedTabs.some((tab) => tab.type === type) && allowedTabs[0]) setType(allowedTabs[0].type);
  }, [allowedTabs, type]);

  async function toggleActive(item: ClassificationItem) {
    const verb = item.isActive ? "inativar" : "reativar";
    if (typeof window !== "undefined" && !window.confirm(`${verb === "inativar" ? "Inativar" : "Reativar"} “${item.name}”? ${item.isActive ? "As contas antigas preservam esta classificação e ela poderá ser reativada." : "Ela voltará a aparecer nas escolhas novas."}`)) return;
    await updateClassification(model.context, item, { isActive: !item.isActive });
    await model.refresh();
  }

  return (
    <>
      <FinancialClassificationsContent
        type={type} permissions={permissions} items={model.items} usageItems={model.usageItems} pagination={model.pagination}
        loading={model.loading} refreshing={model.refreshing} error={model.error} stale={model.stale} search={search} status={status} filter={filter} expandedId={expandedId}
        onTypeChange={(next) => { setType(next); setOffset(0); setExpandedId(null); setFilter("all"); }}
        onSearchChange={(next) => { setSearch(next); setOffset(0); }} onStatusChange={(next) => { setStatus(next); setOffset(0); }}
        onFilterChange={setFilter} onOffsetChange={setOffset} onToggleRow={(id) => setExpandedId((current) => current === id ? null : id)}
        onRetry={() => void model.refresh()} onCreate={() => setEditing(null)} onEdit={setEditing} onToggleActive={(item) => void toggleActive(item)}
      />
      {editing !== undefined ? <FinancialClassificationModal key={`${type}:${editing?.id ?? "novo"}`} type={type} item={editing} items={model.items} context={model.context} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); void model.refresh(); }} /> : null}
    </>
  );
}

export function FinancialClassificationsContent(props: {
  readonly type: ClassificationType; readonly permissions: readonly string[]; readonly items: readonly ClassificationItem[]; readonly usageItems: readonly ClassificationUsage[];
  readonly pagination: ClassificationPagination; readonly loading: boolean; readonly refreshing: boolean; readonly error: string | null; readonly stale: boolean;
  readonly search: string; readonly status: ClassificationStatus; readonly filter: ClassificationFilter; readonly expandedId: string | null;
  readonly onTypeChange: (type: ClassificationType) => void; readonly onSearchChange: (value: string) => void; readonly onStatusChange: (status: ClassificationStatus) => void;
  readonly onFilterChange: (filter: ClassificationFilter) => void; readonly onOffsetChange: (offset: number) => void; readonly onToggleRow: (id: string) => void;
  readonly onRetry: () => void; readonly onCreate: () => void; readonly onEdit: (item: ClassificationItem) => void; readonly onToggleActive: (item: ClassificationItem) => void;
}) {
  const navigate = useNavigate();
  const labels = labelForType(props.type);
  const canReadCenter = props.permissions.includes("cost_centers:read");
  const canReadCategory = props.permissions.includes("financial_categories:read");
  const canCreate = props.permissions.includes(props.type === "costCenter" ? "cost_centers:create" : "financial_categories:create");
  const canUpdate = props.permissions.includes(props.type === "costCenter" ? "cost_centers:update" : "financial_categories:update");
  const allowedTabs = tabs.filter((tab) => tab.type === "costCenter" ? canReadCenter : canReadCategory);
  const usageById = new Map(props.usageItems.map((usage) => [usage.id, usage]));
  const rows = props.items.filter((item) => matchesCard(item, usageById.get(item.id), props.filter));
  const counts = countCards(props.items, props.usageItems);
  const columns: DenseColumn<ClassificationItem>[] = [
    { key: "name", header: "Nome", sortable: true, sortValue: (item) => item.name, width: "34%", render: (item) => <><strong>{item.name}</strong>{item.isGlobal ? <Chip tone="info"><LockKeyhole size={11} aria-hidden /> comum</Chip> : null}</> },
    { key: "description", header: "Descrição", width: "34%", render: (item) => <span title={item.description ?? undefined}>{item.description ?? "—"}</span> },
    { key: "status", header: "Situação", sortable: true, sortValue: (item) => item.isActive ? "Ativo" : "Inativo", render: (item) => <Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativo" : "Inativo"}</Chip> },
    { key: "open", header: "Contas abertas", align: "right", tabular: true, render: (item) => props.type === "history" ? "—" : String(usageById.get(item.id)?.openTitleCount ?? 0) },
  ];

  if (allowedTabs.length === 0) {
    return <section className="page-stack work-orders-page"><PageHeader kicker="Cadastros" title="Classificações do financeiro" subtitle="Centros de custo, origens das contas e históricos usados nas contas a pagar e a receber." /><StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar as classificações financeiras desta organização." /></section>;
  }

  return (
    <section className="page-stack work-orders-page" data-screen="financial-classifications">
      <PageHeader kicker="Cadastros" title="Classificações do financeiro" subtitle="Centros de custo, origens das contas e históricos usados nas contas a pagar e a receber." actions={<><SearchBar value={props.search} onChange={props.onSearchChange} placeholder="Buscar pelo nome…" />{canCreate ? <Button type="button" onClick={props.onCreate}><Plus size={16} aria-hidden /> {labels.create}</Button> : null}</>} />

      <div role="tablist" aria-label="Tipo de classificação" style={{ display: "flex", gap: "var(--space-8)", flexWrap: "wrap" }}>
        {allowedTabs.map((tab) => <Button key={tab.type} type="button" role="tab" style={{ minHeight: 44 }} variant={props.type === tab.type ? "primary" : "ghost"} aria-selected={props.type === tab.type} onClick={() => props.onTypeChange(tab.type)}>{tab.label}</Button>)}
      </div>

      {props.error && props.items.length === 0 ? <StatePanel tone="error" title="Não foi possível carregar as classificações" detail={props.error} actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {(props.stale || (props.error && props.items.length > 0)) ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRetry} /> : null}
      {props.refreshing ? <span role="status">Atualizando dados…</span> : null}

      <div style={cardGrid}>
        <SummaryCard label="Ativos" value={counts.active} filter="active" current={props.filter} onSelect={props.onFilterChange} icon={Activity} />
        <SummaryCard label="Inativos" value={counts.inactive} filter="inactive" current={props.filter} onSelect={props.onFilterChange} icon={CirclePause} />
        {props.type !== "costCenter" ? <SummaryCard label="Comuns a todas" value={counts.global} filter="global" current={props.filter} onSelect={props.onFilterChange} icon={LockKeyhole} /> : null}
        {props.type !== "history" ? <SummaryCard label="Em uso em contas abertas" value={counts.inUse} filter="inUse" current={props.filter} onSelect={props.onFilterChange} icon={ReceiptText} /> : null}
        {props.type !== "history" ? <SummaryCard label="Sem uso há 90 dias" value={counts.unused90} filter="unused90" current={props.filter} onSelect={props.onFilterChange} icon={Layers3} /> : null}
      </div>
      {props.filter !== "all" ? <Chip tone="info">Filtro: {filterLabel(props.filter)} <button type="button" aria-label="Remover filtro" onClick={() => props.onFilterChange("all")}>×</button></Chip> : null}

      <div style={twoColumns}>
        <Card title={labels.plural} action={<span>{props.pagination.total} registro(s)</span>}>
          <div role="group" aria-label="Situação" style={{ display: "flex", gap: "var(--space-8)", marginBottom: "var(--space-12)" }}>
            {(["all", "active", "inactive"] as const).map((status) => <Button key={status} type="button" size="sm" variant={props.status === status ? "primary" : "ghost"} aria-pressed={props.status === status} onClick={() => props.onStatusChange(status)}>{status === "all" ? "Todos" : status === "active" ? "Ativos" : "Inativos"}</Button>)}
          </div>
          {props.loading && props.items.length === 0 ? <Skeleton lines={6} /> : null}
          {!props.loading && !props.error && rows.length === 0 ? <StatePanel tone="empty" embedded title={`Nenhum ${labels.singular} encontrado`} detail="Ajuste a busca ou os filtros para ver outros registros." /> : null}
          {rows.length ? <DenseTable rows={rows} keyForRow={(item) => item.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(item) => props.onToggleRow(item.id)} renderDetail={(item) => <Detail item={item} usage={usageById.get(item.id)} canUpdate={canUpdate} onEdit={props.onEdit} onToggleActive={props.onToggleActive} onOpenFinance={() => navigate(`/finance?classification=${props.type}&classification_id=${encodeURIComponent(item.id)}`)} />} /> : null}
          <footer style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "var(--space-12)" }}>
            <span>{props.pagination.total ? `${props.pagination.offset + 1}–${Math.min(props.pagination.offset + props.pagination.limit, props.pagination.total)} de ${props.pagination.total}` : "0 registros"}</span>
            <div style={{ display: "flex", gap: "var(--space-8)" }}><Button type="button" size="sm" variant="secondary" disabled={props.pagination.offset === 0} onClick={() => props.onOffsetChange(Math.max(0, props.pagination.offset - props.pagination.limit))}>Anterior</Button><Button type="button" size="sm" variant="secondary" disabled={props.pagination.offset + props.pagination.limit >= props.pagination.total} onClick={() => props.onOffsetChange(props.pagination.offset + props.pagination.limit)}>Próxima</Button></div>
          </footer>
        </Card>
        {props.type === "history" ? <Alert title="Onde o histórico entra" tone="info">O histórico bancário é usado na baixa e no lançamento avulso. Cadastros comuns vêm travados da plataforma.</Alert> : <UsagePanel type={props.type} items={props.usageItems} />}
      </div>
    </section>
  );
}

function SummaryCard({ label, value, filter, current, onSelect, icon }: { label: string; value: number; filter: ClassificationFilter; current: ClassificationFilter; onSelect: (filter: ClassificationFilter) => void; icon: typeof Activity }) {
  return <KpiStatCard icon={icon} iconColor="var(--color-core-primary)" iconBg="var(--surface-subtle)" value={value} label={label} onClick={() => onSelect(current === filter ? "all" : filter)} pressed={current === filter} />;
}

function Detail({ item, usage, canUpdate, onEdit, onToggleActive, onOpenFinance }: { item: ClassificationItem; usage?: ClassificationUsage; canUpdate: boolean; onEdit: (item: ClassificationItem) => void; onToggleActive: (item: ClassificationItem) => void; onOpenFinance: () => void }) {
  const editable = canUpdate && !item.isGlobal;
  return <div><div style={detailGrid}><div><strong>Descrição</strong><p>{item.description ?? "Sem descrição."}</p><strong>Situação</strong><p>{item.isActive ? "Ativo" : "Inativo"}</p></div><div>{item.isGlobal ? <p><LockKeyhole size={13} aria-hidden /> Comum a todas as organizações: não se edita nem se inativa aqui.</p> : null}{usage ? <><strong>Contas abertas</strong><p>{usage.openTitleCount} · {formatCents(usage.openAmountCents)}</p><strong>Último uso</strong><p>{usage.lastUsedAt ? new Intl.DateTimeFormat("pt-BR").format(new Date(usage.lastUsedAt)) : "Sem uso"}</p><strong>Média de 3 meses</strong><p>{formatCents(usage.averageOpenAmountCents)}</p></> : null}</div></div><div style={rowAction}>{editable ? <><Button type="button" size="sm" variant="secondary" onClick={() => onEdit(item)}>Editar</Button><Button type="button" size="sm" variant="secondary" onClick={() => onToggleActive(item)}>{item.isActive ? "Inativar" : "Reativar"}</Button></> : null}{usage ? <Button type="button" size="sm" variant="ghost" onClick={onOpenFinance}>Ver no Financeiro →</Button> : null}</div></div>;
}

function UsagePanel({ type, items }: { type: "costCenter" | "origin"; items: readonly ClassificationUsage[] }) {
  const title = type === "costCenter" ? "Contas em aberto, por centro de custo" : "Valor em aberto, por origem";
  const nonZero = items.filter((item) => BigInt(item.openAmountCents) > 0n).sort((a, b) => BigInt(a.openAmountCents) > BigInt(b.openAmountCents) ? -1 : 1).slice(0, 8);
  const max = nonZero.reduce((current, item) => BigInt(item.openAmountCents) > current ? BigInt(item.openAmountCents) : current, 0n);
  return <Card title={title}>{nonZero.length === 0 ? <EmptyState title="Sem valores em aberto" detail="O gráfico aparecerá quando o servidor devolver uso real." /> : <div role="list" aria-label={title}>{nonZero.map((item) => { const width = max === 0n ? 0 : Number((BigInt(item.openAmountCents) * 100n) / max); return <div key={item.id} role="listitem" style={{ marginBottom: "var(--space-12)" }}><div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-8)" }}><strong>{item.name}</strong><span>{formatCents(item.openAmountCents)}</span></div><div aria-hidden style={{ height: 8, background: "var(--surface-subtle)", borderRadius: "var(--radius-full)" }}><div style={{ height: "100%", width: `${width}%`, background: "var(--color-core-primary)", borderRadius: "var(--radius-full)" }} /></div></div>; })}</div>}</Card>;
}

function matchesCard(item: ClassificationItem, usage: ClassificationUsage | undefined, filter: ClassificationFilter) {
  if (filter === "active") return item.isActive;
  if (filter === "inactive") return !item.isActive;
  if (filter === "global") return item.isGlobal;
  if (filter === "inUse") return (usage?.openTitleCount ?? 0) > 0;
  if (filter === "unused90") return item.isActive && usage?.usedLast90Days === false;
  return true;
}
function countCards(items: readonly ClassificationItem[], usage: readonly ClassificationUsage[]) { const source = usage.length ? usage : items; return { active: source.filter((item) => item.isActive).length, inactive: source.filter((item) => !item.isActive).length, global: source.filter((item) => item.isGlobal).length, inUse: usage.filter((item) => item.openTitleCount > 0).length, unused90: usage.filter((item) => item.isActive && !item.usedLast90Days).length }; }
function filterLabel(filter: ClassificationFilter) { return ({ all: "Todos", active: "Ativos", inactive: "Inativos", global: "Comuns a todas", inUse: "Em uso em contas abertas", unused90: "Sem uso há 90 dias" })[filter]; }

export default FinancialClassificationsPage;
