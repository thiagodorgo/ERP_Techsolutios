import { ArrowDownToLine, CarFront, LogIn, LogOut, Printer, Warehouse } from "lucide-react";
import React from "react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../components/dense-list";
import { ColumnSelector, DenseTable } from "../../../components/dense-list";
import { ProportionBars } from "../../../components/charts/ProportionBars";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { Button, Card, SearchBar, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { formatDate, ProcessReportPrint } from "../components/ProcessReportPrint";
import { canExportProcessReport } from "../process-reports.service";
import type { ProcessGroup, ProcessMovementsReport, ProcessReportRow, ProcessReportStatus } from "../process-reports.types";
import { useProcessMovements } from "../useProcessReport";

const GROUPS: readonly { key: ProcessGroup; label: string; icon: typeof LogIn }[] = [
  { key: "entered", label: "Entraram", icon: LogIn }, { key: "exited", label: "Saíram", icon: LogOut },
  { key: "still_in_yard", label: "Continuam no pátio", icon: Warehouse }, { key: "auction_exit", label: "Saíram por leilão", icon: CarFront },
];
const EMPTY: ProcessMovementsReport = { items: [], pagination: { limit: 50, offset: 0, total: 0 }, groups: { entered: 0, exited: 0, still_in_yard: 0, auction_exit: 0 }, byVehicleType: [], totalVehicles: 0 };

export function ProcessMovementsPage() {
  const { permissions } = usePermissions();
  const [plate, setPlate] = useState("");
  const [group, setGroup] = useState<ProcessGroup | null>(null);
  const [vehicleTypeId, setVehicleTypeId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const filters = useMemo(() => ({ plate: plate || undefined, group: group ?? undefined, vehicleTypeId: vehicleTypeId ?? undefined, dateType: "entry", limit: 50, offset }), [group, offset, plate, vehicleTypeId]);
  const model = useProcessMovements(filters);
  return <ProcessMovementsContent status={model.status} data={model.data ?? EMPTY} stale={model.stale} permissions={permissions} activeGroup={group} selectedVehicleTypeId={vehicleTypeId} expandedId={expandedId} search={plate} onSearch={(value) => { setPlate(value); setOffset(0); }} onGroup={(next) => { setGroup(next as ProcessGroup | null); setOffset(0); }} onVehicleType={(id) => { setVehicleTypeId(id); setOffset(0); }} onExpand={(id) => setExpandedId((current) => current === id ? null : id)} onRetry={() => void model.refresh()} onPage={setOffset} onExport={() => undefined} onPrint={() => window.print()} />;
}

export function ProcessMovementsContent(props: {
  readonly status: ProcessReportStatus; readonly data: ProcessMovementsReport; readonly stale: boolean; readonly permissions: readonly string[];
  readonly activeGroup: string | null; readonly selectedVehicleTypeId: string | null; readonly expandedId: string | null; readonly search?: string;
  readonly onSearch?: (value: string) => void; readonly onGroup: (group: string | null) => void; readonly onVehicleType: (id: string | null) => void;
  readonly onExpand: (id: string) => void; readonly onRetry: () => void; readonly onPage: (offset: number) => void; readonly onExport: () => void; readonly onPrint: () => void;
}) {
  const [visible, setVisible] = useState(["plate", "brand", "model", "drv", "owner", "status", "yard", "entry", "exit"]);
  const columns = movementColumns().filter((column) => visible.includes(column.key));
  const disabled = props.status === "error" || props.status === "forbidden";
  const actions = <><SearchBar value={props.search ?? ""} onChange={props.onSearch ?? (() => undefined)} placeholder="Buscar por placa…" /><Button type="button" variant="secondary">Filtrar</Button><ColumnSelector options={movementColumns().map((column) => ({ key: column.key, label: column.header, locked: column.key === "plate" }))} visible={visible} onToggle={(key) => setVisible((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])} />{canExportProcessReport(props.permissions) ? <Button type="button" variant="secondary" disabled={disabled} onClick={props.onExport}><ArrowDownToLine size={15} /> Exportar ({props.data.totalVehicles})</Button> : null}<Button type="button" variant="secondary" disabled={disabled || props.data.totalVehicles > 2000} title={props.data.totalVehicles > 2000 ? "Mais de 2.000 linhas: use Exportar" : undefined} onClick={props.onPrint}><Printer size={15} /> Imprimir</Button></>;
  return (
    <section className="page-stack process-reports-page" data-screen="process-movements">
      <PageHeader kicker="RELATÓRIOS" title="Entradas e saídas" subtitle="Veículos que entraram e saíram do pátio no período." actions={actions} />
      {props.stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRetry} /> : null}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-12)" }}>{GROUPS.map(({ key, label, icon }) => <KpiStatCard key={key} icon={icon} iconColor="var(--color-core-primary)" iconBg="var(--surface-subtle)" value={disabled ? "—" : props.data.groups[key]} label={label} onClick={disabled ? undefined : () => props.onGroup(props.activeGroup === key ? null : key)} pressed={props.activeGroup === key} />)}</div>
      {props.status === "loading" ? <div className="pat-skel"><Skeleton lines={8} /></div> : null}
      {props.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar este relatório." /> : null}
      {props.status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o relatório" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {props.status === "empty" ? <StatePanel tone="empty" title="Nenhum veículo com estes filtros" detail="Ajuste o período ou os filtros para consultar outros veículos." /> : null}
      {(props.status === "ready" || (props.stale && props.data.items.length > 0)) ? <>
        <Card title="Veículos por tipo"><ProportionBars kind="filter" ariaLabel="Filtrar por tipo de veículo" pressedKey={props.selectedVehicleTypeId} onSelect={(id) => props.onVehicleType(props.selectedVehicleTypeId === id ? null : id)} items={props.data.byVehicleType.map((item) => ({ key: item.vehicleTypeId ?? item.name, label: item.name, value: item.quantity, displayValue: `${item.quantity} · ${item.percent === null ? "—" : `${item.percent}%`}`, color: "var(--color-core-primary)" }))} /></Card>
        {props.selectedVehicleTypeId ? <div><Button type="button" size="sm" variant="secondary" onClick={() => props.onVehicleType(null)}>Limpar filtro</Button></div> : null}
        <Card title="Veículos" action={<span>{props.data.pagination.total} registro(s)</span>}><DenseTable rows={props.data.items} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(row) => props.onExpand(row.id)} cellTitle={(row, key) => String(valueFor(row, key) ?? "—")} renderDetail={(row) => <MovementDetail row={row} />} /><Pager pagination={props.data.pagination} onPage={props.onPage} /></Card>
      </> : null}
      <ProcessReportPrint kind="movements" title="Entradas e saídas" rows={props.data.items} byVehicleType={props.data.byVehicleType} totalVehicles={props.data.totalVehicles} />
    </section>
  );
}

function movementColumns(): DenseColumn<ProcessReportRow>[] {
  return [["plate", "Placa"], ["brand", "Marca"], ["model", "Modelo"], ["drv", "DRV"], ["owner", "Proprietário"], ["status", "Situação"], ["yard", "Pátio"], ["entry", "Entrada"], ["exit", "Saída"]].map(([key, header]) => ({ key, header, render: (row) => <span title={String(valueFor(row, key) ?? "—")}>{valueFor(row, key) ?? "—"}</span> }));
}
function valueFor(row: ProcessReportRow, key: string) { return key === "owner" ? row.ownerName : key === "yard" ? row.yardName : key === "entry" ? formatDate(row.enteredAt) : key === "exit" ? formatDate(row.exitedAt) : row[key as keyof ProcessReportRow] as string | number | null | undefined; }
function MovementDetail({ row }: { readonly row: ProcessReportRow }) { return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-12)" }}><span><strong>Tipo</strong><br />{row.vehicleTypeName ?? "—"}</span><span><strong>Setor</strong><br />{row.sectorName ?? "—"}</span><span><strong>UOP</strong><br />{row.uopName ?? "—"}</span><span><strong>Delegacia</strong><br />{row.authorityName ?? "—"}</span><span><strong>Origem</strong><br />{row.origin ?? "—"}</span><span><strong>Entradas no período</strong><br />{row.entriesInPeriod ?? "—"}</span><Link to={`/patios/processos/${encodeURIComponent(row.id)}`}>Abrir o dossiê do processo</Link></div>; }
function Pager({ pagination, onPage }: { readonly pagination: ProcessMovementsReport["pagination"]; readonly onPage: (offset: number) => void }) { const first = pagination.total ? pagination.offset + 1 : 0; const last = Math.min(pagination.offset + pagination.limit, pagination.total); return <TablePager pageSize={pagination.limit} onPageSize={() => undefined} rangeLabel={`${first}–${last} de ${pagination.total}`} canPrev={pagination.offset > 0} canNext={pagination.offset + pagination.limit < pagination.total} onPrev={() => onPage(Math.max(0, pagination.offset - pagination.limit))} onNext={() => onPage(pagination.offset + pagination.limit)} />; }
