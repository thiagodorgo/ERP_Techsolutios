import { Truck } from "lucide-react";
import React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../components/dense-list";
import { ColumnSelector, DenseTable } from "../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { formatDate, ProcessReportPrintPortal } from "../components/ProcessReportPrint";
import { canExportProcessReport, fetchScopeChoices, type ReportScopeChoices } from "../process-reports.service";
import type { ProcessReportRow, ProcessReportStatus, RemovalsReport, ReportActionState, ReportPeriod } from "../process-reports.types";
import { useRemovals, useReportFileActions } from "../useProcessReport";
import { ActionAlerts, ActiveFilterChips, DATE_TYPE_LABELS, ExportButton, FiltersButton, initialPeriod, PeriodSelect, periodLabel, PrintButton, ProcessReportStyles, ReportFilterCard } from "./ProcessMovementsPage";

const EMPTY: RemovalsReport = { items: [], pagination: { limit: 50, offset: 0, total: 0 }, totalVehicles: 0 };
const IDLE: ReportActionState = { busy: false, error: null };
/** Data padrão das Remoções: a de entrada (referência A: a prestação de contas conta o dia da remoção). */
const DEFAULT_DATE_TYPE = "entry";

export type RemovalScope = { readonly yardId?: string; readonly profileId?: string };
/** "loading" e "failed" ficam visíveis no filtro; `null` = este perfil não lê a lista de pátios e órgãos. */
export type RemovalScopeOptions = ReportScopeChoices | "loading" | "failed" | null;
const NO_SCOPE: RemovalScope = {};

/** Trocar de organização ou de usuário recomeça a tela: filtro e lista de uma não passam para a outra. */
export function RemovalsPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return <Removals key={`${activeContext?.tenantId}|${session?.user.id}`} />;
}

function useScopeOptions(allowed: boolean) {
  const [options, setOptions] = useState<RemovalScopeOptions>(allowed ? "loading" : null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    setOptions("loading");
    fetchScopeChoices().then((next) => { if (live) setOptions(next); }, () => { if (live) setOptions("failed"); });
    return () => { live = false; };
  }, [allowed, attempt]);
  return { options, retry: () => setAttempt((current) => current + 1) };
}

function Removals() {
  const { permissions } = usePermissions();
  // A lista de pátios e órgãos exige `reports:read` no servidor; quem lê só pela chave das remoções não a consulta.
  const { options, retry } = useScopeOptions(permissions.includes("reports:read"));
  const [scope, setScope] = useState<RemovalScope>(NO_SCOPE);
  const [period, setPeriod] = useState<ReportPeriod>(() => initialPeriod(DEFAULT_DATE_TYPE));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const filters = useMemo(() => ({ from: period.from, to: period.to, dateType: period.dateType, ...scope, limit: 50, offset }), [offset, period, scope]);
  const model = useRemovals(filters, JSON.stringify([period, scope]));
  const actions = useReportFileActions("removals", filters);
  const data = model.data ?? EMPTY;
  const onPrintDone = useCallback(() => actions.clearPrint(), [actions.clearPrint]);
  const reset = (next: () => void) => { next(); setOffset(0); setExpandedId(null); };
  return (
    <>
      <RemovalsContent
        status={model.status} data={data} stale={model.stale} permissions={permissions} expandedId={expandedId}
        period={period} filtersOpen={filtersOpen} onToggleFilters={() => setFiltersOpen((open) => !open)} onPeriod={(next) => reset(() => setPeriod(next))} onClearAll={() => reset(() => { setPeriod(initialPeriod(DEFAULT_DATE_TYPE)); setScope(NO_SCOPE); })}
        scope={scope} scopeOptions={options} onScope={(next) => reset(() => setScope(next))} onScopeRetry={retry}
        onExpand={(id) => setExpandedId((current) => current === id ? null : id)} onRetry={() => void model.refresh()} onPage={setOffset}
        exportState={actions.exportState} onExport={(format) => void actions.runExport(format)} printState={actions.printState} onPrint={() => void actions.runPrint()}
      />
      {actions.printRows ? <ProcessReportPrintPortal kind="removals" title="Remoções e guarda" rows={actions.printRows} totalVehicles={data.totalVehicles} periodLabel={[periodLabel(period), ...scopeChips(scope, options).map((chip) => chip.label)].join(" · ")} onDone={onPrintDone} /> : null}
    </>
  );
}

export function RemovalsContent(props: {
  readonly status: ProcessReportStatus; readonly data: RemovalsReport; readonly stale: boolean; readonly permissions: readonly string[]; readonly expandedId: string | null;
  readonly period: ReportPeriod; readonly filtersOpen?: boolean; readonly onToggleFilters?: () => void; readonly onPeriod?: (period: ReportPeriod) => void; readonly onClearAll?: () => void;
  readonly onExpand: (id: string) => void; readonly onRetry: () => void; readonly onPage: (offset: number) => void;
  readonly exportState?: ReportActionState; readonly onExport: (format: "csv" | "xlsx") => void; readonly printState?: ReportActionState; readonly onPrint: () => void;
  readonly scope?: RemovalScope; readonly scopeOptions?: RemovalScopeOptions; readonly onScope?: (scope: RemovalScope) => void; readonly onScopeRetry?: () => void;
}) {
  const scope = props.scope ?? NO_SCOPE;
  const options = props.scopeOptions ?? null;
  const all = removalColumns();
  const [visible, setVisible] = useState(all.map((column) => column.key));
  const columns = all.filter((column) => visible.includes(column.key));
  const disabled = props.status === "error" || props.status === "forbidden";
  const showList = props.status === "ready" || (!disabled && props.stale && props.data.items.length > 0);
  const chips = [
    ...scopeChips(scope, options).map((chip) => ({ ...chip, clear: () => props.onScope?.({ ...scope, [chip.key]: undefined }) })),
    ...(props.period.dateType !== DEFAULT_DATE_TYPE ? [{ key: "date", label: DATE_TYPE_LABELS[props.period.dateType] ?? props.period.dateType, clear: () => props.onPeriod?.({ ...props.period, dateType: DEFAULT_DATE_TYPE }) }] : []),
  ];
  const actions = (
    <div className="process-report-actions">
      <PeriodSelect period={props.period} onPeriod={props.onPeriod} onCustom={props.onToggleFilters} />
      <FiltersButton open={Boolean(props.filtersOpen)} onToggle={props.onToggleFilters} />
      <ColumnSelector options={all.map((column) => ({ key: column.key, label: column.header, locked: column.key === "plate" }))} visible={visible} onToggle={(key) => setVisible((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])} />
      {canExportProcessReport(props.permissions) && props.permissions.includes("reports:read") ? <ExportButton total={props.data.totalVehicles} status={props.status} state={props.exportState ?? IDLE} onExport={props.onExport} /> : null}
      <PrintButton total={props.data.totalVehicles} status={props.status} state={props.printState ?? IDLE} onPrint={props.onPrint} />
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="removals">
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Remoções e guarda" subtitle="Veículos removidos e guardados no período." actions={actions} />
      {props.filtersOpen ? <ReportFilterCard id="rel-filtros-remocoes" period={props.period} dateTypes={["entry", "exit", "auto", "payment"]} onPeriod={props.onPeriod} onClearAll={props.onClearAll} canClear={chips.length > 0 || props.period.preset !== "30d"}>{options ? <ScopeFields scope={scope} options={options} onScope={props.onScope} onRetry={props.onScopeRetry} /> : null}</ReportFilterCard> : null}
      <ActionAlerts exportState={props.exportState} printState={props.printState} />
      {props.stale && !disabled ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRetry} /> : null}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-12)" }}><KpiStatCard icon={Truck} iconColor="var(--color-core-primary)" iconBg="var(--surface-subtle)" value={disabled ? "—" : props.status === "loading" ? "…" : props.data.totalVehicles} label="Total de veículos" onClick={disabled ? undefined : () => props.onClearAll?.()} ariaLabel="Total de veículos: mostrar todos" /></div>
      <ActiveFilterChips chips={chips} />
      {props.status === "loading" ? <div className="pat-skel"><Skeleton lines={8} /></div> : null}
      {props.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar este relatório." /> : null}
      {props.status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o relatório" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {props.status === "empty" ? <StatePanel tone="empty" title="Nenhum veículo com estes filtros" detail="Ajuste o período ou os filtros para consultar outros veículos." /> : null}
      {showList ? <Card title="Veículos removidos" action={<span>{props.data.pagination.total} registro(s)</span>}><div className="process-report-table"><DenseTable rows={props.data.items} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(row) => props.onExpand(row.id)} cellTitle={(row, key) => String(valueFor(row, key) ?? "—")} renderDetail={(row) => <RemovalDetail row={row} />} /></div><Pager pagination={props.data.pagination} onPage={props.onPage} /></Card> : null}
    </section>
  );
}

const SCOPE_FIELDS = [
  { key: "profileId", list: "authorities", label: "Órgão", all: "Todos os órgãos" },
  { key: "yardId", list: "yards", label: "Pátio", all: "Todos os pátios" },
] as const;

function scopeChips(scope: RemovalScope, options: RemovalScopeOptions) {
  return SCOPE_FIELDS.flatMap(({ key, list, label }) => {
    if (!scope[key]) return [];
    const name = options !== null && typeof options === "object" ? options[list].find((item) => item.id === scope[key])?.label : undefined;
    return [{ key, label: `${label}: ${name ?? "escolhido"}` }];
  });
}

/** Órgão e pátio no card do Filtrar. As opções são as que o servidor libera para este usuário. */
function ScopeFields({ scope, options, onScope, onRetry }: { readonly scope: RemovalScope; readonly options: Exclude<RemovalScopeOptions, null>; readonly onScope?: (scope: RemovalScope) => void; readonly onRetry?: () => void }) {
  if (options === "failed") return <div className="pat-filter-field" role="alert"><span>Não foi possível carregar os órgãos e os pátios.</span><button type="button" className="pat-btn" onClick={onRetry}>Tentar novamente</button></div>;
  return <>{SCOPE_FIELDS.map(({ key, list, label, all }) => (
    <div key={key} className="pat-filter-field">
      <label htmlFor={`rel-filtros-remocoes-${key}`}>{label}</label>
      <select id={`rel-filtros-remocoes-${key}`} name={key} value={scope[key] ?? ""} disabled={options === "loading"} onChange={(event) => onScope?.({ ...scope, [key]: event.target.value || undefined })}>
        <option value="">{options === "loading" ? "Carregando…" : all}</option>
        {options === "loading" ? null : options[list].map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </div>
  ))}</>;
}

function removalColumns(): DenseColumn<ProcessReportRow>[] {
  const widths: Record<string, string> = { plate: "92px", brand: "9%", model: "11%", drv: "9%", owner: "12%", driver: "13%", uop: "8%", yard: "11%", entry: "88px", exit: "88px" };
  return [["plate", "Placa"], ["brand", "Marca"], ["model", "Modelo"], ["drv", "DRV"], ["owner", "Proprietário"], ["driver", "Condutor/Responsável"], ["uop", "UOP"], ["yard", "Pátio"], ["entry", "Entrada"], ["exit", "Saída"]].map(([key, header]) => ({ key, header, width: widths[key], render: (row) => <span title={String(valueFor(row, key) ?? "—")}>{valueFor(row, key) ?? "—"}</span> }));
}
function valueFor(row: ProcessReportRow, key: string) { return key === "owner" ? row.ownerName : key === "driver" ? row.driverName : key === "uop" ? row.uopName : key === "yard" ? row.yardName : key === "entry" ? formatDate(row.enteredAt) : key === "exit" ? formatDate(row.exitedAt) : row[key as keyof ProcessReportRow] as string | number | null | undefined; }
function RemovalDetail({ row }: { readonly row: ProcessReportRow }) { return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-12)" }}><span><strong>Condutor/Responsável</strong><br />{row.driverName ?? "—"}</span><span><strong>UOP</strong><br />{row.uopName ?? "—"}</span><span><strong>Pátio</strong><br />{row.yardName ?? "—"}</span><Link to={`/patios/processos/${encodeURIComponent(row.id)}`}>Abrir o dossiê do processo</Link></div>; }
function Pager({ pagination, onPage }: { readonly pagination: RemovalsReport["pagination"]; readonly onPage: (offset: number) => void }) { const first = pagination.total ? pagination.offset + 1 : 0; const last = Math.min(pagination.offset + pagination.limit, pagination.total); return <TablePager pageSize={pagination.limit} onPageSize={() => undefined} rangeLabel={`${first}–${last} de ${pagination.total}`} canPrev={pagination.offset > 0} canNext={pagination.offset + pagination.limit < pagination.total} onPrev={() => onPage(Math.max(0, pagination.offset - pagination.limit))} onNext={() => onPage(pagination.offset + pagination.limit)} />; }
