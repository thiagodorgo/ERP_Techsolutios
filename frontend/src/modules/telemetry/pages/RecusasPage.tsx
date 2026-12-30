import { Ban, ClipboardList, Download, SlidersHorizontal, MessageCircleQuestion } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { downloadCsv } from "../../../lib/csv";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ProfessionalPicker } from "../components/ProfessionalPicker";
import { TELEMETRY_PERIOD_NOTE, TelemetryPeriodFilter } from "../components/TelemetryPeriodFilter";
import { DEFAULT_TELEMETRY_PERIOD } from "../telemetry.types";
import type { TelemetryRefusalView, TelemetryPeriod } from "../telemetry.types";
import { useTelemetryRefusals } from "../useTelemetryRefusals";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const fieldStyle: CSSProperties = { minWidth: 220 };
const noteStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginTop: "var(--space-6)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

// `order` é a posição na resposta do servidor (0 = mais recente).
type RefusalRow = TelemetryRefusalView & { readonly order: number };
type Loaded = { readonly items: readonly TelemetryRefusalView[]; readonly forbidden: boolean };

const NOTHING_LOADED: Loaded = { items: [], forbidden: false };
const REASON_PREFIX = "motivo:";
const NO_REASON = "sem-motivo";
const WITH_ORDER = "com-os";

// Barra "Sem motivo" e cartão "Sem motivo informado" são o mesmo filtro.
const reasonFilter = (row: TelemetryRefusalView) => (row.reason ? `${REASON_PREFIX}${row.reason}` : NO_REASON);

function matchesFilter(row: RefusalRow, filter: string | null): boolean {
  if (filter === null) return true;
  if (filter === WITH_ORDER) return row.workOrderRef !== null;
  return filter === reasonFilter(row);
}

// Exporta SÓ as recusas reais carregadas (D-007). §2.8: só profissional/quando/motivo/OS — nunca IP/coordenada.
function exportRefusalsCsv(rows: readonly TelemetryRefusalView[]): void {
  const header = ["Profissional", "Quando", "Motivo", "Ordem de Serviço"];
  const body = rows.map((row) => [row.professionalLabel, row.when, row.reason ?? "—", row.workOrderRef ?? "—"]);
  downloadCsv("recusas.csv", header, body);
}

// Ω4C PR-14 — Recusas (Telemetria): SERVICE_REFUSAL por profissional, com motivo e a referência de OS quando houver.
// §2.8: sem coordenada/IP. `null` → "—" (honesto, nunca inventa).
export function RecusasPage() {
  const { activeContext } = useTenantContext();
  const [professionalId, setProfessionalId] = useState("");
  const [period, setPeriod] = useState(DEFAULT_TELEMETRY_PERIOD);
  const [loaded, setLoaded] = useState<Loaded>(NOTHING_LOADED);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const canExport = loaded.items.length > 0;
  // Cada consulta tem o seu resultado: ao trocar, a resposta anterior (mesmo atrasada) não aparece sob o filtro novo.
  const queryKey = [activeContext?.tenantId, activeContext?.branchId, professionalId, period.from, period.to].join("|");

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Controle · Telemetria"
        title="Recusas"
        subtitle="Serviços recusados em campo por profissional, com o motivo informado e a ordem de serviço relacionada."
        actions={
          loaded.forbidden ? undefined : (
            <>
              <button
                type="button"
                className="pat-btn"
                aria-expanded={filtersOpen}
                aria-controls={filtersOpen ? "telemetria-filtros" : undefined}
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <SlidersHorizontal size={15} aria-hidden /> Filtrar
              </button>
              <button
                type="button"
                className="pat-btn"
                disabled={!canExport}
                title={canExport ? "Exportar as recusas carregadas" : "Nenhuma recusa carregada para exportar."}
                onClick={() => exportRefusalsCsv(loaded.items)}
              >
                <Download size={15} aria-hidden /> Exportar CSV
              </button>
            </>
          )
        }
      />

      {!loaded.forbidden && filtersOpen ? (
        <div id="telemetria-filtros">
          <Card title="Filtros">
            <div style={filterRowStyle}>
              <div style={fieldStyle}>
                <ProfessionalPicker value={professionalId} onChange={setProfessionalId} />
              </div>
              <TelemetryPeriodFilter period={period} onChange={setPeriod} />
            </div>
            <p style={noteStyle}>{TELEMETRY_PERIOD_NOTE}</p>
          </Card>
        </div>
      ) : null}

      <RefusalResult key={queryKey} professionalId={professionalId} period={period} onLoaded={setLoaded} />
    </section>
  );
}

function RefusalResult({
  professionalId,
  period,
  onLoaded,
}: {
  readonly professionalId: string;
  readonly period: TelemetryPeriod;
  readonly onLoaded: (loaded: Loaded) => void;
}) {
  const { data, loading, isRefreshing, refresh } = useTelemetryRefusals(professionalId, period);
  const { source } = data;
  const [listFilter, setListFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // A falha devolve lista vazia: a tela mantém a última resposta boa desta mesma consulta e avisa.
  const failed = source === "fallback";
  const lastGood = useRef<{ items: readonly TelemetryRefusalView[]; at: string } | null>(null);
  if (source === "api" && data.items.length > 0 && lastGood.current?.items !== data.items) {
    lastGood.current = { items: data.items, at: new Date().toISOString() };
  } else if (source === "api" && !loading && data.items.length === 0) {
    lastGood.current = null;
  }
  const kept = failed ? lastGood.current : null;
  const items = kept ? kept.items : data.items;
  const forbidden = source === "forbidden";

  useEffect(() => {
    onLoaded({ items, forbidden });
  }, [items, forbidden, onLoaded]);

  const rows = useMemo<RefusalRow[]>(() => items.map((item, order) => ({ ...item, order })), [items]);
  const filteredRows = useMemo(() => rows.filter((row) => matchesFilter(row, listFilter)), [rows, listFilter]);

  const columns: DenseColumn<RefusalRow>[] = [
    { key: "professional", header: "Profissional", sortable: true, sortValue: (item) => item.professionalLabel, render: (item) => <strong>{item.professionalLabel}</strong> },
    // O texto é dia/mês e hora: ordenar por ele erraria na virada do mês. Vale a ordem do servidor.
    { key: "when", header: "Quando", tabular: true, sortable: true, width: 110, sortValue: (item) => -item.order, render: (item) => item.when },
    { key: "reason", header: "Motivo", sortable: true, sortValue: (item) => item.reason ?? "", render: (item) => item.reason ?? "—" },
    { key: "workOrder", header: "Ordem de Serviço", align: "right", sortable: true, width: 170, sortValue: (item) => item.workOrderRef ?? "", render: (item) => item.workOrderRef ?? "—" },
  ];

  const denseFilter = useCallback((list: readonly RefusalRow[], base: { search: string }) => {
    const search = base.search.trim().toLowerCase();
    if (!search) return [...list];
    return list.filter(
      (item) =>
        item.professionalLabel.toLowerCase().includes(search) ||
        (item.reason ?? "").toLowerCase().includes(search) ||
        (item.workOrderRef ?? "").toLowerCase().includes(search),
    );
  }, []);

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<RefusalRow>({ items: filteredRows, columns, filter: denseFilter, defaultSort: { key: "when", dir: "desc" } });

  if (forbidden) {
    return (
      <StatePanel
        tone="forbidden"
        title="Acesso não permitido"
        detail="Seu perfil não tem permissão para consultar a telemetria desta organização. Fale com um administrador se precisar deste acesso."
      />
    );
  }

  if (source === "needs_professional") {
    return <StatePanel tone="empty" title="Selecione um profissional" detail="Use Filtrar para escolher um profissional para consultar as recusas do período." />;
  }

  if (source === "invalid_window") {
    return (
      <StatePanel
        tone="error"
        title="Período muito longo"
        detail="O intervalo selecionado é maior do que o permitido para esta consulta. Reduza o período de De/Até e tente novamente."
      />
    );
  }

  const noData = rows.length === 0 && (loading || failed);
  const reasonCounts = new Map<string, { label: string; count: number }>();
  for (const row of rows) {
    const key = reasonFilter(row);
    reasonCounts.set(key, { label: row.reason ?? "Sem motivo", count: (reasonCounts.get(key)?.count ?? 0) + 1 });
  }

  function applyFilter(next: string | null) {
    setListFilter(next);
    setExpandedKey(null);
    dense.setPage(1);
  }

  const toggleFilter = (next: string) => applyFilter(listFilter === next ? null : next);
  const shown = (value: number) => (noData ? "—" : value);
  const hint = (text: string) => (noData ? "sem dado agora" : text);
  const marked = (value: string) => (listFilter === value ? { pressed: true, border: PRESSED_BORDER, tag: PRESSED_TAG } : { pressed: false });

  const filterLabel =
    listFilter === null ? null : listFilter === NO_REASON ? "Sem motivo informado" : listFilter === WITH_ORDER ? "Com ordem de serviço" : listFilter.slice(REASON_PREFIX.length);

  return (
    <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={loading || undefined}>
        <KpiStatCard icon={Ban} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(rows.length)} label="Recusas" hint={hint("mostra todas as recusas")} pressed={listFilter === null} onClick={() => applyFilter(null)} />
        <KpiStatCard icon={MessageCircleQuestion} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(rows.filter((row) => !row.reason).length)} label="Sem motivo informado" hint={hint("o profissional não disse por quê")} {...marked(NO_REASON)} onClick={() => toggleFilter(NO_REASON)} />
        <KpiStatCard icon={ClipboardList} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown(rows.filter((row) => row.workOrderRef).length)} label="Com ordem de serviço" hint={hint("ligadas a uma ordem")} {...marked(WITH_ORDER)} onClick={() => toggleFilter(WITH_ORDER)} />
      </div>

      {rows.length > 0 ? (
        <Card title="Recusas por motivo">
          <ProportionBars
            ariaLabel="Recusas por motivo"
            pressedKey={listFilter}
            onSelect={toggleFilter}
            items={[...reasonCounts]
              .sort((a, b) => b[1].count - a[1].count)
              .map(([key, { label, count }]) => ({ key, label, value: count, displayValue: String(count), color: key === NO_REASON ? "var(--ps-aviso)" : "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />

      <Card
        title="Recusas de serviço"
        action={
          noData ? null : (
            <span style={countStyle}>
              {dense.total} recusa(s){isRefreshing ? " · atualizando…" : ""}
            </span>
          )
        }
      >
        {loading && rows.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && failed && rows.length === 0 ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as recusas"
            detail="Houve uma falha ao buscar as recusas. A tela volta a tentar automaticamente em alguns instantes."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!noData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={rows.length > 0 ? "Nenhuma recusa neste filtro" : "Sem recusas no período"}
            detail={rows.length > 0 ? "Tire o filtro para ver as outras recusas do período." : "Este profissional não registrou recusas de serviço no período."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.id}
              columns={tight ? columns.filter((column) => column.key !== "workOrder") : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpandedKey((current) => (current === item.id ? null : item.id))}
              expandedKey={expandedKey}
              cellTitle={(item, column) => (column === "reason" ? (item.reason ?? undefined) : column === "workOrder" ? (item.workOrderRef ?? undefined) : column === "professional" ? item.professionalLabel : undefined)}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Profissional"><strong>{item.professionalLabel}</strong></DetailProp>
                      <DetailProp label="Quando">{item.when}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Motivo">{item.reason ?? "—"}</DetailProp>
                      <DetailProp label="Ordem de serviço">{item.workOrderRef ?? "—"}</DetailProp>
                    </div>
                  </div>
                </div>
              )}
            />
            <DenseListPagination
              page={dense.page}
              pageSize={dense.pageSize}
              pageSizeOptions={dense.pageSizeOptions}
              total={dense.total}
              totalPages={dense.totalPages}
              pageStart={dense.pageStart}
              pageEnd={dense.pageEnd}
              onPageChange={dense.setPage}
              onPageSizeChange={dense.setPageSize}
            />
          </>
        ) : null}
      </Card>
    </>
  );
}

export default RecusasPage;
