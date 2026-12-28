import { CalendarClock, CheckCircle, FileText, RefreshCw, ScrollText, Search, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import { DenseTable, sortItems, type DenseColumn, type DenseListSort } from "../../../components/dense-list";
import { DetailProp, FilterChip, formatClockTime, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../components/patterns";
import { Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { NOTICE_EDICT_NAVIGATION, isReportNavigationVisible, type ReportNavigationOutletContext } from "../../navigation/report-navigation.access";
import { ProcessReportStyles } from "../../process-reports/pages/ProcessMovementsPage";
import { NotificationEdictPreviewDialog } from "../components/NotificationEdictPreviewDialog";
import { currentMonth, filterEdictItems, missingFieldTotals, MONTH_NAMES, monthFromSearch, monthLabel, previousMonth, viewFromSearch } from "../notificationEdict.service";
import { EDICT_FIELDS, type EdictField, type EdictFilter, type EdictItem, type EdictPreview, type EdictStatus, type EdictView } from "../notificationEdict.types";
import { useNotificationEdict } from "../useNotificationEdict";

// B-LEG-M05-07 (07b): edital mensal de notificação. Tela-modelo: `StockCustodyPage.tsx`.

const BLOCKED_REASON: Record<Exclude<EdictStatus, "ready">, string> = {
  loading: "Aguarde: o edital está sendo carregado",
  error: "O edital não foi carregado. Tente novamente",
  empty: "Não há edital para conferir neste mês",
  forbidden: "Seu perfil não pode conferir o edital",
};

export function NotificationEdictPage() {
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();
  if (navigation?.navigationLoading) return null;
  if (!isReportNavigationVisible(navigation?.reportSession, NOTICE_EDICT_NAVIGATION)) return <Forbidden />;
  return <NotificationEdictReport />;
}

function Forbidden() {
  return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o edital de notificação." />;
}

type SearchPatch = Partial<{ readonly mes: string; readonly filtro: EdictView; readonly placa: string }>;

function NotificationEdictReport() {
  const [params, setParams] = useSearchParams();
  const month = monthFromSearch(params.get("mes"), currentMonth());
  const filter: EdictFilter = { view: viewFromSearch(params.get("filtro")), plate: params.get("placa") ?? "" };
  const edict = useNotificationEdict(month);
  const [dialogKey, setDialogKey] = useState<string | null>(null);
  const { preview, status } = edict;

  // Mês e filtros vivem no endereço: voltar do processo encontra a lista como estava.
  const go = (patch: SearchPatch) => {
    const next = { mes: month, filtro: filter.view, placa: filter.plate, ...patch };
    setParams({ mes: next.mes, ...(next.filtro !== "all" && { filtro: next.filtro }), ...(next.placa && { placa: next.placa }) }, { replace: true });
  };
  const onMonth = (mes: string) => go({ mes, filtro: "all", placa: "" });
  const onView = (filtro: EdictView) => go({ filtro: filter.view === filtro ? "all" : filtro });

  const actions = (
    <div className="process-report-actions">
      <MonthSelect month={month} onMonth={onMonth} />
      <button type="button" className="pat-btn pat-btn--primary" disabled={status !== "ready"} title={status === "ready" ? undefined : BLOCKED_REASON[status]} onClick={() => setDialogKey(edict.key)}>
        <FileText size={14} aria-hidden="true" /> Conferir e baixar
      </button>
    </div>
  );
  return (
    <section className="page-stack process-reports-page" data-screen="notification-edict">
      <ProcessReportStyles />
      <style>{`[data-screen="notification-edict"] .pat-btn:disabled { opacity: .55; cursor: not-allowed; }`}</style>
      <PageHeader kicker="RELATÓRIOS" title="Edital de notificação" subtitle="Veículos com notificação por edital que vence no mês escolhido." actions={actions} />
      {status === "forbidden" ? <Forbidden /> : (
        <>
          {edict.stale ? <StaleDataBanner lastUpdatedAt={edict.updatedAt} onRetry={() => void edict.refresh()} /> : <UpdatedLine at={edict.updatedAt} onRefresh={() => void edict.refresh()} />}
          {status !== "ready" && edict.download.error ? <div role="alert" className="pat-banner pat-banner--error">{edict.download.error}</div> : null}
          <Indicators month={month} preview={preview} view={filter.view} onView={onView} onMonth={onMonth} />
          {preview?.hasIncompleteRequiredFields ? <MissingData items={preview.items} view={filter.view} onView={onView} /> : null}
          <FilterChip label={viewLabel(filter.view)} onClear={() => go({ filtro: "all" })} />
          {status === "loading" ? <div className="ui-card pat-skel" role="status" aria-label="Carregando o edital"><Skeleton lines={8} /></div> : null}
          {status === "error" ? <StatePanel tone="error" title="Não foi possível carregar o edital" detail="Tente novamente para consultar os dados do servidor." actions={<StatePanelAction label="Tentar novamente" onClick={() => void edict.refresh()} />} /> : null}
          {status === "empty" ? <StatePanel tone="empty" title={`Nenhum veículo no edital de ${monthLabel(month)}`} detail="Escolha outro mês para consultar." /> : null}
          {status === "ready" && preview ? <EdictList key={`${edict.key}|${edict.updatedAt}`} items={filterEdictItems(preview.items, filter)} plate={filter.plate} onPlate={(placa) => go({ placa })} /> : null}
          {status === "ready" && preview && dialogKey === edict.key ? (
            <NotificationEdictPreviewDialog preview={preview} download={edict.download} comparison={comparison(preview)} onDownload={() => void edict.downloadPdf(preview.conferenceMark)} onClose={() => setDialogKey(null)} />
          ) : null}
        </>
      )}
    </section>
  );
}

function MonthSelect({ month, onMonth }: { readonly month: string; readonly onMonth: (month: string) => void }) {
  const [year, number] = month.split("-") as [string, string];
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 12 }, (_, index) => String(thisYear + 1 - index));
  if (!years.includes(year)) years.push(year);
  return (
    <>
      <select className="pat-select" aria-label="Mês" value={number} onChange={(event) => onMonth(`${year}-${event.target.value}`)}>
        {MONTH_NAMES.map((name, index) => <option key={name} value={String(index + 1).padStart(2, "0")}>{capitalize(name)}</option>)}
      </select>
      <select className="pat-select" aria-label="Ano" value={year} onChange={(event) => onMonth(`${event.target.value}-${number}`)}>
        {years.map((item) => <option key={item} value={item}>{item}</option>)}
      </select>
    </>
  );
}

function UpdatedLine({ at, onRefresh }: { readonly at: string | null; readonly onRefresh: () => void }) {
  const time = formatClockTime(at);
  if (!time) return null;
  return (
    <p style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>
      <span>Atualizado às {time}</span>
      <button type="button" className="pat-link" onClick={onRefresh}><RefreshCw size={12} aria-hidden="true" /> Atualizar</button>
    </p>
  );
}

function Indicators({ month, preview, view, onView, onMonth }: { readonly month: string; readonly preview: EdictPreview | null; readonly view: EdictView; readonly onView: (view: EdictView) => void; readonly onMonth: (month: string) => void }) {
  const before = previousMonth(month);
  const card = (target: EdictView) => ({ iconBg: "var(--surface-subtle)", pressed: view === target, border: view === target ? "var(--color-status-info)" : undefined, onClick: preview ? () => onView(target) : undefined });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))", gap: "var(--space-12)" }}>
      <KpiStatCard {...card("all")} icon={ScrollText} iconColor="var(--color-core-primary)" value={preview?.totalRecords ?? "—"} label="No edital" hint={preview ? comparison(preview) : undefined} />
      <KpiStatCard {...card("incomplete")} icon={TriangleAlert} iconColor="var(--color-status-danger)" value={preview?.incompleteRows ?? "—"} label="Com dados faltando" hint="impedem o PDF" />
      <KpiStatCard {...card("complete")} icon={CheckCircle} iconColor="var(--color-status-success)" value={preview ? preview.totalRecords - preview.incompleteRows : "—"} label="Completos" hint="prontos para publicar" />
      <KpiStatCard icon={CalendarClock} iconColor="var(--color-core-primary)" iconBg="var(--surface-subtle)" value={preview?.previousMonthTotal ?? "—"} label="Mês anterior" hint={monthLabel(before)} ariaLabel={`Mês anterior: ver o edital de ${monthLabel(before)}`} onClick={preview ? () => onMonth(before) : undefined} />
    </div>
  );
}

function MissingData({ items, view, onView }: { readonly items: readonly EdictItem[]; readonly view: EdictView; readonly onView: (view: EdictView) => void }) {
  return (
    <article className="pat-an-card">
      <div className="pat-an-card__title"><span>O que falta completar</span><small>clique num dado para filtrar a lista</small></div>
      <ProportionBars
        ariaLabel="Filtrar por dado que falta" pressedKey={view.startsWith("missing:") ? view.slice(8) : null} onSelect={(field) => onView(`missing:${field as EdictField}`)}
        items={missingFieldTotals(items).map(({ field, count }) => ({ key: field, label: fieldLabel(field), value: count, displayValue: String(count), color: "var(--color-status-danger)", ariaLabel: `${fieldLabel(field)}: ${count} ${count === 1 ? "veículo" : "veículos"} sem este dado. Filtrar a lista` }))}
      />
    </article>
  );
}

const COLUMNS: readonly DenseColumn<EdictItem>[] = [
  { key: "plate", header: "Placa", width: "92px", sortable: true, sortValue: (row) => row.plate, render: (row) => <span className="pat-mono">{row.plate ?? "—"}</span> },
  { key: "occurrenceNumber", header: "Registro", width: "16%", sortable: true, sortValue: (row) => row.occurrenceNumber, render: (row) => row.occurrenceNumber ?? "—" },
  { key: "owner", header: "Proprietário", sortable: true, sortValue: (row) => row.owner, render: (row) => row.owner ?? "—" },
  { key: "vehicle", header: "Marca / modelo", width: "20%", sortable: true, sortValue: vehicleOf, render: vehicleOf },
  { key: "status", header: "Situação", width: "112px", sortable: true, sortValue: (row) => row.missingFields.length, render: (row) => (row.missingFields.length === 0 ? <StatusPill sm label="Completo" bg="var(--surface-subtle)" fg="var(--color-status-success)" /> : <StatusPill sm label={missingCount(row)} bg="var(--surface-subtle)" fg="var(--color-status-danger)" />) },
];

function EdictList({ items, plate, onPlate }: { readonly items: readonly EdictItem[]; readonly plate: string; readonly onPlate: (plate: string) => void }) {
  const { permissions } = usePermissions();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState(20);
  const [page, setPage] = useState(0);
  // Sem ordenação escolhida, vale a ordem do edital.
  const [sort, setSort] = useState<DenseListSort | null>(null);
  const onSort = (key: string) => { setSort({ key, dir: sort?.key === key && sort.dir === "asc" ? "desc" : "asc" }); setPage(0); };
  // O filtro pode encolher a lista: a página nunca passa da última.
  const start = Math.min(page, Math.max(0, Math.ceil(items.length / pageSize) - 1)) * pageSize;
  const end = Math.min(start + pageSize, items.length);
  return (
    <section className="ui-card" aria-label="Veículos do edital">
      <label className="pat-os-search" style={{ marginBottom: 10 }}>
        <Search size={14} aria-hidden="true" />
        <span className="sr-only">Buscar pela placa</span>
        <input type="search" value={plate} placeholder="Buscar pela placa" onChange={(event) => onPlate(event.target.value)} />
      </label>
      {items.length === 0 ? <StatePanel embedded tone="empty" title="Nenhum veículo com estes filtros" detail="Ajuste o filtro ou a busca para ver os outros veículos do edital." /> : (
        <>
          <DenseTable
            rows={sortItems(items, COLUMNS, sort).slice(start, end)} columns={COLUMNS} keyForRow={(row) => String(row.position)} sort={sort} onSort={onSort} expandedKey={expanded}
            onRowClick={(row) => setExpanded((current) => (current === String(row.position) ? null : String(row.position)))} cellTitle={cellTitle}
            renderDetail={(row) => <EdictDetail row={row} canOpenProcess={permissions.includes("impound:read")} />}
          />
          <TablePager pageSize={pageSize} onPageSize={(size) => { setPageSize(size); setPage(0); }} rangeLabel={`${start + 1}–${end} de ${items.length}`} canPrev={start > 0} canNext={end < items.length} onPrev={() => setPage(start / pageSize - 1)} onNext={() => setPage(start / pageSize + 1)} />
        </>
      )}
    </section>
  );
}

function EdictDetail({ row, canOpenProcess }: { readonly row: EdictItem; readonly canOpenProcess: boolean }) {
  const prop = ({ key }: (typeof EDICT_FIELDS)[number]) => <DetailProp key={key} label={fieldLabel(key)}>{row.missingFields.includes(key) ? <b style={{ color: "var(--color-status-danger)" }}>Falta preencher</b> : row[key] ?? "—"}</DetailProp>;
  return (
    <div className="pat-ab-detail-content">
      {row.missingFields.length > 0 ? <div className="pat-banner pat-banner--warning" style={{ margin: 0 }}>Falta: {row.missingFields.map(fieldLabel).join(", ")}</div> : null}
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
        <div className="pat-ab-detail-col">{EDICT_FIELDS.slice(0, 3).map(prop)}</div>
        <div className="pat-ab-detail-col">{EDICT_FIELDS.slice(3).map(prop)}</div>
      </div>
      {canOpenProcess && row.plate ? <div className="pat-ab-detail-actions"><Link className="pat-btn" to={`/patios/processos?q=${encodeURIComponent(row.plate)}`}>Ver o processo desta placa</Link></div> : null}
    </div>
  );
}

function cellTitle(row: EdictItem, key: string): string | undefined {
  if (key === "vehicle") return vehicleOf(row);
  if (key === "status") return row.missingFields.length ? `Falta: ${row.missingFields.map(fieldLabel).join(", ")}` : "Completo";
  return row[key as EdictField] ?? undefined;
}

function vehicleOf(row: EdictItem): string { return [row.brand, row.model].filter(Boolean).join(" ") || "—"; }
function missingCount(row: EdictItem): string { return row.missingFields.length === 1 ? "Falta 1 dado" : `Faltam ${row.missingFields.length} dados`; }
/** Nome curto na tela; o cabeçalho por extenso do edital fica na janela. */
function fieldLabel(field: EdictField): string { return field === "creditor" ? "Credor" : EDICT_FIELDS.find(({ key }) => key === field)!.label; }
function capitalize(value: string): string { return value.charAt(0).toUpperCase() + value.slice(1); }

function viewLabel(view: EdictView): string | null {
  if (view === "all") return null;
  if (view === "complete") return "Completos";
  if (view === "incomplete") return "Com dados faltando";
  return `Sem ${fieldLabel(view.slice(8) as EdictField)}`;
}

/** Comparação dos dois totais que o servidor mandou. */
function comparison({ totalRecords, previousMonthTotal }: EdictPreview): string {
  const difference = totalRecords - previousMonthTotal;
  if (difference === 0) return "Mesma quantidade do mês anterior";
  return `${Math.abs(difference)} a ${difference > 0 ? "mais" : "menos"} que no mês anterior`;
}
