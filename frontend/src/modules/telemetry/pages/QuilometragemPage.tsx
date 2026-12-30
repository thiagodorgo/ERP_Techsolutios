import { Download, SlidersHorizontal, Gauge, PauseCircle, Route } from "lucide-react";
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
import { formatKm, formatPoints, formatTelemetryDay } from "../telemetry.adapter";
import { DEFAULT_TELEMETRY_PERIOD } from "../telemetry.types";
import type { TelemetryKmView, TelemetryPeriod } from "../telemetry.types";
import { useTelemetryKm } from "../useTelemetryKm";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const fieldStyle: CSSProperties = { minWidth: 220 };
const noteStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginTop: "var(--space-6)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

type Loaded = { readonly items: readonly TelemetryKmView[]; readonly forbidden: boolean };

const NOTHING_LOADED: Loaded = { items: [], forbidden: false };
const DAY_PREFIX = "dia:";
const MOVED = "com-deslocamento";
const STILL = "sem-deslocamento";

function matchesFilter(row: TelemetryKmView, filter: string | null): boolean {
  if (filter === null) return true;
  if (filter === MOVED) return row.kmTotal > 0;
  if (filter === STILL) return row.kmTotal === 0;
  return filter === `${DAY_PREFIX}${row.day}`;
}

const sumKm = (rows: readonly TelemetryKmView[]) => Math.round(rows.reduce((sum, row) => sum + row.kmTotal, 0) * 10) / 10;

// Exporta SÓ a quilometragem real carregada (nunca dado fabricado — D-007). §2.8: sem coordenada crua.
function exportKmCsv(rows: readonly TelemetryKmView[]): void {
  const header = ["Profissional", "Dia", "Quilometragem", "Pontos usados"];
  const body = rows.map((row) => [row.professionalLabel, formatTelemetryDay(row.day), formatKm(row.kmTotal), formatPoints(row.pointsUsed)]);
  downloadCsv("quilometragem.csv", header, body);
}

// Ω4C PR-14 — Quilometragem (Telemetria): km por profissional/dia + totalizadores. §2.8: NENHUMA coordenada
// crua (o mapa/Rastreamento é o PR-15) — a tela só mostra dia, km e pontos usados. km 0 é honesto (sem trajeto).
export function QuilometragemPage() {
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
        title="Quilometragem"
        subtitle="Distância percorrida por profissional e por dia, somada a partir das leituras de localização consentidas."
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
                title={canExport ? "Exportar a quilometragem carregada" : "Nenhuma quilometragem carregada para exportar."}
                onClick={() => exportKmCsv(loaded.items)}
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

      <KmResult key={queryKey} professionalId={professionalId} period={period} onLoaded={setLoaded} />
    </section>
  );
}

function KmResult({
  professionalId,
  period,
  onLoaded,
}: {
  readonly professionalId: string;
  readonly period: TelemetryPeriod;
  readonly onLoaded: (loaded: Loaded) => void;
}) {
  const { data, loading, isRefreshing, refresh } = useTelemetryKm(professionalId, period);
  const { source } = data;
  const [listFilter, setListFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // A falha devolve lista vazia: a tela mantém a última resposta boa desta mesma consulta e avisa.
  const failed = source === "fallback";
  const forbidden = source === "forbidden";
  const lastGood = useRef<{ items: readonly TelemetryKmView[]; at: string } | null>(null);
  if (source === "api" && data.items.length > 0 && lastGood.current?.items !== data.items) {
    lastGood.current = { items: data.items, at: new Date().toISOString() };
  } else if (forbidden || (source === "api" && !loading && data.items.length === 0)) {
    lastGood.current = null;
  }
  const kept = failed ? lastGood.current : null;
  const rows = kept ? kept.items : data.items;

  useEffect(() => {
    onLoaded({ items: rows, forbidden });
  }, [rows, forbidden, onLoaded]);

  const filteredRows = useMemo(() => rows.filter((row) => matchesFilter(row, listFilter)), [rows, listFilter]);
  const rowKey = (row: TelemetryKmView) => `${row.day}·${row.professionalLabel}`;

  const columns: DenseColumn<TelemetryKmView>[] = [
    { key: "day", header: "Dia", sortable: true, tabular: true, width: 130, sortValue: (item) => item.day, render: (item) => formatTelemetryDay(item.day) },
    { key: "professional", header: "Profissional", sortable: true, sortValue: (item) => item.professionalLabel, render: (item) => <strong>{item.professionalLabel}</strong> },
    { key: "km", header: "Quilometragem", align: "right", tabular: true, sortable: true, width: 150, sortValue: (item) => item.kmTotal, render: (item) => formatKm(item.kmTotal) },
    { key: "points", header: "Pontos usados", align: "right", tabular: true, sortable: true, width: 150, sortValue: (item) => item.pointsUsed, render: (item) => formatPoints(item.pointsUsed) },
  ];

  const denseFilter = useCallback((list: readonly TelemetryKmView[], base: { search: string }) => {
    const search = base.search.trim().toLowerCase();
    if (!search) return [...list];
    return list.filter((item) => item.professionalLabel.toLowerCase().includes(search) || item.day.includes(search));
  }, []);

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<TelemetryKmView>({ items: filteredRows, columns, filter: denseFilter, defaultSort: { key: "day", dir: "desc" } });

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
    return <StatePanel tone="empty" title="Selecione um profissional" detail="Use Filtrar para escolher um profissional para consultar a quilometragem do período." />;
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
  const dayTotals = new Map<string, number>();
  for (const row of rows) dayTotals.set(row.day, Math.round(((dayTotals.get(row.day) ?? 0) + row.kmTotal) * 10) / 10);

  function applyFilter(next: string | null) {
    setListFilter(next);
    setExpandedKey(null);
    dense.setPage(1);
  }

  const toggleFilter = (next: string) => applyFilter(listFilter === next ? null : next);
  const shown = (value: number | string) => (noData ? "—" : value);
  const hint = (text: string) => (noData ? "sem dado agora" : text);
  const marked = (value: string) => (listFilter === value ? { pressed: true, border: PRESSED_BORDER, tag: PRESSED_TAG } : { pressed: false });
  const points = rows.reduce((sum, row) => sum + row.pointsUsed, 0);

  const filterLabel =
    listFilter === null ? null : listFilter === MOVED ? "Dias com deslocamento" : listFilter === STILL ? "Dias sem deslocamento" : `Dia ${formatTelemetryDay(listFilter.slice(DAY_PREFIX.length))}`;

  return (
    <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={loading || undefined}>
        <KpiStatCard icon={Gauge} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(formatKm(sumKm(rows)))} label="Quilometragem no período" hint={hint(`${formatPoints(points)} ponto(s) usado(s)`)} pressed={listFilter === null} onClick={() => applyFilter(null)} />
        <KpiStatCard icon={Route} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown(rows.filter((row) => row.kmTotal > 0).length)} label="Dias com deslocamento" hint={hint("com quilometragem registrada")} {...marked(MOVED)} onClick={() => toggleFilter(MOVED)} />
        <KpiStatCard icon={PauseCircle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(rows.filter((row) => row.kmTotal === 0).length)} label="Dias sem deslocamento" hint={hint("quilometragem zero")} {...marked(STILL)} onClick={() => toggleFilter(STILL)} />
      </div>

      {rows.length > 0 ? (
        <Card title="Quilometragem por dia">
          <ProportionBars
            ariaLabel="Quilometragem por dia"
            pressedKey={listFilter}
            onSelect={toggleFilter}
            items={[...dayTotals].map(([day, km]) => ({ key: `${DAY_PREFIX}${day}`, label: formatTelemetryDay(day), value: km, displayValue: formatKm(km), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />

      <Card
        title="Quilometragem"
        action={
          noData ? null : (
            <span style={countStyle}>
              {dense.total} dia(s){isRefreshing ? " · atualizando…" : ""}
            </span>
          )
        }
      >
        {loading && rows.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && failed && rows.length === 0 ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar a quilometragem"
            detail="Houve uma falha ao buscar a quilometragem. A tela volta a tentar automaticamente em alguns instantes."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!noData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={rows.length > 0 ? "Nenhum dia neste filtro" : "Sem quilometragem no período"}
            detail={rows.length > 0 ? "Tire o filtro para ver os outros dias do período." : "Não há trajeto registrado para este profissional no período. Sem leituras de localização consentidas, a quilometragem é zero."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={rowKey}
              columns={tight ? columns.filter((column) => column.key !== "points") : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpandedKey((current) => (current === rowKey(item) ? null : rowKey(item)))}
              expandedKey={expandedKey}
              cellTitle={(item, column) => (column === "professional" ? item.professionalLabel : undefined)}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Profissional"><strong>{item.professionalLabel}</strong></DetailProp>
                      <DetailProp label="Dia">{formatTelemetryDay(item.day)}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Quilometragem">{formatKm(item.kmTotal)}</DetailProp>
                      <DetailProp label="Pontos usados">{formatPoints(item.pointsUsed)}</DetailProp>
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

export default QuilometragemPage;
