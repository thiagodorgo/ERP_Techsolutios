import { ArrowDownToLine, Printer, Truck } from "lucide-react";
import React from "react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../components/dense-list";
import { ColumnSelector, DenseTable } from "../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { Button, Card, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { formatDate, ProcessReportPrint } from "../components/ProcessReportPrint";
import { canExportProcessReport } from "../process-reports.service";
import type { ProcessReportRow, ProcessReportStatus, RemovalsReport } from "../process-reports.types";
import { useRemovals } from "../useProcessReport";

const EMPTY: RemovalsReport = { items: [], pagination: { limit: 50, offset: 0, total: 0 }, totalVehicles: 0 };

export function RemovalsPage() {
  const { permissions } = usePermissions();
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const filters = useMemo(() => ({ dateType: "entry", limit: 50, offset }), [offset]);
  const model = useRemovals(filters);
  return <RemovalsContent status={model.status} data={model.data ?? EMPTY} stale={model.stale} permissions={permissions} expandedId={expandedId} onExpand={(id) => setExpandedId((current) => current === id ? null : id)} onRetry={() => void model.refresh()} onPage={setOffset} onExport={() => undefined} onPrint={() => window.print()} />;
}

export function RemovalsContent(props: {
  readonly status: ProcessReportStatus; readonly data: RemovalsReport; readonly stale: boolean; readonly permissions: readonly string[]; readonly expandedId: string | null;
  readonly onExpand: (id: string) => void; readonly onRetry: () => void; readonly onPage: (offset: number) => void; readonly onExport: () => void; readonly onPrint: () => void;
}) {
  const all = removalColumns();
  const [visible, setVisible] = useState(all.map((column) => column.key));
  const columns = all.filter((column) => visible.includes(column.key));
  const disabled = props.status === "error" || props.status === "forbidden";
  const actions = <><Button type="button" variant="secondary">Filtrar</Button><ColumnSelector options={all.map((column) => ({ key: column.key, label: column.header, locked: column.key === "plate" }))} visible={visible} onToggle={(key) => setVisible((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])} />{canExportProcessReport(props.permissions) ? <Button type="button" variant="secondary" disabled={disabled} onClick={props.onExport}><ArrowDownToLine size={15} /> Exportar ({props.data.totalVehicles})</Button> : null}<Button type="button" variant="secondary" disabled={disabled || props.data.totalVehicles > 2000} title={props.data.totalVehicles > 2000 ? "Mais de 2.000 linhas: use Exportar" : undefined} onClick={props.onPrint}><Printer size={15} /> Imprimir</Button></>;
  return (
    <section className="page-stack process-reports-page" data-screen="removals">
      <PageHeader kicker="RELATÓRIOS" title="Remoções e guarda" subtitle="Veículos removidos e guardados no período." actions={actions} />
      {props.stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRetry} /> : null}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-12)" }}><KpiStatCard icon={Truck} iconColor="var(--color-core-primary)" iconBg="var(--surface-subtle)" value={disabled ? "—" : props.data.totalVehicles} label="Total de veículos" onClick={disabled ? undefined : () => props.onPage(0)} /></div>
      {props.status === "loading" ? <div className="pat-skel"><Skeleton lines={8} /></div> : null}
      {props.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar este relatório." /> : null}
      {props.status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o relatório" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {props.status === "empty" ? <StatePanel tone="empty" title="Nenhum veículo com estes filtros" detail="Ajuste o período ou os filtros para consultar outros veículos." /> : null}
      {(props.status === "ready" || (props.stale && props.data.items.length > 0)) ? <Card title="Veículos removidos" action={<span>{props.data.pagination.total} registro(s)</span>}><DenseTable rows={props.data.items} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(row) => props.onExpand(row.id)} cellTitle={(row, key) => String(valueFor(row, key) ?? "—")} renderDetail={(row) => <RemovalDetail row={row} />} /><Pager pagination={props.data.pagination} onPage={props.onPage} /></Card> : null}
      <ProcessReportPrint kind="removals" title="Remoções e guarda" rows={props.data.items} totalVehicles={props.data.totalVehicles} />
    </section>
  );
}

function removalColumns(): DenseColumn<ProcessReportRow>[] {
  return [["plate", "Placa"], ["brand", "Marca"], ["model", "Modelo"], ["drv", "DRV"], ["owner", "Proprietário"], ["driver", "Condutor/Responsável"], ["uop", "UOP"], ["yard", "Pátio"], ["entry", "Entrada"], ["exit", "Saída"]].map(([key, header]) => ({ key, header, render: (row) => <span title={String(valueFor(row, key) ?? "—")}>{valueFor(row, key) ?? "—"}</span> }));
}
function valueFor(row: ProcessReportRow, key: string) { return key === "owner" ? row.ownerName : key === "driver" ? row.driverName : key === "uop" ? row.uopName : key === "yard" ? row.yardName : key === "entry" ? formatDate(row.enteredAt) : key === "exit" ? formatDate(row.exitedAt) : row[key as keyof ProcessReportRow] as string | number | null | undefined; }
function RemovalDetail({ row }: { readonly row: ProcessReportRow }) { return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-12)" }}><span><strong>Condutor/Responsável</strong><br />{row.driverName ?? "—"}</span><span><strong>UOP</strong><br />{row.uopName ?? "—"}</span><span><strong>Pátio</strong><br />{row.yardName ?? "—"}</span><Link to={`/patios/processos/${encodeURIComponent(row.id)}`}>Abrir o dossiê do processo</Link></div>; }
function Pager({ pagination, onPage }: { readonly pagination: RemovalsReport["pagination"]; readonly onPage: (offset: number) => void }) { const first = pagination.total ? pagination.offset + 1 : 0; const last = Math.min(pagination.offset + pagination.limit, pagination.total); return <TablePager pageSize={pagination.limit} onPageSize={() => undefined} rangeLabel={`${first}–${last} de ${pagination.total}`} canPrev={pagination.offset > 0} canNext={pagination.offset + pagination.limit < pagination.total} onPrev={() => onPage(Math.max(0, pagination.offset - pagination.limit))} onNext={() => onPage(pagination.offset + pagination.limit)} />; }
