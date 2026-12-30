import { useCompactOperationalTable } from "../../../hooks/useCompactOperationalTable";
import { ArrowDownToLine, CalendarDays, CarFront, Filter, LogIn, LogOut, Printer, Warehouse } from "lucide-react";
import React from "react";
import { useCallback, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { usePaletteSource } from "../../../components/command-palette/sources";
import type { DenseColumn } from "../../../components/dense-list";
import { ColumnSelector, DenseTable } from "../../../components/dense-list";
import { ProportionBars } from "../../../components/charts/ProportionBars";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { Button, Card, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { STATUS_OPTIONS } from "../../patios/processes/processes.adapter";
import { towDriversOf, useRemovalPartyOptions, withSupplier } from "../../patios/processes/removal-parties";
import type { RemovalPartyOptions } from "../../patios/processes/removal-parties";
import type { ProcessesApiContext } from "../../patios/processes/processes.types";
import { formatDate, formatDay, ProcessReportPrintPortal } from "../components/ProcessReportPrint";
import { canExportProcessSheet, canOutputMovements, fetchProcessMovements, movementFiltersFromSearch, periodRange, PRINT_MAX_ROWS, todayIso } from "../process-reports.service";
import type { PeriodPreset, ProcessGroup, ProcessMovementsReport, ProcessReportRow, ProcessReportStatus, ReportActionState, ReportPeriod, ReportPlace, ReportScopeOption, ReportScopes } from "../process-reports.types";
import { reportActionStatus, useProcessMovements, useReportFileActions, useReportScopes } from "../useProcessReport";

const GROUPS: readonly { key: ProcessGroup; label: string; icon: typeof LogIn }[] = [
  { key: "entered", label: "Entraram", icon: LogIn }, { key: "exited", label: "Saíram", icon: LogOut },
  { key: "still_in_yard", label: "Continuam no pátio", icon: Warehouse }, { key: "auction_exit", label: "Saíram por leilão", icon: CarFront },
];
const EMPTY: ProcessMovementsReport = { items: [], pagination: { limit: 50, offset: 0, total: 0 }, groups: { entered: 0, exited: 0, still_in_yard: 0, auction_exit: 0 }, byVehicleType: [], totalVehicles: 0 };
const NO_PLACE: ReportPlace = {};
const NO_SCOPES: ReportScopes = { sectors: [], uops: [], yards: [] };
/** `IN_YARD` é o apelido do servidor para todas as situações de quem ainda está no pátio. */
const SITUATION_OPTIONS: readonly ReportScopeOption[] = [{ id: "IN_YARD", name: "Em pátio" }, ...STATUS_OPTIONS.map((option) => ({ id: option.value, name: option.label }))];
/** Os pedidos desta tela usam a sessão aberta; a lista de cadastros também. */
const SESSION_CONTEXT: ProcessesApiContext = {};
const IDLE: ReportActionState = { busy: false, error: null };

function normalizeReportPlate(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export const PERIOD_PRESETS: readonly { key: PeriodPreset; label: string }[] = [
  { key: "30d", label: "Últimos 30 dias" }, { key: "7d", label: "Últimos 7 dias" }, { key: "month", label: "Este mês" }, { key: "lastMonth", label: "Mês passado" },
];
/** Qual data o período filtra (contrato §3.5; a regra do sistema antigo é o "Automático pela situação"). */
export const DATE_TYPE_LABELS: Readonly<Record<string, string>> = { auto: "Automático pela situação", entry: "Data de entrada", exit: "Data de saída", payment: "Data de pagamento" };

export function initialPeriod(dateType: string, today: string = todayIso()): ReportPeriod {
  return { preset: "30d", ...periodRange("30d", today), dateType };
}

/** Outra organização ou filial na mesma sessão recomeça a tela: nenhum filtro nem lista da anterior fica de pé. */
export function ProcessMovementsPage() {
  const { activeContext } = useTenantContext();
  return <ProcessMovements key={`${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`} />;
}

function ProcessMovements() {
  const { can, hasAny, permissions } = usePermissions();
  // O atalho de Processos traz os filtros da lista no endereço; valem só para abrir a tela.
  const [searchParams] = useSearchParams();
  const [initial] = useState(() => movementFiltersFromSearch(searchParams));
  const [group, setGroup] = useState<ProcessGroup | null>(null);
  const [vehicleTypeId, setVehicleTypeId] = useState<string | null>(initial.vehicleTypeId);
  const [period, setPeriod] = useState<ReportPeriod>(() => initial.range ? { ...initialPeriod("auto"), preset: "custom", ...initial.range } : initialPeriod("auto"));
  const [place, setPlace] = useState<ReportPlace>(initial.place);
  const scopeOptions = useReportScopes(permissions.includes("reports:read"));
  const scopes = scopeOptions.scopes ?? NO_SCOPES;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const parties = useRemovalPartyOptions(SESSION_CONTEXT, permissions, { enabled: filtersOpen || Boolean(place.supplierId || place.towDriverId) });
  const [offset, setOffset] = useState(0);
  const [plate, setPlate] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Com um bloco escolhido, vale a data do bloco: o serviço não manda `date_type` junto de `group` (o servidor recusa).
  const filters = useMemo(() => ({ ...place, plate: plate || undefined, group: group ?? undefined, vehicleTypeId: vehicleTypeId ?? undefined, from: period.from, to: period.to, dateType: period.dateType, limit: 50, offset }), [group, offset, period, place, plate, vehicleTypeId]);
  const model = useProcessMovements(filters);
  const actions = useReportFileActions("movements", filters, canOutputMovements(permissions));
  const data = model.data ?? EMPTY;
  const vehicleTypeName = data.byVehicleType.find((item) => item.vehicleTypeId === vehicleTypeId)?.name ?? null;
  const onPrintDone = useCallback(() => actions.clearPrint(), [actions.clearPrint]);
  // O cabeçalho do papel traz os nomes escolhidos: enquanto a lista deles carrega, Exportar e Imprimir esperam.
  const namesLoading = Boolean((place.supplierId || place.towDriverId) && parties.canSuppliers && parties.status === "loading")
    || Boolean((place.yardId || place.branchId || place.uopId) && !scopeOptions.scopes && !scopeOptions.failed);
  const printLabel = [
    periodLabel(period, group), ...placeChips(place, scopes, parties).map((chip) => chip.label),
    ...(vehicleTypeId ? [`Tipo: ${vehicleTypeName ?? "selecionado"}`] : []),
    ...(plate ? [`Placa: ${plate}`] : []),
  ].join(" · ");
  const reset = (next: () => void) => { next(); setOffset(0); setExpandedId(null); };
  const paletteSource = useCallback(async (search: string) => {
    const term = normalizeReportPlate(search);
    if (term.length < 2 || term.length > 10) return [];
    const visible = data.items.filter((row) => row.plate && normalizeReportPlate(row.plate).includes(term));
    const matches = visible.length > 0 ? visible : (await fetchProcessMovements({ ...filters, plate: term, limit: 8, offset: 0 })).items;
    return matches.flatMap((row) => {
      if (!row.plate) return [];
      const selectedPlate = normalizeReportPlate(row.plate);
      return [{
        id: row.id,
        label: [row.plate, row.brand, row.model].filter(Boolean).join(" · "),
        open: () => {
          setPlate(selectedPlate);
          setOffset(0);
          setExpandedId(row.id);
        },
      }];
    });
  }, [data.items, filters]);
  const canFindMovements = can("screen:reports.processMovements") && hasAny(["reports:read", "reports:yard_in_out"]);
  const reportLoaded = model.status === "ready" || model.status === "empty";
  usePaletteSource(canFindMovements && reportLoaded && !model.reading && !model.stale ? paletteSource : null);
  return (
    <>
      <ProcessMovementsContent
        status={model.status} data={data} stale={model.stale} reading={model.reading || namesLoading} permissions={permissions} activeGroup={group} selectedVehicleTypeId={vehicleTypeId} selectedVehicleTypeName={vehicleTypeName} expandedId={expandedId}
        period={period} filtersOpen={filtersOpen} onToggleFilters={() => setFiltersOpen((open) => !open)} onPeriod={(next) => reset(() => setPeriod(next))}
        place={place} scopes={scopes} parties={parties} scopesFailed={scopeOptions.failed} onRetryScopes={scopeOptions.retry} onPlace={(next) => reset(() => setPlace(next))}
        plate={plate} onClearPlate={() => reset(() => setPlate(""))}
        onClearAll={() => reset(() => { setPlace(NO_PLACE); setGroup(null); setVehicleTypeId(null); setPlate(""); setPeriod(initialPeriod("auto")); })}
        onGroup={(next) => reset(() => setGroup(next as ProcessGroup | null))} onVehicleType={(id) => reset(() => setVehicleTypeId(id))}
        onExpand={(id) => setExpandedId((current) => current === id ? null : id)} onRetry={() => void model.refresh()} onPage={setOffset}
        exportState={actions.exportState} onExport={(format) => void actions.runExport(format)} onExportSheet={(format) => void actions.runExport(format, "processes")} printState={actions.printState} onPrint={() => void actions.runPrint(printLabel)}
      />
      {actions.printReport ? <ProcessReportPrintPortal kind="movements" title="Entradas e saídas" rows={actions.printReport.rows} byVehicleType={actions.printReport.byVehicleType} totalVehicles={actions.printReport.totalVehicles} periodLabel={actions.printReport.label} onDone={onPrintDone} /> : null}
    </>
  );
}

export function ProcessMovementsContent(props: {
  readonly status: ProcessReportStatus; readonly data: ProcessMovementsReport; readonly stale: boolean; readonly permissions: readonly string[];
  readonly activeGroup: string | null; readonly selectedVehicleTypeId: string | null; readonly selectedVehicleTypeName?: string | null; readonly expandedId: string | null;
  readonly period: ReportPeriod; readonly filtersOpen?: boolean; readonly onToggleFilters?: () => void; readonly onPeriod?: (period: ReportPeriod) => void; readonly onClearAll?: () => void;
  readonly place?: ReportPlace; readonly scopes?: ReportScopes; readonly parties?: RemovalPartyOptions; readonly scopesFailed?: boolean; readonly onRetryScopes?: () => void; readonly onPlace?: (place: ReportPlace) => void;
  readonly plate?: string; readonly onClearPlate?: () => void;
  readonly onGroup: (group: string | null) => void; readonly onVehicleType: (id: string | null) => void;
  readonly onExpand: (id: string) => void; readonly onRetry: () => void; readonly onPage: (offset: number) => void;
  readonly exportState?: ReportActionState; readonly onExport: (format: "csv" | "xlsx") => void; readonly onExportSheet?: (format: "csv" | "xlsx") => void; readonly printState?: ReportActionState; readonly onPrint: () => void;
  /** A lista na tela ainda é a do recorte anterior: Exportar e Imprimir esperam a leitura nova. */
  readonly reading?: boolean;
}) {
  const compactTable = useCompactOperationalTable();
  const [visible, setVisible] = useState(["plate", "brand", "model", "drv", "owner", "status", "yard", "entry", "exit"]);
  const columns = movementColumns().filter((column) => visible.includes(column.key) && (!compactTable || ["plate", "model", "status", "entry", "exit"].includes(column.key)));
  const disabled = props.status === "error" || props.status === "forbidden";
  const actionStatus = reportActionStatus(props.status, props);
  const showList = props.status === "ready" || (props.status !== "error" && props.status !== "forbidden" && props.stale && props.data.items.length > 0);
  const canOpenDossier = props.permissions.includes("impound:read");
  const place = props.place ?? NO_PLACE;
  const chips = [
    ...(props.plate && props.onClearPlate ? [{ key: "plate", label: `Placa: ${props.plate}`, clear: props.onClearPlate }] : []),
    ...placeChips(place, props.scopes ?? NO_SCOPES, props.parties).map((chip) => ({ ...chip, clear: () => props.onPlace?.({ ...place, [chip.key]: undefined, ...(chip.key === "supplierId" ? { towDriverId: undefined } : {}) }) })),
    ...(props.activeGroup ? [{ key: "group", label: `${GROUPS.find((item) => item.key === props.activeGroup)?.label ?? ""} no período`, clear: () => props.onGroup(null) }] : []),
    ...(props.selectedVehicleTypeId ? [{ key: "type", label: `Tipo: ${props.selectedVehicleTypeName ?? "selecionado"}`, clear: () => props.onVehicleType(null) }] : []),
    ...(!props.activeGroup && props.period.dateType !== "auto" ? [{ key: "date", label: DATE_TYPE_LABELS[props.period.dateType] ?? props.period.dateType, clear: () => props.onPeriod?.({ ...props.period, dateType: "auto" }) }] : []),
  ];
  const actions = (
    <div className="process-report-actions">
      <PeriodSelect period={props.period} onPeriod={props.onPeriod} onCustom={props.onToggleFilters} />
      <FiltersButton open={Boolean(props.filtersOpen)} onToggle={props.onToggleFilters} />
      <ColumnSelector options={movementColumns().map((column) => ({ key: column.key, label: column.header, locked: column.key === "plate" }))} visible={visible} onToggle={(key) => setVisible((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])} />
      {canOutputMovements(props.permissions) ? <>
        <ExportButton total={props.data.totalVehicles} status={actionStatus} state={props.exportState ?? IDLE} onExport={props.onExport} onExportSheet={canExportProcessSheet(props.permissions) ? props.onExportSheet : undefined} />
        <PrintButton total={props.data.totalVehicles} status={actionStatus} state={props.printState ?? IDLE} onPrint={props.onPrint} />
      </> : null}
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="process-movements">
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Entradas e saídas" subtitle="Veículos que entraram e saíram do pátio no período." actions={actions} />
      <ActionAlerts exportState={props.exportState} printState={props.printState} />
      {props.stale && !disabled ? <StaleDataBanner lastUpdatedAt={null} onRetry={props.onRetry} /> : null}
      <div className="pat-kpi-row pat-kpi-row--4">{GROUPS.map(({ key, label, icon }) => <KpiStatCard key={key} icon={icon} iconColor="var(--color-status-info)" iconBg="var(--surface-subtle)" value={disabled ? "—" : props.data.groups[key]} label={label} onClick={disabled ? undefined : () => props.onGroup(props.activeGroup === key ? null : key)} pressed={props.activeGroup === key} />)}</div>
      {props.filtersOpen ? <ReportFilterCard id="rel-filtros-movimentos" period={props.period} dateTypes={["auto", "entry", "exit", "payment"]} lockedByGroup={Boolean(props.activeGroup)} onPeriod={props.onPeriod} onClearAll={props.onClearAll} canClear={chips.length > 0 || props.period.preset !== "30d"}>
        <PlaceFilters place={place} scopes={props.scopes ?? NO_SCOPES} parties={props.parties} failed={Boolean(props.scopesFailed)} onRetry={props.onRetryScopes} onPlace={props.onPlace} />
      </ReportFilterCard> : null}
      <ActiveFilterChips chips={chips} />
      {props.status === "loading" ? <div className="pat-skel"><Skeleton lines={8} /></div> : null}
      {props.status === "forbidden" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar este relatório." /> : null}
      {props.status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o relatório" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {props.status === "empty" ? <StatePanel tone="empty" title="Nenhum veículo com estes filtros" detail="Ajuste o período ou os filtros para consultar outros veículos." /> : null}
      {showList ? <>
        <Card title="Veículos por tipo"><ProportionBars kind="filter" ariaLabel="Filtrar por tipo de veículo" pressedKey={props.selectedVehicleTypeId} onSelect={(id) => props.onVehicleType(props.selectedVehicleTypeId === id ? null : id)} items={props.data.byVehicleType.map((item) => ({ key: item.vehicleTypeId ?? item.name, label: item.name, value: item.quantity, displayValue: `${item.quantity} · ${item.percent === null ? "—" : `${item.percent}%`}`, color: "var(--color-status-info)" }))} /></Card>
        <Card title="Veículos" action={<span>{props.data.pagination.total} registro(s)</span>}><div className="processos-list-tools"><PlaceSelect id="rel-situacao" label="Situação" all="Todas as situações" value={place.status} options={SITUATION_OPTIONS} onChange={(status) => props.onPlace?.({ ...place, status })} /></div><div className="process-report-table"><DenseTable rows={props.data.items} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={props.expandedId} onRowClick={(row) => props.onExpand(row.id)} cellTitle={(row, key) => String(valueFor(row, key) ?? "—")} renderDetail={(row) => <MovementDetail row={row} canOpenDossier={canOpenDossier} />} /></div><Pager pagination={props.data.pagination} onPage={props.onPage} /></Card>
      </> : null}
    </section>
  );
}

const nameOf = (options: readonly ReportScopeOption[], id: string) => options.find((option) => option.id === id)?.name ?? "escolhido";

function placeChips(place: ReportPlace, scopes: ReportScopes, parties?: RemovalPartyOptions): { key: keyof ReportPlace; label: string }[] {
  return [
    ...(place.branchId ? [{ key: "branchId" as const, label: `Setor: ${nameOf(scopes.sectors, place.branchId)}` }] : []),
    ...(place.yardId ? [{ key: "yardId" as const, label: `Pátio: ${nameOf(scopes.yards, place.yardId)}` }] : []),
    ...(place.uopId ? [{ key: "uopId" as const, label: `UOP: ${nameOf(scopes.uops, place.uopId)}` }] : []),
    ...(place.supplierId ? [{ key: "supplierId" as const, label: `Prestador: ${nameOf(parties?.suppliers ?? [], place.supplierId)}` }] : []),
    ...(place.towDriverId ? [{ key: "towDriverId" as const, label: `Guincheiro: ${nameOf(parties?.towDrivers ?? [], place.towDriverId)}` }] : []),
    ...(place.status ? [{ key: "status" as const, label: `Situação: ${nameOf(SITUATION_OPTIONS, place.status)}` }] : []),
  ];
}

/** Setor, pátio, UOP, prestador, guincheiro e situação. O servidor recusa setor e pátio juntos: escolher um tira o outro, e a UOP recomeça. */
function PlaceFilters({ place, scopes, parties, failed, onRetry, onPlace }: { readonly place: ReportPlace; readonly scopes: ReportScopes; readonly parties?: RemovalPartyOptions; readonly failed: boolean; readonly onRetry?: () => void; readonly onPlace?: (place: ReportPlace) => void }) {
  return (
    <>
      {scopes.sectors.length > 0 ? <PlaceSelect id="rel-setor" label="Setor" all="Todos os setores" value={place.branchId} options={scopes.sectors} onChange={(branchId) => onPlace?.({ ...place, branchId, yardId: undefined, uopId: undefined })} /> : null}
      {scopes.yards.length > 0 ? <PlaceSelect id="rel-patio" label="Pátio" all="Todos os seus pátios" value={place.yardId} options={scopes.yards} onChange={(yardId) => onPlace?.({ ...place, yardId, branchId: undefined, uopId: undefined })} /> : null}
      {scopes.uops.length > 0 ? <PlaceSelect id="rel-uop" label="UOP" all="Todas as UOPs" value={place.uopId} options={scopes.uops} onChange={(uopId) => onPlace?.({ ...place, uopId })} /> : null}
      {parties?.canSuppliers ? <PlaceSelect id="rel-prestador" label="Prestador" all={parties.status === "loading" ? "Carregando…" : "Todos os prestadores"} value={place.supplierId} options={parties.suppliers} onChange={(supplierId) => { const next = withSupplier({ supplierId: place.supplierId ?? "", towDriverId: place.towDriverId ?? "" }, supplierId ?? "", parties.towDrivers); onPlace?.({ ...place, supplierId, towDriverId: next.towDriverId || undefined }); }} /> : null}
      {parties?.canTowDrivers ? <PlaceSelect id="rel-guincheiro" label="Guincheiro" all={parties.status === "loading" ? "Carregando…" : "Todos os guincheiros"} value={place.towDriverId} options={towDriversOf(parties.towDrivers, place.supplierId ?? "")} onChange={(towDriverId) => onPlace?.({ ...place, towDriverId })} /> : null}
      {parties?.canSuppliers && parties.status === "error" ? <div role="alert" className="pat-filter-field">Prestadores e guincheiros não carregaram. <button type="button" className="pat-link" onClick={parties.retry}>Tentar de novo</button></div> : null}

      {failed ? <div role="alert" className="pat-filter-field">Setores, pátios e UOPs não carregaram. <button type="button" className="pat-link" onClick={onRetry}>Tentar de novo</button></div> : null}
    </>
  );
}

function PlaceSelect({ id, label, all, value, options, onChange }: { readonly id: string; readonly label: string; readonly all: string; readonly value: string | undefined; readonly options: readonly ReportScopeOption[]; readonly onChange: (value: string | undefined) => void }) {
  return (
    <div className="pat-filter-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value ?? ""} onChange={(event) => onChange(event.target.value || undefined)}>
        <option value="">{all}</option>
        {options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    </div>
  );
}

/** "Período: 22/11/2026 a 21/12/2026 · Data considerada: …" — no documento impresso e no título do seletor. */
export function periodLabel(period: ReportPeriod, group: string | null = null): string {
  const date = group ? "a do bloco escolhido" : (DATE_TYPE_LABELS[period.dateType] ?? period.dateType).toLowerCase();
  return `Período: ${formatDay(period.from)} a ${formatDay(period.to)} · Data considerada: ${date}`;
}

export function PeriodSelect({ period, onPeriod, onCustom }: { readonly period: ReportPeriod; readonly onPeriod?: (period: ReportPeriod) => void; readonly onCustom?: () => void }) {
  return (
    <label className="pat-select" title={periodLabel(period)} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <CalendarDays size={15} aria-hidden="true" />
      <select aria-label="Período" value={period.preset} style={{ border: 0, background: "transparent", font: "inherit", color: "inherit", cursor: "pointer" }}
        onChange={(event) => { const preset = event.target.value as PeriodPreset; if (preset === "custom") { onCustom?.(); return; } onPeriod?.({ ...period, preset, ...periodRange(preset, todayIso()) }); }}>
        {PERIOD_PRESETS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        <option value="custom">{period.preset === "custom" ? `${formatDay(period.from)} a ${formatDay(period.to)}` : "Outro período…"}</option>
      </select>
    </label>
  );
}

export function FiltersButton({ open, onToggle }: { readonly open: boolean; readonly onToggle?: () => void }) {
  return <Button type="button" size="sm" variant="secondary" style={{ fontSize: "var(--text-sm)" }} aria-expanded={open} aria-controls="rel-filtros" onClick={onToggle}><Filter size={14} aria-hidden="true" />Filtrar</Button>;
}

/** Card do Filtrar (modelo: card de filtros da Auditoria): data considerada, início e fim do período. `lead` vem numa grade própria, acima; `children` são campos da mesma grade. */
export function ReportFilterCard(props: { readonly id: string; readonly period: ReportPeriod; readonly dateTypes: readonly string[]; readonly lockedByGroup?: boolean; readonly onPeriod?: (period: ReportPeriod) => void; readonly onClearAll?: () => void; readonly canClear: boolean; readonly lead?: React.ReactNode; readonly children?: React.ReactNode }) {
  const { period } = props;
  const setRange = (from: string, to: string) => { if (from && to && from <= to) props.onPeriod?.({ ...period, preset: "custom", from, to }); };
  return (
    <div className="pat-filter-card" id="rel-filtros" data-filter-card={props.id} role="group" aria-label="Filtros do relatório">
      {props.lead}
      <div className="pat-filter-grid" style={props.children ? { gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" } : undefined}>
        <div className="pat-filter-field">
          <label htmlFor={`${props.id}-data`}>Data considerada</label>
          <select id={`${props.id}-data`} value={period.dateType} disabled={props.lockedByGroup} title={props.lockedByGroup ? "O bloco escolhido já define a data. Tire o bloco para escolher outra." : undefined} onChange={(event) => props.onPeriod?.({ ...period, dateType: event.target.value })}>
            {props.dateTypes.map((key) => <option key={key} value={key}>{DATE_TYPE_LABELS[key]}</option>)}
          </select>
        </div>
        <div className="pat-filter-field">
          <label htmlFor={`${props.id}-de`}>De</label>
          <input id={`${props.id}-de`} type="date" value={period.from} max={period.to} onChange={(event) => setRange(event.target.value, period.to)} />
        </div>
        <div className="pat-filter-field">
          <label htmlFor={`${props.id}-ate`}>Até</label>
          <input id={`${props.id}-ate`} type="date" value={period.to} min={period.from} onChange={(event) => setRange(period.from, event.target.value)} />
        </div>
        {props.children ?? <div />}
        <button type="button" className="pat-btn" style={props.children ? { justifySelf: "start" } : undefined} disabled={!props.canClear} onClick={props.onClearAll}>Limpar filtros</button>
      </div>
    </div>
  );
}

/** Filtros ativos acima da lista (D-PADRAO-BLOCOS-CLICAVEIS): cada um sai com um clique. */
export function ActiveFilterChips({ chips }: { readonly chips: readonly { key: string; label: string; clear: () => void }[] }) {
  if (chips.length === 0) return null;
  return <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center" }}>{chips.map((chip) => <FilterChip key={chip.key} label={chip.label} onClear={chip.clear} />)}</div>;
}

/** Motivo do botão desabilitado (referência A): nada de número quando a lista não carregou. */
export function unavailableReason(status: ProcessReportStatus, total: number, verb: "exportar" | "imprimir"): string | null {
  if (status === "loading") return "Aguarde: a lista ainda está carregando.";
  if (status === "forbidden") return "Seu perfil não pode consultar este relatório.";
  if (status === "error") return `Nada para ${verb}: a lista não carregou.`;
  if (total === 0) return `Nenhuma linha para ${verb} no período.`;
  if (verb === "imprimir" && total > PRINT_MAX_ROWS) return "Mais de 2.000 linhas: use Exportar";
  return null;
}

export function ExportButton({ total, status, state, onExport, onExportSheet }: { readonly total: number; readonly status: ProcessReportStatus; readonly state: ReportActionState; readonly onExport: (format: "csv" | "xlsx") => void; readonly onExportSheet?: (format: "csv" | "xlsx") => void }) {
  const [open, setOpen] = useState(false);
  const reason = unavailableReason(status, total, "exportar");
  const lines = `${total.toLocaleString("pt-BR")} ${total === 1 ? "linha" : "linhas"}`;
  const pick = (format: "csv" | "xlsx") => { setOpen(false); onExport(format); };
  const pickSheet = (format: "csv" | "xlsx") => { setOpen(false); onExportSheet?.(format); };
  return (
    <div style={{ position: "relative" }} onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
      <Button type="button" size="sm" variant="secondary" aria-haspopup="menu" aria-expanded={open} disabled={reason !== null || state.busy} title={reason ?? "Planilha com as linhas e colunas da lista, com os filtros de agora"} onClick={() => setOpen((current) => !current)}>
        <ArrowDownToLine size={15} aria-hidden="true" /> {state.busy ? "Preparando arquivo…" : reason ? "Exportar" : `Exportar · ${lines}`}
      </Button>
      {open && !reason ? (
        <div role="menu" aria-label="Formato do arquivo" style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 30, minWidth: 260, padding: 6, background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 10, boxShadow: "var(--tela-sombra-menu)", display: "grid", gap: 2 }}>
          <button type="button" role="menuitem" className="pat-link" style={{ textAlign: "left" }} onClick={() => pick("csv")}>Planilha em CSV · {lines}</button>
          <button type="button" role="menuitem" className="pat-link" style={{ textAlign: "left" }} onClick={() => pick("xlsx")}>Planilha do Excel (XLSX) · {lines}</button>
          {onExportSheet ? <>
            <button type="button" role="menuitem" className="pat-link" style={{ textAlign: "left" }} title="Com lacre, chassi, fotos de entrada e de saída, nota e totais por tipo" onClick={() => pickSheet("csv")}>Planilha de Processos em CSV · {lines}</button>
            <button type="button" role="menuitem" className="pat-link" style={{ textAlign: "left" }} title="Com lacre, chassi, fotos de entrada e de saída, nota e totais por tipo" onClick={() => pickSheet("xlsx")}>Planilha de Processos do Excel (XLSX) · {lines}</button>
          </> : null}
        </div>
      ) : null}
    </div>
  );
}

export function PrintButton({ total, status, state, onPrint }: { readonly total: number; readonly status: ProcessReportStatus; readonly state: ReportActionState; readonly onPrint: () => void }) {
  const reason = unavailableReason(status, total, "imprimir");
  return <Button type="button" size="sm" variant="secondary" disabled={reason !== null || state.busy} title={reason ?? "Imprimir no molde do relatório do sistema antigo"} onClick={onPrint}><Printer size={15} aria-hidden="true" /> {state.busy ? "Preparando impressão…" : "Imprimir"}</Button>;
}

/**
 * Ajustes de leiaute só destas duas telas (achado S3). A página é um contêiner de consulta; as ações do cabeçalho vão
 * num grupo limitado à largura da página (`100cqi`), que quebra linha em vez de sair da tela; e a lista larga rola dentro
 * do cartão (sem empurrar a página) em vez de cortar à direita. Nada do cabeçalho da biblioteca é redefinido.
 */
export function ProcessReportStyles() {
  return <style>{`
.process-reports-page { container-type: inline-size; }
.process-report-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; max-width: 100cqi; }
.process-report-table { overflow-x: auto; contain: inline-size; }
.process-report-table > .pat-ab-table { min-width: 520px; }
`}</style>;
}

export function ActionAlerts({ exportState, printState }: { readonly exportState?: ReportActionState; readonly printState?: ReportActionState }) {
  const messages = [exportState?.error, printState?.error].filter((message): message is string => Boolean(message));
  if (messages.length === 0) return null;
  return <>{messages.map((message) => <div key={message} role="alert" className="pat-banner pat-banner--error">{message}</div>)}</>;
}

function movementColumns(): DenseColumn<ProcessReportRow>[] {
  const widths: Record<string, string> = { plate: "96px", brand: "11%", model: "13%", drv: "10%", owner: "14%", status: "12%", yard: "12%", entry: "92px", exit: "92px" };
  return [["plate", "Placa"], ["brand", "Marca"], ["model", "Modelo"], ["drv", "DRV"], ["owner", "Proprietário"], ["status", "Situação"], ["yard", "Pátio"], ["entry", "Entrada"], ["exit", "Saída"]].map(([key, header]) => ({ key, header, width: widths[key], render: (row) => <span title={String(valueFor(row, key) ?? "—")}>{valueFor(row, key) ?? "—"}</span> }));
}
function valueFor(row: ProcessReportRow, key: string) { return key === "owner" ? row.ownerName : key === "yard" ? row.yardName : key === "entry" ? formatDate(row.enteredAt) : key === "exit" ? formatDate(row.exitedAt) : row[key as keyof ProcessReportRow] as string | number | null | undefined; }
function MovementDetail({ row, canOpenDossier }: { readonly row: ProcessReportRow; readonly canOpenDossier: boolean }) { return <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-12)" }}><span><strong>Tipo</strong><br />{row.vehicleTypeName ?? "—"}</span><span><strong>Setor</strong><br />{row.sectorName ?? "—"}</span><span><strong>UOP</strong><br />{row.uopName ?? "—"}</span><span><strong>Delegacia</strong><br />{row.authorityName ?? "—"}</span><span><strong>Origem</strong><br />{row.origin ?? "—"}</span><span><strong>Entradas no período</strong><br />{row.entriesInPeriod ?? "—"}</span>{canOpenDossier ? <div className="process-report-detail-actions"><Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(row.id)}`}>Abrir o dossiê do processo</Link></div> : null}</div>; }
function Pager({ pagination, onPage }: { readonly pagination: ProcessMovementsReport["pagination"]; readonly onPage: (offset: number) => void }) { const first = pagination.total ? pagination.offset + 1 : 0; const last = Math.min(pagination.offset + pagination.limit, pagination.total); return <TablePager pageSize={pagination.limit} onPageSize={() => undefined} rangeLabel={`${first}–${last} de ${pagination.total}`} canPrev={pagination.offset > 0} canNext={pagination.offset + pagination.limit < pagination.total} onPrev={() => onPage(Math.max(0, pagination.offset - pagination.limit))} onNext={() => onPage(pagination.offset + pagination.limit)} />; }
