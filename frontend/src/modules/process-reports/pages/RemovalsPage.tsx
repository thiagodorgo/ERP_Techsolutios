import { useCompactOperationalTable } from "../../../hooks/useCompactOperationalTable";
import { Truck } from "lucide-react";
import React from "react";
import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../components/dense-list";
import { ColumnSelector, DenseTable } from "../../../components/dense-list";
import { ProportionBars } from "../../../components/charts/ProportionBars";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../components/ui";
import { useWholeCompanyAccess } from "../../../hooks/useWholeCompanyAccess";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { formatDate, ProcessReportPrintPortal } from "../components/ProcessReportPrint";
import { canExportProcessReport } from "../process-reports.service";
import type { AuthorityComparison, ProcessReportRow, ProcessReportStatus, RemovalScope, RemovalsReport, ReportActionState, ReportPeriod, ReportScopeChoice, RemovalScopeLists } from "../process-reports.types";
import { AUTHORITY_CHART_LIMIT, reportActionStatus, useRemovals, useRemovalsByAuthority, useReportFileActions, useRemovalScopes } from "../useProcessReport";
import { ActionAlerts, ActiveFilterChips, DATE_TYPE_LABELS, ExportButton, FiltersButton, initialPeriod, PeriodSelect, periodLabel, PrintButton, ProcessReportStyles, ReportFilterCard } from "./ProcessMovementsPage";

const EMPTY: RemovalsReport = { items: [], pagination: { limit: 50, offset: 0, total: 0 }, totalVehicles: 0 };
const IDLE: ReportActionState = { busy: false, error: null };
/** Data padrão das Remoções: a de entrada (referência A: a prestação de contas conta o dia da remoção). */
const DEFAULT_DATE_TYPE = "entry";
const NO_SCOPE: RemovalScope = { branchId: null, yardId: null, profileId: null, uopId: null, vehicleTypeId: null, origin: null };

/** Trocar de organização ou de usuário recomeça a tela: filtro e lista de uma não passam para a outra. */
export function RemovalsPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return <Removals key={`${activeContext?.tenantId}|${session?.user.id}`} />;
}

function Removals() {
  const { permissions } = usePermissions();
  // O servidor recorta: quem lê só pela chave das remoções recebe só UOP, tipo de veículo e origem.
  const choices = useRemovalScopes(permissions.includes("reports:read") || permissions.includes("reports:yard_removals"));
  const [period, setPeriod] = useState<ReportPeriod>(() => initialPeriod(DEFAULT_DATE_TYPE));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [scope, setScope] = useState<RemovalScope>(NO_SCOPE);
  // O recorte é um só: a lista, o total, as delegacias, a planilha e a impressão saem dele. Quem filtra é o servidor.
  const slice = useMemo(() => ({ from: period.from, to: period.to, dateType: period.dateType, branchId: scope.branchId ?? undefined, yardId: scope.yardId ?? undefined, uopId: scope.uopId ?? undefined, vehicleTypeId: scope.vehicleTypeId ?? undefined, origin: scope.origin ?? undefined }), [period, scope.branchId, scope.origin, scope.uopId, scope.vehicleTypeId, scope.yardId]);
  const filters = useMemo(() => ({ ...slice, profileId: scope.profileId ?? undefined, limit: 50, offset }), [offset, scope.profileId, slice]);
  const model = useRemovals(filters, JSON.stringify([period, scope]));
  const byAuthority = useRemovalsByAuthority(slice, scope.profileId, model.data, choices.scopes);
  // Quem só tem este relatório recebe as listas sem o alcance dele, e também precisa saber que o total é só o do seu acesso.
  const wholeCompany = useWholeCompanyAccess(!permissions.includes("reports:read"));
  const authorityNames = choices.scopes?.authorities.length ? choices.scopes.authorities : byAuthority?.items;
  const actions = useReportFileActions("removals", filters);
  const data = model.data ?? EMPTY;
  const onPrintDone = useCallback(() => actions.clearPrint(), [actions.clearPrint]);
  const reset = (next: () => void) => { next(); setOffset(0); setExpandedId(null); };
  return (
    <>
      <RemovalsContent
        status={model.status} data={data} stale={model.stale} reading={model.reading} permissions={permissions} expandedId={expandedId}
        period={period} filtersOpen={filtersOpen} onToggleFilters={() => setFiltersOpen((open) => !open)} onPeriod={(next) => reset(() => setPeriod(next))} onClearAll={() => reset(() => { setPeriod(initialPeriod(DEFAULT_DATE_TYPE)); setScope(NO_SCOPE); })}
        scopes={choices.scopes} scopesFailed={choices.failed} scopesLoading={choices.loading} onRetryScopes={() => void choices.refresh()} scope={scope} onScope={(next) => reset(() => setScope(next))} byAuthority={byAuthority} accessNarrowed={(choices.scopes?.organizationWide ?? wholeCompany) === false}
        onExpand={(id) => setExpandedId((current) => current === id ? null : id)} onRetry={() => void model.refresh()} onPage={setOffset}
        exportState={actions.exportState} onExport={(format) => void actions.runExport(format)} printState={actions.printState} onPrint={() => void actions.runPrint([periodLabel(period), ...scopeLabels(scope, choices.scopes, authorityNames).map((item) => item.label)].join(" · "))}
      />
      {actions.printReport ? <ProcessReportPrintPortal kind="removals" title="Remoções e guarda" rows={actions.printReport.rows} totalVehicles={actions.printReport.totalVehicles} periodLabel={actions.printReport.label} onDone={onPrintDone} /> : null}
    </>
  );
}

/** Cada filtro de lugar escolhido, com o nome que veio do servidor. Serve aos filtros ativos e ao cabeçalho do impresso. */
function scopeLabels(scope: RemovalScope, scopes: RemovalScopeLists | null | undefined, authorities: readonly ReportScopeChoice[] | undefined): { key: keyof RemovalScope; label: string }[] {
  const named = (key: keyof RemovalScope, title: string, items: readonly ReportScopeChoice[] | undefined) => scope[key] ? [{ key, label: `${title}: ${items?.find((item) => item.id === scope[key])?.label ?? "selecionado"}` }] : [];
  return [...named("branchId", "Setor", scopes?.branches), ...named("yardId", "Pátio", scopes?.yards), ...named("profileId", "Delegacia", authorities), ...named("uopId", "UOP", scopes?.uops), ...named("vehicleTypeId", "Tipo de veículo", scopes?.vehicleTypes), ...named("origin", "Origem", scopes?.origins)];
}

export function RemovalsContent(props: {
  readonly scopes?: RemovalScopeLists | null; readonly scopesFailed?: boolean; readonly scopesLoading?: boolean; readonly onRetryScopes?: () => void; readonly scope?: RemovalScope; readonly onScope?: (scope: RemovalScope) => void; readonly byAuthority?: AuthorityComparison | null; readonly accessNarrowed?: boolean;
  readonly status: ProcessReportStatus; readonly data: RemovalsReport; readonly stale: boolean; readonly permissions: readonly string[]; readonly expandedId: string | null;
  readonly period: ReportPeriod; readonly filtersOpen?: boolean; readonly onToggleFilters?: () => void; readonly onPeriod?: (period: ReportPeriod) => void; readonly onClearAll?: () => void;
  readonly onExpand: (id: string) => void; readonly onRetry: () => void; readonly onPage: (offset: number) => void;
  readonly exportState?: ReportActionState; readonly onExport: (format: "csv" | "xlsx") => void; readonly printState?: ReportActionState; readonly onPrint: () => void;
  /** A lista na tela ainda é a do recorte anterior: Exportar e Imprimir esperam a leitura nova. */
  readonly reading?: boolean;
}) {
  const all = removalColumns();
  const compactTable = useCompactOperationalTable();
  const [visible, setVisible] = useState(all.map((column) => column.key));
  const columns = all.filter((column) => visible.includes(column.key) && (!compactTable || ["plate", "model", "yard", "entry", "exit"].includes(column.key)));
  const disabled = props.status === "error" || props.status === "forbidden";
  const actionStatus = reportActionStatus(props.status, props);
  const showList = props.status === "ready" || (!disabled && props.stale && props.data.items.length > 0);
  const canOpenDossier = props.permissions.includes("impound:read");
  const scope = props.scope ?? NO_SCOPE;
  const chips = [...scopeLabels(scope, props.scopes, props.scopes?.authorities.length ? props.scopes.authorities : props.byAuthority?.items).map((item) => ({ ...item, clear: () => props.onScope?.({ ...scope, [item.key]: null }) })), ...(props.period.dateType !== DEFAULT_DATE_TYPE ? [{ key: "date", label: DATE_TYPE_LABELS[props.period.dateType] ?? props.period.dateType, clear: () => props.onPeriod?.({ ...props.period, dateType: DEFAULT_DATE_TYPE }) }] : [])];
  // As maiores primeiro; a delegacia escolhida fica sempre à vista, para se poder tirar o filtro na própria barra.
  const ranked = [...(props.byAuthority?.items ?? [])].sort((a, b) => (b.total ?? 0) - (a.total ?? 0) || a.label.localeCompare(b.label, "pt-BR"));
  const bars = ranked.filter((item, index) => index < AUTHORITY_CHART_LIMIT || item.id === scope.profileId);
  const actions = (
    <div className="process-report-actions">
      <PeriodSelect period={props.period} onPeriod={props.onPeriod} onCustom={props.onToggleFilters} />
      <FiltersButton open={Boolean(props.filtersOpen)} onToggle={props.onToggleFilters} />
      <ColumnSelector options={all.map((column) => ({ key: column.key, label: column.header, locked: column.key === "plate" }))} visible={visible} onToggle={(key) => setVisible((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])} />
      {canExportProcessReport(props.permissions) && props.permissions.includes("reports:read") ? <ExportButton total={props.data.totalVehicles} status={actionStatus} state={props.exportState ?? IDLE} onExport={props.onExport} /> : null}
      <PrintButton total={props.data.totalVehicles} status={actionStatus} state={props.printState ?? IDLE} onPrint={props.onPrint} />
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="removals">
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Remoções e guarda" subtitle="Veículos removidos e guardados no período." actions={actions} />
      <ActionAlerts exportState={props.exportState} printState={props.printState} />
      {props.stale && !disabled ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRetry} /> : null}
      <div className="removals-summary"><KpiStatCard icon={Truck} iconColor="var(--color-core-primary)" iconBg="var(--surface-subtle)" value={disabled ? "—" : props.status === "loading" ? "…" : props.data.totalVehicles} label="Total de veículos" onClick={disabled ? undefined : () => props.onClearAll?.()} ariaLabel="Total de veículos: mostrar todos" /></div>
      {props.accessNarrowed && !disabled ? <Alert title="Números do seu acesso">Os números contam só os pátios liberados para você, e não a organização inteira.</Alert> : null}
      {props.filtersOpen ? <ReportFilterCard id="rel-filtros-remocoes" period={props.period} dateTypes={["entry", "exit", "auto", "payment"]} onPeriod={props.onPeriod} onClearAll={props.onClearAll} canClear={chips.length > 0 || props.period.preset !== "30d"} lead={<>
        {props.scopes ? <ScopeFields scopes={props.scopes} scope={scope} onScope={props.onScope} /> : null}
        {props.scopesLoading ? <p role="status">Carregando as listas dos filtros…</p> : null}
        {props.scopesFailed ? <p role="status">As listas de setor, pátio e delegacia não carregaram, nem as de UOP, tipo de veículo e origem. <Button type="button" variant="ghost" onClick={props.onRetryScopes}>Tentar novamente</Button></p> : null}
      </>} /> : null}
      <ActiveFilterChips chips={chips} />
      {!disabled && props.byAuthority ? <Card title="Remoções por delegacia" action={ranked.length > bars.length ? <span>{bars.length} maiores de {ranked.length} delegacias{props.scopes?.authorities.length ? "; as outras estão no Filtrar" : ""}</span> : undefined}>
        <ProportionBars kind="filter" ariaLabel="Filtrar por delegacia" pressedKey={scope.profileId} onSelect={(id) => props.onScope?.({ ...scope, profileId: scope.profileId === id ? null : id })} items={bars.map((item) => ({ key: item.id, label: item.label, value: item.total, displayValue: item.total === null ? "—" : item.total.toLocaleString("pt-BR"), color: "var(--color-core-primary)" }))} />
        {props.byAuthority.unassigned > 0 ? <p style={{ margin: "var(--space-8) 0 0", fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>Sem delegacia informada: {props.byAuthority.unassigned.toLocaleString("pt-BR")}</p> : null}
      </Card> : null}
      {props.status === "loading" ? <div className="pat-skel"><Skeleton lines={8} /></div> : null}
      {props.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar este relatório." /> : null}
      {props.status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o relatório" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {props.status === "empty" ? <StatePanel tone="empty" title="Nenhum veículo com estes filtros" detail="Ajuste o período ou os filtros para consultar outros veículos." /> : null}
      {showList ? <Card title="Veículos removidos" action={<span>{props.data.pagination.total} registro(s)</span>}><div className="process-report-table"><DenseTable rows={props.data.items} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(row) => props.onExpand(row.id)} cellTitle={(row, key) => String(valueFor(row, key) ?? "—")} renderDetail={(row) => <RemovalDetail row={row} canOpenDossier={canOpenDossier} />} /></div><Pager pagination={props.data.pagination} onPage={props.onPage} /></Card> : null}
    </section>
  );
}

function ScopeFields({ scopes, scope, onScope }: { readonly scopes: RemovalScopeLists; readonly scope: RemovalScope; readonly onScope?: (scope: RemovalScope) => void }) {
  const fields = [
    // O servidor recusa setor e pátio juntos: escolher um tira o outro.
    { id: "setor", name: "branchId", label: "Setor", every: "Todos os setores", items: scopes.branches, value: scope.branchId, pick: (id: string | null): RemovalScope => ({ ...scope, branchId: id, yardId: null }) },
    { id: "patio", name: "yardId", label: "Pátio", every: "Todos os pátios", items: scopes.yards, value: scope.yardId, pick: (id: string | null): RemovalScope => ({ ...scope, yardId: id, branchId: null }) },
    { id: "delegacia", name: "profileId", label: "Delegacia", every: "Todas as delegacias", items: scopes.authorities, value: scope.profileId, pick: (id: string | null): RemovalScope => ({ ...scope, profileId: id }) },
    { id: "uop", name: "uopId", label: "UOP", every: "Todas as UOPs", items: scopes.uops, value: scope.uopId, pick: (id: string | null): RemovalScope => ({ ...scope, uopId: id }) },
    { id: "tipo", name: "vehicleTypeId", label: "Tipo de veículo", every: "Todos os tipos", items: scopes.vehicleTypes, value: scope.vehicleTypeId, pick: (id: string | null): RemovalScope => ({ ...scope, vehicleTypeId: id }) },
    { id: "origem", name: "origin", label: "Origem", every: "Todas as origens", items: scopes.origins, value: scope.origin, pick: (id: string | null): RemovalScope => ({ ...scope, origin: id }) },
  ].filter((field) => field.items.length > 0);
  if (fields.length === 0) return null;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-12)", marginBottom: "var(--space-12)" }}>
      {fields.map((field) => (
        <div key={field.id} className="pat-filter-field">
          <label htmlFor={`rel-remocoes-${field.id}`}>{field.label}</label>
          <select id={`rel-remocoes-${field.id}`} name={field.name} value={field.value ?? ""} onChange={(event) => onScope?.(field.pick(event.target.value || null))}>
            <option value="">{field.every}</option>
            {field.items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </div>
      ))}
    </div>
  );
}

function removalColumns(): DenseColumn<ProcessReportRow>[] {
  const widths: Record<string, string> = { plate: "92px", brand: "9%", model: "11%", drv: "9%", owner: "11%", driver: "15%", uop: "8%", yard: "10%", entry: "88px", exit: "88px" };
  return [["plate", "Placa"], ["brand", "Marca"], ["model", "Modelo"], ["drv", "DRV"], ["owner", "Proprietário"], ["driver", "Condutor/Responsável"], ["uop", "UOP"], ["yard", "Pátio"], ["entry", "Entrada"], ["exit", "Saída"]].map(([key, header]) => ({ key, header, width: widths[key], render: (row) => <span title={String(valueFor(row, key) ?? "—")}>{valueFor(row, key) ?? "—"}</span> }));
}
function valueFor(row: ProcessReportRow, key: string) { return key === "owner" ? row.ownerName : key === "driver" ? row.driverName : key === "uop" ? row.uopName : key === "yard" ? row.yardName : key === "entry" ? formatDate(row.enteredAt) : key === "exit" ? formatDate(row.exitedAt) : row[key as keyof ProcessReportRow] as string | number | null | undefined; }
function RemovalDetail({ row, canOpenDossier }: { readonly row: ProcessReportRow; readonly canOpenDossier: boolean }) { return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-12)" }}><span><strong>Condutor/Responsável</strong><br />{row.driverName ?? "—"}</span><span><strong>UOP</strong><br />{row.uopName ?? "—"}</span><span><strong>Pátio</strong><br />{row.yardName ?? "—"}</span>{canOpenDossier ? <div className="process-report-detail-actions"><Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(row.id)}`}>Abrir o dossiê do processo</Link></div> : null}</div>; }
function Pager({ pagination, onPage }: { readonly pagination: RemovalsReport["pagination"]; readonly onPage: (offset: number) => void }) { const first = pagination.total ? pagination.offset + 1 : 0; const last = Math.min(pagination.offset + pagination.limit, pagination.total); return <TablePager pageSize={pagination.limit} onPageSize={() => undefined} rangeLabel={`${first}–${last} de ${pagination.total}`} canPrev={pagination.offset > 0} canNext={pagination.offset + pagination.limit < pagination.total} onPrev={() => onPage(Math.max(0, pagination.offset - pagination.limit))} onNext={() => onPage(pagination.offset + pagination.limit)} />; }
