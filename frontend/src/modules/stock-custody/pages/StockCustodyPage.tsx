import { CarFront, Clock, HandCoins, Hourglass, Printer, RefreshCw } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";

import { ColumnBars, type ColumnBarTone } from "../../../components/charts/DayBars";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, FilterChip, formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../components/patterns";
import { Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { STOCK_CUSTODY_NAVIGATION, isReportNavigationVisible, type ReportNavigationOutletContext } from "../../navigation/report-navigation.access";
import { formatMoney } from "../../patios/charges/charges.adapter";
import { formatDate } from "../../process-reports/components/ProcessReportPrint";
import { FiltersButton, ProcessReportStyles } from "../../process-reports/pages/ProcessMovementsPage";
import { useReportSessionKey } from "../../report-common/useReportSessionKey";
import { useReportPaletteSource } from "../../report-common/useReportPaletteSource";
import { StockCustodyPrintPortal } from "../components/StockCustodyPrint";
import { filtersFromSearch, normalizePlate, searchFromFilters, STOCK_PRINT_MAX } from "../stock-custody.service";
import type { StockAgingBin, StockAgingTotal, StockFilters, StockItem, StockOption, StockOrder, StockReport, StockStatus } from "../stock-custody.types";
import { useStockCustody } from "../useStockCustody";

type FilterPatch = Partial<Omit<StockFilters, "limit" | "offset">>;

export function StockCustodyPage() {
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();
  const sessionKey = useReportSessionKey();
  if (navigation?.navigationLoading) return null;
  if (!isReportNavigationVisible(navigation?.reportSession, STOCK_CUSTODY_NAVIGATION)) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o estoque em custódia." />;
  }
  return <StockCustodyReport key={sessionKey} />;
}

function StockCustodyReport() {
  const { permissions } = usePermissions();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromSearch(params), [params]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const compact = useNarrowScreen();
  const model = useStockCustody(filters, permissions.includes("vehicle_types:read"));
  const go = useCallback((next: StockFilters) => {
    setExpandedId(null);
    setParams(searchFromFilters(next), { replace: true });
  }, [setParams]);
  const { searchVehicles } = model;
  const searchFromSidebar = useCallback(async (term: string) => {
    const plate = normalizePlate(term);
    if (plate.length < 2) return [];
    const items = await searchVehicles(plate);
    return items.map((row) => ({
      id: row.processId,
      label: [row.plate ?? "Veículo sem placa", row.brand, row.model, row.yardName].filter(Boolean).join(" · "),
      open: () => {
        go({ ...filters, plate, offset: 0 });
        setExpandedId(row.processId);
      },
    }));
  }, [filters, go, searchVehicles]);
  useReportPaletteSource(model.status === "forbidden" ? null : searchFromSidebar);
  const patch = (change: FilterPatch) => go({ ...filters, ...change, offset: 0 });
  return (
    <>
      <StockCustodyContent
        status={model.status} list={model.list} summary={model.summary} stale={model.stale} updatedAt={model.updatedAt} permissions={permissions}
        filters={filters} yards={model.yards} vehicleTypes={model.vehicleTypes} filtersOpen={filtersOpen} expandedId={expandedId} printState={model.printState} compact={compact}
        onFilters={patch} onPage={(offset) => go({ ...filters, offset })} onToggleFilters={() => setFiltersOpen((open) => !open)}
        onExpand={(id) => setExpandedId((current) => (current === id ? null : id))} onRetry={() => void model.refresh()} onPrint={() => void model.print()}
      />
      {model.printData ? <StockCustodyPrintPortal data={model.printData} filterLabel={describeFilters(model.printData.filters, model.yards, model.vehicleTypes)} onDone={model.clearPrint} /> : null}
    </>
  );
}

const NARROW = "(max-width: 1180px)";

export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

export type StockCustodyContentProps = {
  readonly status: StockStatus;
  /** Lista dos filtros de agora; `null` enquanto carrega ou quando falhou. */
  readonly list: StockReport | null;
  /** Indicadores e gráfico: o estoque do pátio, tipo e placa escolhidos, sem a faixa de dias. */
  readonly summary: StockReport | null;
  readonly stale: boolean;
  readonly updatedAt: string | null;
  readonly permissions: readonly string[];
  readonly filters: StockFilters;
  readonly yards: readonly StockOption[];
  readonly vehicleTypes: readonly StockOption[];
  readonly filtersOpen: boolean;
  readonly expandedId: string | null;
  readonly printState: { readonly busy: boolean; readonly error: string | null };
  /** Tela estreita: ficam placa, veículo, pátio, dias e saldo; o resto está no detalhe da linha. */
  readonly compact?: boolean;
  readonly onFilters: (change: FilterPatch) => void;
  readonly onPage: (offset: number) => void;
  readonly onToggleFilters: () => void;
  readonly onExpand: (id: string) => void;
  readonly onRetry: () => void;
  readonly onPrint: () => void;
};

export function StockCustodyContent(props: StockCustodyContentProps) {
  const { filters, list, summary, status } = props;
  const outside = filters.recorte === "fora_do_estoque";
  // Sem os totais do servidor, a pessoa não vê valores: nenhum cartão, coluna ou ordenação de dinheiro.
  const money = (list ?? summary)?.totalIntegral !== undefined;
  const printReason = printUnavailable(status, list, outside);
  const actions = (
    <div className="process-report-actions">
      <FiltersButton open={props.filtersOpen} onToggle={props.onToggleFilters} />
      <button type="button" className="pat-btn pat-btn--primary" disabled={printReason !== null || props.printState.busy} title={printReason ?? "Imprimir a lista com os filtros de agora"} onClick={props.onPrint}>
        <Printer size={14} aria-hidden="true" /> {props.printState.busy ? "Preparando impressão…" : "Imprimir"}
      </button>
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="stock-custody">
      <ProcessReportStyles />
      <PageHeader kicker="RELATÓRIOS" title="Estoque em custódia" subtitle="Veículos parados nos pátios, com os dias de permanência e o saldo devedor de cada um." actions={status === "forbidden" ? undefined : actions} />
      {status === "forbidden" ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o estoque em custódia." />
      ) : (
        <>
          {props.filtersOpen ? <StockFilterCard {...props} /> : null}
          {props.printState.error ? <div role="alert" className="pat-banner pat-banner--error">{props.printState.error}</div> : null}
          {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={props.onRetry} /> : <UpdatedLine at={props.updatedAt} onRefresh={props.onRetry} />}
          <StockIndicators {...props} money={money} />
          {summary && summary.total > 0 ? <StockAnalysis {...props} summary={summary} money={money} /> : null}
          <ActiveFilters {...props} />
          <StockList {...props} money={money} outside={outside} />
        </>
      )}
    </section>
  );
}

function UpdatedLine({ at, onRefresh }: { readonly at: string | null; readonly onRefresh: () => void }) {
  const time = formatClockTime(at);
  if (!time) return null;
  return (
    <p style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>
      <span>Atualizado às {time} · dias contados até agora, com o dia da entrada</span>
      <button type="button" className="pat-link" onClick={onRefresh}><RefreshCw size={12} aria-hidden="true" /> Atualizar</button>
    </p>
  );
}

function StockIndicators({ filters, summary, money, onFilters }: StockCustodyContentProps & { readonly money: boolean }) {
  const inStock = filters.recorte === "estoque";
  const noDays = filters.daysMin === undefined && filters.daysMax === undefined;
  const over = (days: number) => inStock && filters.daysMin === days && filters.daysMax === undefined;
  const byBalance = inStock && filters.order === "integral_due_desc";
  const currency = summary?.currency;
  const pick = (days: number) => onFilters(over(days) ? { daysMin: undefined, daysMax: undefined } : { recorte: "estoque", daysMin: days, daysMax: undefined });
  const color = "var(--color-core-primary)";
  const ready = summary !== null;
  const ring = (on: boolean) => (on ? "var(--color-status-info)" : undefined);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(235px, 1fr))", gap: "var(--space-12)" }}>
      <KpiStatCard icon={CarFront} iconColor={color} iconBg="var(--surface-subtle)" value={summary ? integer(summary.total) : "—"} label="Em custódia" hint="no estoque, em qualquer faixa de dias" pressed={inStock && noDays} border={ring(inStock && noDays)} onClick={ready ? () => onFilters({ recorte: "estoque", daysMin: undefined, daysMax: undefined }) : undefined} />
      <KpiStatCard icon={Clock} iconColor="var(--color-status-warning)" iconBg="var(--surface-subtle)" value={summary ? integer(summary.over30.count) : "—"} label="30+ dias" hint={balanceHint(summary?.over30, currency)} pressed={over(30)} border={ring(over(30))} onClick={ready ? () => pick(30) : undefined} />
      <KpiStatCard icon={Hourglass} iconColor="var(--color-status-danger)" iconBg="var(--surface-subtle)" value={summary ? integer(summary.over90.count) : "—"} label="90+ dias" hint={balanceHint(summary?.over90, currency)} pressed={over(90)} border={ring(over(90))} onClick={ready ? () => pick(90) : undefined} />
      {money || !ready ? (
        <KpiStatCard icon={HandCoins} iconColor={color} iconBg="var(--surface-subtle)" value={formatMoney(summary?.totalIntegral, currency)} label="Saldo total" hint={summary?.totalCapped !== undefined ? `${formatMoney(summary.totalCapped, currency)} até o teto de ${integer(summary.capDays)} dias` : undefined} ariaLabel="Saldo total: ver os maiores saldos primeiro" pressed={byBalance} border={ring(byBalance)} onClick={ready ? () => onFilters({ recorte: "estoque", order: byBalance ? undefined : "integral_due_desc" }) : undefined} />
      ) : null}
    </div>
  );
}

const TONES: readonly ColumnBarTone[] = ["age-recent", "age-week", "age-old", "age-old", "age-critical", "age-critical"];

function StockAnalysis({ filters, summary, money, onFilters }: StockCustodyContentProps & { readonly summary: StockReport; readonly money: boolean }) {
  const selected = filters.recorte === "estoque" ? summary.aging.find((bin) => bin.minDays === filters.daysMin && (bin.maxDays ?? undefined) === filters.daysMax) : undefined;
  const toggle = (bin: StockAgingBin) => onFilters(selected?.key === bin.key ? { daysMin: undefined, daysMax: undefined } : { recorte: "estoque", daysMin: bin.minDays, daysMax: bin.maxDays ?? undefined });
  const longest = summary.aging.find((bin) => bin.maxDays === null && bin.count > 0);
  const top = money ? summary.items[0] : undefined;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-12)" }}>
      <article className="pat-an-card" style={{ flex: "2 1 380px" }}>
        <div className="pat-an-card__title"><span>Permanência no pátio</span><small>clique numa faixa para filtrar a lista</small></div>
        <div style={{ maxWidth: 540, margin: "0 auto" }}><ColumnBars
          ariaLabel="Filtrar por dias de permanência" height={168} barHeight={92} pressedKey={selected?.key ?? null}
          onSelect={(key) => { const bin = summary.aging.find((item) => item.key === key); if (bin) toggle(bin); }}
          items={summary.aging.map((bin, index) => ({
            key: bin.key,
            label: `${binLabel(bin)}${bin.integralDue !== undefined ? ` ${shortMoney(bin.integralDue, summary.currency)}` : ""}`,
            ariaLabel: `${binLabel(bin)}: ${vehicles(bin.count)}${bin.integralDue !== undefined ? `, ${formatMoney(bin.integralDue, summary.currency)} de saldo` : ""}. Filtrar a lista`,
            value: bin.count,
            bars: [{ tone: TONES[index] ?? "age-critical", value: bin.count }],
          }))}
        /></div>
      </article>
      {longest || top ? (
        <article className="pat-an-card" style={{ flex: "1 1 230px" }}>
          <div className="pat-an-card__title"><span>O que pede atenção</span></div>
          <div className="aparos-atencao" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
            {longest ? (
              <button type="button" aria-pressed={selected?.key === longest.key} onClick={() => toggle(longest)}>
                <b>{integer(longest.count)}</b>
                <span>{longest.count === 1 ? "veículo" : "veículos"} há {binLabel(longest)}{longest.integralDue !== undefined ? `, com ${formatMoney(longest.integralDue, summary.currency)} de saldo` : ""}</span>
              </button>
            ) : null}
            {top?.integralDue !== undefined ? (
              <button type="button" aria-pressed={filters.recorte === "estoque" && filters.order === "integral_due_desc"} onClick={() => onFilters({ recorte: "estoque", order: "integral_due_desc", daysMin: undefined, daysMax: undefined })}>
                <b>{formatMoney(top.integralDue, summary.currency)}</b>
                <span>maior saldo: {top.plate ?? "sem placa"}, {integer(top.days)} {top.days === 1 ? "dia" : "dias"}{top.yardName ? `, ${top.yardName}` : ""}. Ver os maiores primeiro</span>
              </button>
            ) : null}
          </div>
        </article>
      ) : null}
    </div>
  );
}

function StockFilterCard({ filters, yards, vehicleTypes, onFilters }: StockCustodyContentProps) {
  const clean = filters.yardId === undefined && filters.vehicleTypeId === undefined && filters.daysMin === undefined && filters.daysMax === undefined && !filters.plate;
  return (
    <div className="pat-filter-card" id="rel-filtros" role="group" aria-label="Filtros do estoque">
      <div className="pat-filter-grid">
        {yards.length > 0 ? <FilterSelect id="estoque-patio" label="Pátio" all="Todos os seus pátios" value={filters.yardId} options={yards} onChange={(yardId) => onFilters({ yardId })} /> : null}
        {vehicleTypes.length > 0 ? <FilterSelect id="estoque-tipo" label="Tipo de veículo" all="Todos os tipos" value={filters.vehicleTypeId} options={vehicleTypes} onChange={(vehicleTypeId) => onFilters({ vehicleTypeId })} /> : null}
        <PlateFilter value={filters.plate ?? ""} onChange={(plate) => onFilters({ plate: plate || undefined })} />
        <button type="button" className="pat-btn" style={{ justifySelf: "start" }} disabled={clean} onClick={() => onFilters({ yardId: undefined, vehicleTypeId: undefined, daysMin: undefined, daysMax: undefined, plate: undefined })}>Limpar filtros</button>
      </div>
    </div>
  );
}

export function FilterSelect(props: { readonly id: string; readonly label: string; readonly all: string; readonly value?: string; readonly options: readonly StockOption[]; readonly onChange: (value: string | undefined) => void }) {
  return (
    <div className="pat-filter-field">
      <label htmlFor={props.id}>{props.label}</label>
      <select id={props.id} value={props.value ?? ""} onChange={(event) => props.onChange(event.target.value || undefined)}>
        <option value="">{props.all}</option>
        {props.options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    </div>
  );
}

function ActiveFilters({ filters, yards, vehicleTypes, onFilters }: StockCustodyContentProps) {
  const chips: readonly { readonly label: string | null; readonly clear: FilterPatch }[] = [
    { label: daysLabel(filters), clear: { daysMin: undefined, daysMax: undefined } },
    { label: filters.yardId ? `Pátio: ${nameOf(yards, filters.yardId)}` : null, clear: { yardId: undefined } },
    { label: filters.vehicleTypeId ? `Tipo: ${nameOf(vehicleTypes, filters.vehicleTypeId)}` : null, clear: { vehicleTypeId: undefined } },
    { label: filters.plate ? `Placa: ${filters.plate}` : null, clear: { plate: undefined } },
    { label: filters.recorte === "estoque" && filters.order === "integral_due_desc" ? "Maiores saldos primeiro" : null, clear: { order: undefined } },
  ];
  const active = chips.filter((chip) => chip.label !== null);
  if (active.length === 0) return null;
  return <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center" }}>{active.map((chip) => <FilterChip key={chip.label} label={chip.label} onClear={() => onFilters(chip.clear)} />)}</div>;
}

function StockList(props: StockCustodyContentProps & { readonly money: boolean; readonly outside: boolean }) {
  const { filters, list, status, money, outside } = props;
  const field = (filters.order ?? "days_desc").replace(/_(asc|desc)$/, "");
  const sort = { key: SORT_KEYS.find((item) => item.field === field)?.key ?? "days", dir: filters.order?.endsWith("_asc") ? "asc" as const : "desc" as const };
  const onSort = (key: string) => {
    const target = SORT_KEYS.find((item) => item.key === key);
    if (!target) return;
    const dir = sort.key === key && sort.dir === "desc" ? "asc" : "desc";
    props.onFilters({ order: `${target.field}_${dir}` as StockOrder });
  };
  const toOutside = () => props.onFilters({ recorte: "fora_do_estoque", daysMin: undefined, daysMax: undefined, order: filters.order?.startsWith("integral") ? undefined : filters.order });
  return (
    <section className="ui-card" aria-label="Veículos">
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <div className="pat-os-tabs" role="tablist" aria-label="Recorte da lista">
          <RecorteTab label="No estoque" active={!outside} onClick={() => props.onFilters({ recorte: "estoque" })} />
          <RecorteTab label="Fora do estoque" active={outside} onClick={toOutside} />
        </div>
        {list && !outside ? <ListTotals list={list} /> : null}
      </div>
      {outside ? <p style={{ margin: "0 0 10px", fontSize: 12, color: "var(--text-secondary)" }}>Veículos no pátio que não entram na conta do estoque, como os que estão em leilão ou com restrição. Eles aparecem com os dias e sem saldo.</p> : null}
      {status === "loading" ? <div className="pat-skel"><Skeleton lines={8} /></div> : null}
      {status === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar o estoque" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
      {status === "empty" ? <StatePanel
        embedded tone="empty"
        title={filters.offset > 0 ? "Nenhum veículo nesta página" : outside ? "Nenhum veículo fora do estoque com estes filtros" : "Nenhum veículo em custódia com estes filtros"}
        detail="Ajuste os filtros para consultar outros veículos."
        actions={filters.offset > 0 ? <StatePanelAction label="Voltar à primeira página" onClick={() => props.onPage(0)} /> : undefined}
      /> : null}
      {status === "ready" && list ? (
        <>
          <div className={props.compact ? undefined : "process-report-table"}>
            <DenseTable
              rows={list.items} keyForRow={(row) => row.processId} columns={stockColumns(money, outside, list).filter((column) => !props.compact || COMPACT_KEYS.has(column.key))} sort={sort} onSort={onSort} expandedKey={props.expandedId}
              onRowClick={(row) => props.onExpand(row.processId)} cellTitle={(row, key) => cellText(row, key, list)}
              renderDetail={(row) => <StockDetail row={row} list={list} outside={outside} money={money} canOpenProcess={props.permissions.includes("impound:read")} />}
            />
          </div>
          <StockPager list={list} outside={outside} onPage={props.onPage} />
        </>
      ) : null}
    </section>
  );
}

function RecorteTab({ label, active, onClick }: { readonly label: string; readonly active: boolean; readonly onClick: () => void }) {
  return <button type="button" role="tab" aria-selected={active} className={active ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={onClick}>{label}</button>;
}

function PlateFilter({ value, onChange }: { readonly value: string; readonly onChange: (plate: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  return (
    <form className="pat-filter-field" onSubmit={(event) => { event.preventDefault(); onChange(draft); }}>
      <label htmlFor="estoque-placa">Placa</label>
      <input id="estoque-placa" value={draft} onChange={(event) => setDraft(normalizePlate(event.currentTarget.value))} />
      <button type="submit" className="pat-btn" disabled={draft === value}>Aplicar placa</button>
    </form>
  );
}

function ListTotals({ list }: { readonly list: StockReport }) {
  return (
    <span className="pat-os-count" data-totais="">
      <b>{vehicles(list.total)}</b>
      {list.totalIntegral !== undefined ? <> · saldo <b>{formatMoney(list.totalIntegral, list.currency)}</b></> : null}
      {list.totalCapped !== undefined ? <> · até o teto <b>{formatMoney(list.totalCapped, list.currency)}</b></> : null}
    </span>
  );
}

const SORT_KEYS: readonly { readonly key: string; readonly field: string }[] = [
  { key: "plate", field: "plate" }, { key: "entry", field: "entered" }, { key: "days", field: "days" }, { key: "integral", field: "integral_due" },
];

const COMPACT_KEYS: ReadonlySet<string> = new Set(["plate", "vehicle", "yard", "days", "integral"]);

function stockColumns(money: boolean, outside: boolean, list: StockReport): DenseColumn<StockItem>[] {
  const cell = (key: string) => (row: StockItem) => cellText(row, key, list);
  return [
    { key: "plate", header: "Placa", width: "100px", sortable: true, render: (row) => <span className="pat-mono">{cellText(row, "plate", list)}</span> },
    { key: "vehicle", header: "Marca / modelo", render: cell("vehicle") },
    { key: "type", header: "Tipo", width: "13%", render: cell("type") },
    { key: "yard", header: "Pátio", width: "15%", render: cell("yard") },
    { key: "entry", header: "Entrada", width: "106px", sortable: true, tabular: true, render: cell("entry") },
    { key: "days", header: "Dias", width: "82px", sortable: true, align: "right", tabular: true, render: (row) => <b>{cellText(row, "days", list)}</b> },
    ...(money ? [
      { key: "integral", header: "Saldo", width: "128px", sortable: !outside, align: "right" as const, tabular: true, render: (row: StockItem) => <b>{cellText(row, "integral", list)}</b> },
      { key: "capped", header: "Até o teto", width: "122px", align: "right" as const, tabular: true, render: cell("capped") },
    ] : []),
  ];
}

function cellText(row: StockItem, key: string, list: StockReport): string {
  switch (key) {
    case "plate": return row.plate ?? "—";
    case "vehicle": return [row.brand, row.model].filter(Boolean).join(" ") || "—";
    case "type": return row.vehicleTypeName ?? "—";
    case "yard": return row.yardName ?? "—";
    case "entry": return formatDate(row.enteredAt);
    case "days": return integer(row.days);
    case "integral": return formatMoney(row.integralDue, list.currency);
    default: return formatMoney(row.cappedDue, list.currency);
  }
}

function StockDetail({ row, list, outside, money, canOpenProcess }: { readonly row: StockItem; readonly list: StockReport; readonly outside: boolean; readonly money: boolean; readonly canOpenProcess: boolean }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <div className="pat-ab-detail-col">
          <DetailProp label="Placa">{row.plate ?? "—"}</DetailProp>
          <DetailProp label="Marca">{row.brand ?? "—"}</DetailProp>
          <DetailProp label="Modelo">{row.model ?? "—"}</DetailProp>
          <DetailProp label="Tipo">{row.vehicleTypeName ?? "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Pátio">{row.yardName ?? "—"}</DetailProp>
          <DetailProp label="Filial">{row.branchName ?? "—"}</DetailProp>
          <DetailProp label="Entrada">{formatDateTime(row.enteredAt)}</DetailProp>
          <DetailProp label="Permanência">{integer(row.days)} {row.days === 1 ? "dia" : "dias"}, com o dia da entrada</DetailProp>
        </div>
        {money ? (
          <div className="pat-ab-detail-col">
            <DetailProp label="Saldo">{formatMoney(row.integralDue, list.currency)}{outside ? " (fora da conta do estoque)" : ""}</DetailProp>
            {outside ? null : <DetailProp label="Até o teto">{formatMoney(row.cappedDue, list.currency)} (diárias até {integer(list.capDays)} dias)</DetailProp>}
            {outside ? null : <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>O saldo é o mesmo da guia de débitos do processo.</span>}
          </div>
        ) : null}
      </div>
      {canOpenProcess ? <div className="pat-ab-detail-actions"><Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(row.processId)}`}>Abrir o processo</Link></div> : null}
    </div>
  );
}

/** Fora do estoque o servidor não conta o conjunto: a paginação segue enquanto a página vier cheia, sem inventar total. */
function StockPager({ list, outside, onPage }: { readonly list: StockReport; readonly outside: boolean; readonly onPage: (offset: number) => void }) {
  const last = list.offset + list.items.length;
  const canNext = outside ? list.items.length === list.limit : last < list.total;
  return <TablePager pageSize={list.limit} pageSizeOptions={[list.limit]} onPageSize={() => undefined} rangeLabel={`${integer(list.offset + 1)}–${integer(last)}${outside ? "" : ` de ${integer(list.total)}`}`} canPrev={list.offset > 0} canNext={canNext} onPrev={() => onPage(Math.max(0, list.offset - list.limit))} onNext={() => onPage(list.offset + list.limit)} />;
}

function printUnavailable(status: StockStatus, list: StockReport | null, outside: boolean): string | null {
  if (status === "loading") return "Aguarde: a lista ainda está carregando.";
  if (status === "forbidden") return "Seu perfil não pode consultar este relatório.";
  if (status === "error") return "Nada para imprimir: a lista não carregou.";
  if (status === "empty" || !list) return "Nenhuma linha para imprimir com estes filtros.";
  if (!outside && list.total > STOCK_PRINT_MAX) return "Mais de 2.000 veículos: filtre por pátio, tipo ou dias para imprimir.";
  return null;
}

export function describeFilters(filters: StockFilters, yards: readonly StockOption[], types: readonly StockOption[]): string {
  const days = daysLabel(filters);
  return [
    `Emitido em ${formatDateTime(new Date().toISOString())}`,
    filters.recorte === "estoque" ? "Veículos no estoque" : "Veículos fora do estoque",
    filters.yardId ? `Pátio: ${nameOf(yards, filters.yardId)}` : "Todos os pátios do seu acesso",
    ...(filters.vehicleTypeId ? [`Tipo: ${nameOf(types, filters.vehicleTypeId)}`] : []),
    ...(days ? [days] : []),
    ...(filters.plate ? [`Placa: ${filters.plate}`] : []),
  ].join(" · ");
}

function daysLabel({ daysMin, daysMax }: StockFilters): string | null {
  if (daysMin === undefined && daysMax === undefined) return null;
  if (daysMax === undefined) return `${integer(daysMin ?? 0)} dias ou mais`;
  return daysMin ? `${integer(daysMin)} a ${integer(daysMax)} dias` : `Até ${integer(daysMax)} dias`;
}
function binLabel({ minDays, maxDays }: StockAgingBin): string {
  if (maxDays === null) return `${integer(minDays)} dias ou mais`;
  return minDays === 0 ? `até ${integer(maxDays)} dias` : `${integer(minDays)}–${integer(maxDays)} dias`;
}
function balanceHint(total: StockAgingTotal | undefined, currency: string | undefined): string | undefined { return total?.integralDue === undefined || total.count === 0 ? undefined : `${formatMoney(total.integralDue, currency)} de saldo`; }
function nameOf(options: readonly StockOption[], id: string): string { return options.find((option) => option.id === id)?.name ?? "selecionado"; }
function vehicles(value: number): string { return `${integer(value)} ${value === 1 ? "veículo" : "veículos"}`; }
function integer(value: number): string { return value.toLocaleString("pt-BR"); }
/** Forma curta do valor do servidor, só para caber embaixo da barra; o valor inteiro vai no texto acessível. */
export function shortMoney(value: string, currency: string): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(amount);
}
function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date);
}
