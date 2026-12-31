import { Filter, ListChecks, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ProportionBars } from "../../components/charts/ProportionBars";
import { DenseTable } from "../../components/dense-list/DenseTable";
import type { DenseColumn } from "../../components/dense-list/types";
import {
  DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill, TablePager,
} from "../../components/patterns";
import { Skeleton } from "../../components/ui";
import type { RollbackRow, RollbackView } from "./legacy-rollback.service";
import { canConfirmDestination, rollbackSteps, type RollbackStep } from "./rollback-actions";
import { RollbackActionWindow } from "./RollbackActionWindow";
import { RollbackDialog } from "./RollbackDialog";
import { useCurrentRollback } from "./useCurrentRollback";

const tabs = [
  { key: "all", label: "Todos" },
  { key: "progress", label: "Andamento" },
  { key: "stamps", label: "Carimbos" },
  { key: "destinations", label: "Destinos" },
] as const;
const statuses = {
  recorded: { label: "Registrado", bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" },
  confirmed: { label: "Confirmado", bg: "var(--tela-sucesso-fundo)", fg: "var(--tela-sucesso)" },
  pending: { label: "Pendente", bg: "var(--tela-aviso-fundo)", fg: "var(--tela-aviso-forte)" },
} as const;
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const dateOnly = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });
const formatWhen = (value: string | null, format = dateTime) => value ? format.format(new Date(value)) : "—";
const sectionLabel = (category: RollbackRow["category"]) => tabs.find(({ key }) => key === category)?.label;

type WindowKind = "stamps" | "reconciliation";
const readFilterDay = (day: string | null) => day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
const displayDay = (day: string) => dateOnly.format(new Date(day + "T12:00:00"));

const columns: readonly DenseColumn<RollbackRow>[] = [
  { key: "title", header: "Registro", render: (row) => row.title },
  { key: "category", header: "Etapa", width: "23%", render: (row) => sectionLabel(row.category) },
  { key: "status", header: "Situação", width: "110px", render: (row) => <StatusPill sm {...statuses[row.status]} /> },
  { key: "date", header: "Data", width: "100px", render: (row) => formatWhen(row.date, dateOnly) },
];

export function LegacyRollbackPage() {
  const { tenantId, result, refresh } = useCurrentRollback();
  const [requesting, setRequesting] = useState(false);
  if (tenantId && result.status === "ready" && result.view.rollbackId !== null) {
    return <RollbackDashboard key={tenantId} tenantId={tenantId} view={result.view} stale={result.stale} onRetry={() => void refresh()} />;
  }
  const requestable = result.status === "ready" ? result.view : null;
  return (
    <div className="legacy-rollback" data-aparencia="A">
      <PageHeader kicker="ADMINISTRAÇÃO" title="Volta ao sistema antigo" subtitle="Acompanhe a situação e as evidências da volta." />
      {result.status === "loading" && <div role="status" aria-label="Consultando a volta"><Skeleton /></div>}
      {(result.status === "empty" || requestable) && <StatePanel tone="empty" title="Nenhuma volta registrada"
        detail="O lote corrente ainda não tem uma solicitação de volta."
        actions={requestable?.actions.includes("REQUEST") && <StatePanelAction label={rollbackSteps.REQUEST.label} onClick={() => setRequesting(true)} />} />}
      {requesting && requestable && tenantId && <RollbackActionWindow tenantId={tenantId} view={requestable} step="REQUEST"
        onClose={() => setRequesting(false)} onDone={() => { setRequesting(false); void refresh(); }} />}
      {result.status === "error" && (result.forbidden
        ? <StatePanel tone="forbidden" title="Acesso não permitido" detail={result.message} />
        : <StatePanel tone="error" title="Consulta indisponível" detail={result.message}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} />
      )}
    </div>
  );
}

export function RollbackDashboard({ tenantId, view, stale, onRetry }: { tenantId: string; view: RollbackView; stale: boolean; onRetry: () => void }) {
  const [search, setSearch] = useSearchParams();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [windowKind, setWindowKind] = useState<WindowKind | null>(null);
  const [action, setAction] = useState<{ step: RollbackStep; row?: RollbackRow } | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const tab = tabs.find(({ key }) => key === search.get("aba")) ?? tabs[0];
  const selectedStatus = search.get("situacao") ?? "";
  const starts = readFilterDay(search.get("de"));
  const ends = readFilterDay(search.get("ate"));
  const invalidPeriod = Boolean(starts && ends && starts > ends);
  const setFilters = (values: Record<string, string>) => {
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setExpanded(null);
    setPage(1);
    setSearch(next, { replace: true });
  };
  const selectKpi = (aba: string, situacao = "") => {
    const active = tab.key === aba && selectedStatus === situacao;
    setFilters({ aba: active ? "" : aba, situacao: active ? "" : situacao });
  };
  const lower = starts ? Date.parse(starts + "T00:00:00") : Number.NEGATIVE_INFINITY;
  const upper = ends ? Date.parse(ends + "T23:59:59.999") : Number.POSITIVE_INFINITY;
  const visible = view.rows.filter((row) => (
    (tab.key === "all" || row.category === tab.key) &&
    (!selectedStatus || row.status === selectedStatus) &&
    (!starts && !ends || (row.date !== null && Date.parse(row.date) >= lower && Date.parse(row.date) <= upper))
  ));
  const stamps = view.rows.filter(({ category }) => category === "stamps");
  const pending = view.captured - view.confirmed;
  const effectivePage = Math.min(page, Math.max(1, Math.ceil(visible.length / pageSize)));
  const start = (effectivePage - 1) * pageSize;
  const kpis = [
    { label: "Carimbos registrados", count: stamps.length, tab: "stamps", status: "", hint: "No histórico da volta" },
    { label: "Registros capturados", count: view.captured, tab: "destinations", status: "", hint: "Incluídos desde a abertura" },
    { label: "Destinos confirmados", count: view.confirmed, tab: "destinations", status: "confirmed", hint: "Com confirmação registrada" },
    { label: "Destinos pendentes", count: pending, tab: "destinations", status: "pending", hint: "Aguardam confirmação" },
  ];
  const destinations = [
    { key: "confirmed", label: "Confirmados", value: view.confirmed, displayValue: String(view.confirmed), color: "var(--tela-ok-marca)" },
    { key: "pending", label: "Pendentes", value: pending, displayValue: String(pending), color: "var(--tela-aviso-marca)" },
  ];
  // O destino se confirma registro a registro, na linha dele.
  const nextSteps = view.actions.filter((step) => step !== "CONFIRM_DESTINATION");
  return (
    <div className="legacy-rollback" data-aparencia="A">
      <PageHeader kicker="ADMINISTRAÇÃO" title="Volta ao sistema antigo"
        subtitle={<>{view.phase} · {view.status}</>}
        actions={<>
          <button type="button" className="pat-btn" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}>
            <Filter size={15} /> Filtrar
          </button>
          <button type="button" className="pat-btn" onClick={() => setWindowKind("stamps")}><ShieldCheck size={15} /> Carimbos</button>
          <button type="button" className="pat-btn" onClick={() => setWindowKind("reconciliation")}><ListChecks size={15} /> Conciliação</button>
          {nextSteps.map((step, index) => (
            <button key={step} type="button" className={index === nextSteps.length - 1 ? "pat-btn pat-btn--primary" : "pat-btn"}
              onClick={() => setAction({ step })}>{rollbackSteps[step].label}</button>
          ))}
        </>}
      />
      {filtersOpen && (
        <div className="pat-filter-card legacy-rollback__filters">
          <label>De<input aria-invalid={invalidPeriod} type="date" value={starts} max={ends || undefined} onChange={(event) => setFilters({ de: event.target.value })} /></label>
          <label>Até<input aria-invalid={invalidPeriod} type="date" value={ends} min={starts || undefined} onChange={(event) => setFilters({ ate: event.target.value })} /></label>
          {(starts || ends) && <button type="button" className="pat-btn" onClick={() => setFilters({ de: "", ate: "" })}>Limpar período</button>}
          {invalidPeriod && <span role="alert">A data de início deve vir antes da data final.</span>}
        </div>
      )}
      {stale && <StaleDataBanner lastUpdatedAt={null} onRetry={onRetry} />}
      <div className="pat-kpi-row pat-kpi-row--4 legacy-rollback__kpis">
        {kpis.map((kpi) => (
          <KpiStatCard key={kpi.label} value={kpi.count} label={kpi.label} hint={kpi.hint}
            pressed={tab.key === kpi.tab && selectedStatus === kpi.status}
            onClick={() => selectKpi(kpi.tab, kpi.status)} />
        ))}
      </div>
      <section className="legacy-rollback__card legacy-rollback__chart" aria-labelledby="rollback-chart">
        <h2 id="rollback-chart">Destinos dos registros capturados</h2>
        {view.captured > 0 ? <ProportionBars items={destinations} ariaLabel="Destinos por situação"
          pressedKey={tab.key === "destinations" ? selectedStatus : null}
          onSelect={(key) => selectKpi("destinations", key)} /> : <p>Nenhum destino registrado na captura.</p>}
      </section>
      {view.pending && <p className="legacy-rollback__notice" role="status">{view.pending}</p>}
      {view.operationsUnavailableForOperator && !view.pending && (
        <p className="legacy-rollback__notice">As ações de volta ficam indisponíveis enquanto as fontes operacionais aguardam aprovação.</p>
      )}
      <section className="legacy-rollback__card" aria-labelledby="rollback-history">
        <div className="legacy-rollback__toolbar">
          <h2 id="rollback-history">Histórico da volta</h2>
          <div className="pat-os-tabs" role="group" aria-label="Etapas do histórico">
            {tabs.map(({ key, label }) => (
              <button key={key} type="button" className={tab.key === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} aria-pressed={tab.key === key}
                onClick={() => setFilters({ aba: key === "all" ? "" : key, situacao: "" })}>{label}</button>
            ))}
          </div>
          <label className="legacy-rollback__status-filter">Situação
            <select value={selectedStatus} onChange={(event) => setFilters({ situacao: event.target.value })}>
              <option value="">Todas</option>
              {Object.entries(statuses).map(([key, { label }]) => <option value={key} key={key}>{label}</option>)}
            </select>
          </label>
        </div>
        {(starts || ends) && <FilterChip label={[starts, ends].filter(Boolean).map(displayDay).join(" a ")}
          onClear={() => setFilters({ de: "", ate: "" })} />}
        {visible.length === 0 ? <StatePanel tone="empty" embedded title="Nenhum registro neste filtro"
          detail="Escolha outra etapa ou situação para consultar o histórico." /> : (
          <DenseTable columns={columns} rows={visible.slice(start, start + pageSize)}
            keyForRow={(row) => row.key} sort={null} onSort={() => undefined}
            cellTitle={(row, key) => key === "title" ? row.title : undefined}
            expandedKey={expanded} onRowClick={(row) => setExpanded(expanded === row.key ? null : row.key)}
            renderDetail={(row) => (
              <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                  <DetailProp label="Registro">{row.title}</DetailProp>
                  <DetailProp label="Data e hora">{formatWhen(row.date)}</DetailProp>
                  <DetailProp label="Etapa">{sectionLabel(row.category)}</DetailProp>
                  <DetailProp label="Situação">{statuses[row.status].label}</DetailProp>
                  {row.category === "destinations" && <DetailProp label="Destino">{row.detail}</DetailProp>}
                </div>
                {row.category !== "progress" && (
                  <div className="pat-ab-detail-actions">
                    {canConfirmDestination(view, row) && (
                      <button type="button" className="pat-btn pat-btn--primary" onClick={() => setAction({ step: "CONFIRM_DESTINATION", row })}>
                        {rollbackSteps.CONFIRM_DESTINATION.label}
                      </button>
                    )}
                    <button type="button" className="pat-btn" onClick={() => setWindowKind(row.category === "stamps" ? "stamps" : "reconciliation")}>
                      {row.category === "stamps" ? "Ver carimbos" : "Ver conciliação"}
                    </button>
                  </div>
                )}
              </div>
            )} />
        )}
        {visible.length > pageSize && <TablePager pageSize={pageSize} pageSizeOptions={[15, 30, 50]} onPageSize={(size) => { setPageSize(size); setPage(1); }} rangeLabel={String(start + 1) + "–" + Math.min(start + pageSize, visible.length) + " de " + visible.length} canPrev={effectivePage > 1} canNext={start + pageSize < visible.length} onPrev={() => setPage(effectivePage - 1)} onNext={() => setPage(effectivePage + 1)} />}
      </section>
      {windowKind && <RollbackWindow key={windowKind} kind={windowKind} view={view} stamps={stamps} onClose={() => setWindowKind(null)} />}
      {action && <RollbackActionWindow key={`${action.step}|${action.row?.key ?? ""}`} tenantId={tenantId} view={view} step={action.step} row={action.row}
        onClose={() => setAction(null)} onDone={() => { setAction(null); onRetry(); }} />}
    </div>
  );
}

function RollbackWindow({ kind, view, stamps, onClose }: {
  kind: WindowKind; view: RollbackView; stamps: RollbackRow[]; onClose: () => void;
}) {
  const reconciliation = [...view.rows].reverse().find(({ kind }) => kind === "RECONCILED");
  const title = kind === "stamps" ? "Carimbos da volta" : "Conciliação da volta";
  return (
    <RollbackDialog title={title} onClose={onClose}
      footer={<button type="button" className="pat-btn pat-btn--primary" data-foco-inicial onClick={onClose}>Fechar</button>}>
        <div className="legacy-rollback__dialog-grid">
          {kind === "stamps" ? [
            { label: "Plataforma", stampKind: "PLATFORM_APPROVED" },
            { label: "Grupo", stampKind: "GROUP_APPROVED" },
            { label: "Financeiro", stampKind: "FINANCE_APPROVED" },
          ].map(({ label, stampKind }) => {
            const stamp = [...stamps].reverse().find(({ kind: eventKind }) => eventKind === stampKind);
            return <div key={label}><h3>{label}</h3><p>{stamp ? formatWhen(stamp.date) : "Sem registro"}</p></div>;
          }) : <>
            <div><h3>Capturados</h3><p>{view.captured}</p></div>
            <div><h3>Destinos confirmados</h3><p>{view.confirmed}</p></div>
            <div><h3>Conciliação</h3><p>{reconciliation ? formatWhen(reconciliation.date) : "Aguardando registro"}</p></div>
          </>}
        </div>
        <p className="legacy-rollback__help">
          {view.pending ?? (kind === "stamps" ? "Os horários mostram o último carimbo registrado em cada etapa." : "A conciliação é registrada depois da confirmação de todos os destinos.")}
        </p>
    </RollbackDialog>
  );
}
