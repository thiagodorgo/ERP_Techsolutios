import { Activity, CirclePause, Layers3, LockKeyhole, Plus, ReceiptText } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { kpiRowClass } from "../../../../components/patterns/kpiRow";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import { canAccessFinancialClassifications } from "../../../../layouts/appSidebarNav";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { formatCents, labelForType } from "../financial-classifications.adapter";
import { listClassifications, updateClassification } from "../financial-classifications.service";
import type { ClassificationApiContext, ClassificationFilter, ClassificationItem, ClassificationPagination, ClassificationStatus, ClassificationType, ClassificationUsage } from "../financial-classifications.types";
import { useFinancialClassifications } from "../useFinancialClassifications";
import { FinancialClassificationModal } from "../components/FinancialClassificationModal";

const PAGE_SIZE = 20;
const tabs: readonly { type: ClassificationType; label: string; permission: string }[] = [
  { type: "costCenter", label: "Centros de custo", permission: "cost_centers:read" },
  { type: "origin", label: "Origens das contas", permission: "financial_categories:read" },
  { type: "history", label: "Históricos bancários", permission: "financial_categories:read" },
];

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
  const paletteSource = useCallback(async (term: string) => {
    const result = await listClassifications(model.context, type, { search: term, status, limit: PAGE_SIZE, offset: 0 });
    return result.items.map((item) => ({ id: item.id, label: item.name, open() { setSearch(term); setOffset(0); setExpandedId(item.id); } }));
  }, [model.context, status, type]);
  usePaletteSource(canAccessFinancialClassifications(permissions) && allowedTabs.some((tab) => tab.type === type) && model.context.tenantId && !model.error && !model.denied ? paletteSource : null);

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
        loading={model.loading} refreshing={model.refreshing} error={model.error} denied={model.denied} stale={model.stale} search={search} status={status} filter={filter} expandedId={expandedId}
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
  readonly pagination: ClassificationPagination; readonly loading: boolean; readonly refreshing: boolean; readonly error: string | null; readonly denied?: boolean; readonly stale: boolean;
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
  const { total } = props.pagination;
  const countLabel = props.items.length === 0 && props.loading ? "Carregando…" : props.items.length === 0 && props.error ? "—" : total === 1 ? "1 registro" : `${total.toLocaleString("pt-BR")} registros`;
  const columns: DenseColumn<ClassificationItem>[] = [
    { key: "name", header: "Nome", sortable: true, sortValue: (item) => item.name, width: "34%", render: (item) => <><strong>{item.name}</strong>{item.isGlobal ? <Chip tone="info"><LockKeyhole size={11} aria-hidden /> comum</Chip> : null}</> },
    { key: "description", header: "Descrição", width: "34%", render: (item) => <span title={item.description ?? undefined}>{item.description ?? "—"}</span> },
    { key: "status", header: "Situação", sortable: true, sortValue: (item) => item.isActive ? "Ativo" : "Inativo", render: (item) => <Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativo" : "Inativo"}</Chip> },
    { key: "open", header: "Contas abertas", align: "right", tabular: true, render: (item) => props.type === "history" ? "—" : String(usageById.get(item.id)?.openTitleCount ?? 0) },
  ];

  if (props.denied || allowedTabs.length === 0) {
    return <section className="page-stack work-orders-page"><PageHeader kicker="Cadastros" title="Classificações do financeiro" subtitle="Centros de custo, origens das contas e históricos usados nas contas a pagar e a receber." /><StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar as classificações financeiras desta organização." /></section>;
  }

  return (
    <section className="page-stack work-orders-page" data-screen="financial-classifications">
      <PageHeader kicker="Cadastros" title="Classificações do financeiro" subtitle="Centros de custo, origens das contas e históricos usados nas contas a pagar e a receber." actions={canCreate ? <Button type="button" onClick={props.onCreate}><Plus size={16} aria-hidden /> {labels.create}</Button> : null} />
      <FilterChip label={props.search ? `Busca: ${props.search}` : null} onClear={() => props.onSearchChange("")} clearLabel="Limpar busca por classificação" />

      <div role="tablist" aria-label="Tipo de classificação" className="pat-financial-classifications-style-ec6bfea4">
        {allowedTabs.map((tab) => <Button key={tab.type} type="button" role="tab" className={`ui-button ui-button--${props.type === tab.type ? "primary" : "ghost"} ui-button--md pat-financial-classifications-style-76e36f0c`} variant={props.type === tab.type ? "primary" : "ghost"} aria-selected={props.type === tab.type} onClick={() => props.onTypeChange(tab.type)}>{tab.label}</Button>)}
      </div>

      {props.error && props.items.length === 0 ? <StatePanel tone="error" title="Não foi possível carregar as classificações" detail={props.error} actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {(props.stale || (props.error && props.items.length > 0)) ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRetry} /> : null}
      {props.refreshing ? <span role="status">Atualizando dados…</span> : null}

      <div className={kpiRowClass(props.type === "origin" ? 5 : props.type === "costCenter" ? 4 : 3)}>
        <SummaryCard label="Ativos" value={counts.active} filter="active" current={props.filter} onSelect={props.onFilterChange} icon={Activity} />
        <SummaryCard label="Inativos" value={counts.inactive} filter="inactive" current={props.filter} onSelect={props.onFilterChange} icon={CirclePause} />
        {props.type !== "costCenter" ? <SummaryCard label="Comuns a todas" value={counts.global} filter="global" current={props.filter} onSelect={props.onFilterChange} icon={LockKeyhole} /> : null}
        {props.type !== "history" ? <SummaryCard label="Em uso em contas abertas" value={counts.inUse} filter="inUse" current={props.filter} onSelect={props.onFilterChange} icon={ReceiptText} /> : null}
        {props.type !== "history" ? <SummaryCard label="Sem uso há 90 dias" value={counts.unused90} filter="unused90" current={props.filter} onSelect={props.onFilterChange} icon={Layers3} /> : null}
      </div>
      {props.filter !== "all" ? <Chip tone="info">Filtro: {filterLabel(props.filter)} <button type="button" aria-label="Remover filtro" onClick={() => props.onFilterChange("all")}>×</button></Chip> : null}

      <div className="pat-financial-classifications-style-b72c98ef">
        <Card title={labels.plural} action={<span>{countLabel}</span>}>
          <div role="group" aria-label="Situação" className="pat-financial-classifications-style-7f9f3bbf">
            {(["all", "active", "inactive"] as const).map((status) => <Button key={status} type="button" size="sm" variant={props.status === status ? "primary" : "ghost"} aria-pressed={props.status === status} onClick={() => props.onStatusChange(status)}>{status === "all" ? "Todos" : status === "active" ? "Ativos" : "Inativos"}</Button>)}
          </div>
          {props.loading && props.items.length === 0 ? <Skeleton lines={6} /> : null}
          {!props.loading && !props.error && rows.length === 0 ? <StatePanel tone="empty" embedded title={`Nenhum ${labels.singular} encontrado`} detail="Ajuste a busca ou os filtros para ver outros registros." /> : null}
          {rows.length ? <DenseTable rows={rows} keyForRow={(item) => item.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(item) => props.onToggleRow(item.id)} renderDetail={(item) => <Detail item={item} usage={usageById.get(item.id)} canUpdate={canUpdate} onEdit={props.onEdit} onToggleActive={props.onToggleActive} onOpenFinance={() => navigate(`/finance?classification=${props.type}&classification_id=${encodeURIComponent(item.id)}`)} />} /> : null}
          <footer className="pat-financial-classifications-style-79a631b3">
            <span>{props.pagination.total ? `${props.pagination.offset + 1}–${Math.min(props.pagination.offset + props.pagination.limit, props.pagination.total)} de ${props.pagination.total}` : countLabel}</span>
            <div className="pat-financial-classifications-style-d9076083"><Button type="button" size="sm" variant="secondary" disabled={props.pagination.offset === 0} onClick={() => props.onOffsetChange(Math.max(0, props.pagination.offset - props.pagination.limit))}>Anterior</Button><Button type="button" size="sm" variant="secondary" disabled={props.pagination.offset + props.pagination.limit >= props.pagination.total} onClick={() => props.onOffsetChange(props.pagination.offset + props.pagination.limit)}>Próxima</Button></div>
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
  return <div><div className="pat-financial-classifications-style-71bd1cfa"><div><strong>Descrição</strong><p>{item.description ?? "Sem descrição."}</p><strong>Situação</strong><p>{item.isActive ? "Ativo" : "Inativo"}</p></div><div>{item.isGlobal ? <p><LockKeyhole size={13} aria-hidden /> Comum a todas as organizações: não se edita nem se inativa aqui.</p> : null}{usage ? <><strong>Contas abertas</strong><p>{usage.openTitleCount} · {formatCents(usage.openAmountCents)}</p><strong>Último uso</strong><p>{usage.lastUsedAt ? new Intl.DateTimeFormat("pt-BR").format(new Date(usage.lastUsedAt)) : "Sem uso"}</p><strong>Média de 3 meses</strong><p>{formatCents(usage.averageOpenAmountCents)}</p></> : null}</div></div><div className="pat-financial-classifications-style-10c46225">{editable ? <><Button type="button" size="sm" variant="secondary" onClick={() => onEdit(item)}>Editar</Button><Button type="button" size="sm" variant="secondary" onClick={() => onToggleActive(item)}>{item.isActive ? "Inativar" : "Reativar"}</Button></> : null}{usage ? <Button type="button" size="sm" variant="ghost" onClick={onOpenFinance}>Ver no Financeiro →</Button> : null}</div></div>;
}

function UsagePanel({ type, items }: { type: "costCenter" | "origin"; items: readonly ClassificationUsage[] }) {
  const title = type === "costCenter" ? "Contas em aberto, por centro de custo" : "Valor em aberto, por origem";
  const nonZero = items.filter((item) => BigInt(item.openAmountCents) > 0n).sort((a, b) => BigInt(a.openAmountCents) > BigInt(b.openAmountCents) ? -1 : 1).slice(0, 8);
  const max = nonZero.reduce((current, item) => BigInt(item.openAmountCents) > current ? BigInt(item.openAmountCents) : current, 0n);
  return <Card title={title}>{nonZero.length === 0 ? <StatePanel tone="empty" embedded title="Sem valores em aberto" detail="O gráfico aparecerá quando houver contas em aberto." /> : <div role="list" aria-label={title}>{nonZero.map((item) => { const width = max === 0n ? 0 : Number((BigInt(item.openAmountCents) * 100n) / max); return <div key={item.id} role="listitem" className="pat-financial-classifications-style-27ccac28"><div className="pat-financial-classifications-style-f5533608"><strong>{item.name}</strong><span>{formatCents(item.openAmountCents)}</span></div><div aria-hidden className="pat-financial-classifications-style-93fa190a"><div className="pat-financial-classifications-style-f3c6f0c7" style={{ width: `${width}%` }} /></div></div>; })}</div>}</Card>;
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
