import { Crosshair, HelpCircle, MapPin } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Card, Select, Skeleton } from "../../../components/ui";
import { useTenantContext } from "../../../providers/TenantProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ProfessionalPicker } from "../components/ProfessionalPicker";
import { VehiclePicker } from "../components/VehiclePicker";
import { TelemetryPeriodPanel, TelemetryPeriodToggle } from "../components/TelemetryPeriodFilter";
import { TrackMapCanvas } from "../components/TrackMapCanvas";
import { orderTrackPoints, summarizeTrack } from "../map/trackGeometry";
import { formatLastSeen } from "../telemetry.adapter";
import { DEFAULT_TELEMETRY_PERIOD } from "../telemetry.types";
import type { TelemetryPeriod, TelemetrySource, TrackView } from "../telemetry.types";
import { useTelemetryTrack } from "../useTelemetryTrack";

const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const captionStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginBottom: "var(--space-10)", fontWeight: 600 };
const mapWrapStyle: CSSProperties = { position: "relative" };
const emptyOverlayStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "var(--text-inverse)",
  fontSize: "var(--text-sm)",
  fontWeight: 600,
  background: "rgb(var(--surface-glass-navy-rgb) / 55%)",
  borderRadius: "var(--radius-md, 10px)",
  pointerEvents: "none",
};

// Texto honesto de mapa vazio (D-Ω4C-TELE-MAP-EMPTY): NÃO distingue "sem consentimento" de "sem movimento" —
// ambos caem aqui; nunca vaza status de consentimento; nunca desenha trajeto fabricado.
export const TRACK_EMPTY_MESSAGE = "Sem pontos de localização no período";

export type TrackDisplayKind =
  | "forbidden"
  | "needs_professional"
  | "invalid_window"
  | "fallback"
  | "loading"
  | "empty"
  | "track";

// Classificador PURO do estado §7 da tela — separa a decisão de render (testável sem WebGL). "empty" e "track"
// derivam do nº REAL de pontos: 0 → empty honesto; >0 → track. Nunca fabrica um "track" quando count===0.
export function classifyTrackDisplay(source: TelemetrySource, count: number, loading: boolean): TrackDisplayKind {
  if (source === "forbidden") return "forbidden";
  if (source === "needs_professional") return "needs_professional";
  if (source === "invalid_window") return "invalid_window";
  if (source === "fallback") return "fallback";
  if (loading && count === 0) return "loading";
  if (count === 0) return "empty";
  return "track";
}

function formatAccuracy(accuracyM: number | null): string {
  return accuracyM === null ? "—" : `${Math.round(accuracyM)} m`;
}

function describePeriod(period: TelemetryPeriod): string {
  const from = period.from.trim();
  const to = period.to.trim();
  if (from && to) return `${from} a ${to}`;
  if (from) return `desde ${from}`;
  if (to) return `até ${to}`;
  return "últimas 24 horas";
}

// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

type PointRow = TrackView & { readonly key: string; readonly day: string };

const DAY_PREFIX = "dia:";
const NO_ACCURACY = "sem-precisao";
const LESS_ACCURATE = "menos-precisos";

// A posição não vem para a linha (LGPD: coordenada só no mapa). Duas leituras no mesmo instante ganham chaves diferentes.
function toRows(points: readonly TrackView[]): PointRow[] {
  const repeated = new Map<string, number>();
  return orderTrackPoints(points).map((point) => {
    const occurrence = (repeated.get(point.capturedAt) ?? 0) + 1;
    repeated.set(point.capturedAt, occurrence);
    return { ...point, key: `${point.capturedAt}·${occurrence}`, day: formatLastSeen(point.capturedAt).split(" ")[0] };
  });
}

function matchesFilter(row: PointRow, filter: string | null, average: number | null): boolean {
  if (filter === null) return true;
  if (filter === NO_ACCURACY) return row.accuracyM === null;
  if (filter === LESS_ACCURATE) return row.accuracyM !== null && average !== null && row.accuracyM > average;
  return filter === `${DAY_PREFIX}${row.day}`;
}

// Ω4C PR-15 (Junta de Mapas J-MAPAS-9) — Rastreamento: trajeto (polyline) dos pontos brutos de um profissional
// no período, consumindo GET /telemetry/track (ÚNICO endpoint com coordenada crua, gated telemetry:read +
// consent na origem). §2.8/LGPD: a coordenada crua É exibida (é o propósito) SÓ na polyline/markers do mapa;
// a caption, a lista e o resto da tela NUNCA carregam lat/lng; sem CSV de coordenada; sem cor por velocidade (diferida).
export function RastreamentoPage() {
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const [professionalId, setProfessionalId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [trackKind, setTrackKind] = useState<"technician" | "vehicle">("technician");
  const [period, setPeriod] = useState(DEFAULT_TELEMETRY_PERIOD);
  const [periodOpen, setPeriodOpen] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  // Cada consulta tem o seu resultado: ao trocar, a resposta anterior (mesmo atrasada) não aparece sob o filtro novo.
  const queryKey = [activeContext?.tenantId, activeContext?.branchId, activeContext?.role, activeContext?.permissions?.join(","), trackKind, professionalId, vehicleId, period.from, period.to].join("|");

  if (!can("telemetry:read") || !can("screen:telemetry.rastreamento")) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não inclui Rastreamento." />;

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Controle · Telemetria"
        title="Rastreamento"
        subtitle="Trajeto do técnico pelo aplicativo ou do veículo durante chamados aceitos."
        actions={forbidden ? undefined : (
          <>
            <Select label="Rastrear" aria-label="Rastrear" value={trackKind} onChange={event => setTrackKind(event.target.value === "vehicle" ? "vehicle" : "technician")}><option value="technician">Técnico</option><option value="vehicle">Veículo</option></Select>
            {trackKind === "vehicle" ? <VehiclePicker value={vehicleId} onChange={setVehicleId} /> : <ProfessionalPicker value={professionalId} onChange={setProfessionalId} />}
            <TelemetryPeriodToggle open={periodOpen} onToggle={() => setPeriodOpen((open) => !open)} />
          </>
        )}
      />

      {!forbidden && periodOpen ? <TelemetryPeriodPanel period={period} onChange={setPeriod} /> : null}

      <TrackResult key={queryKey} professionalId={professionalId} vehicleId={vehicleId} kind={trackKind} period={period} onForbidden={setForbidden} />
    </section>
  );
}

function TrackResult({
  professionalId,
  vehicleId,
  kind,
  period,
  onForbidden,
}: {
  readonly professionalId: string;
  readonly vehicleId: string;
  readonly kind: "technician" | "vehicle";
  readonly period: TelemetryPeriod;
  readonly onForbidden: (forbidden: boolean) => void;
}) {
  const { data, loading, isRefreshing, refresh } = useTelemetryTrack(professionalId, period, vehicleId, kind);
  const { source } = data;
  const [listFilter, setListFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // A falha devolve lista vazia: a tela mantém a última resposta boa desta mesma consulta e avisa.
  const failed = source === "fallback";
  const forbidden = source === "forbidden";
  const lastGood = useRef<{ items: readonly TrackView[]; at: string } | null>(null);
  if (source === "api" && data.items.length > 0 && lastGood.current?.items !== data.items) {
    lastGood.current = { items: data.items, at: new Date().toISOString() };
  } else if (forbidden || (source === "api" && !loading && data.items.length === 0)) {
    lastGood.current = null;
  }
  const kept = failed ? lastGood.current : null;
  const items = kept ? kept.items : data.items;

  useEffect(() => {
    onForbidden(forbidden);
  }, [forbidden, onForbidden]);

  const summary = useMemo(() => summarizeTrack(items), [items]);
  const display = classifyTrackDisplay(kept ? "api" : source, summary.count, loading);
  const average = summary.averageAccuracyM;
  const rows = useMemo(() => toRows(items), [items]);
  const filteredRows = useMemo(() => rows.filter((row) => matchesFilter(row, listFilter, average)), [rows, listFilter, average]);

  const columns: DenseColumn<PointRow>[] = [
    { key: "when", header: "Quando", tabular: true, sortable: true, sortValue: (item) => Date.parse(item.capturedAt), render: (item) => <strong>{formatLastSeen(item.capturedAt)}</strong> },
    { key: "accuracy", header: "Precisão", align: "right", tabular: true, sortable: true, sortValue: (item) => item.accuracyM, render: (item) => formatAccuracy(item.accuracyM) },
  ];

  const denseFilter = useCallback((list: readonly PointRow[]) => [...list], []);

  const dense = useDenseList<PointRow>({ items: filteredRows, columns, filter: denseFilter, defaultSort: { key: "when", dir: "asc" } });

  if (display === "forbidden") {
    return (
      <StatePanel
        tone="forbidden"
        title="Acesso não permitido"
        detail="Seu perfil não tem permissão para consultar o rastreamento desta organização. Fale com um administrador se precisar deste acesso."
      />
    );
  }

  if (display === "needs_professional") {
    return <StatePanel tone="empty" title={kind === "vehicle" ? "Selecione um veículo" : "Selecione um profissional"} detail={kind === "vehicle" ? "Escolha um veículo no filtro acima para consultar o trajeto do período." : "Escolha um profissional no filtro acima para consultar o trajeto do período."} />;
  }

  if (display === "invalid_window") {
    return (
      <StatePanel
        tone="error"
        title="Período muito longo"
        detail="O intervalo selecionado é maior do que o permitido para esta consulta. Reduza o período de De/Até e tente novamente."
      />
    );
  }

  const noData = rows.length === 0 && (loading || failed);
  const dayCounts = new Map<string, number>();
  for (const row of rows) dayCounts.set(row.day, (dayCounts.get(row.day) ?? 0) + 1);

  function applyFilter(next: string | null) {
    setListFilter(next);
    setExpandedKey(null);
    dense.setPage(1);
  }

  const toggleFilter = (next: string) => applyFilter(listFilter === next ? null : next);
  const shown = (value: number) => (noData ? "—" : value);
  const hint = (text: string) => (noData ? "sem dado agora" : text);
  const marked = (value: string) => (listFilter === value ? { pressed: true, border: PRESSED_BORDER, tag: PRESSED_TAG } : { pressed: false });
  const lessAccurate = rows.filter((row) => matchesFilter(row, LESS_ACCURATE, average)).length;

  const filterLabel =
    listFilter === null ? null : listFilter === NO_ACCURACY ? "Sem precisão informada" : listFilter === LESS_ACCURATE ? "Menos precisos que a média" : `Dia ${listFilter.slice(DAY_PREFIX.length)}`;

  return (
    <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--3 telemetry-kpi-row" aria-busy={loading || undefined}>
        <KpiStatCard icon={MapPin} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(rows.length)} label="Pontos no período" hint={hint(`precisão média ${formatAccuracy(average)}`)} pressed={listFilter === null} onClick={() => applyFilter(null)} />
        <KpiStatCard icon={Crosshair} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(lessAccurate)} label="Menos precisos que a média" hint={hint("margem de erro acima da média")} {...marked(LESS_ACCURATE)} onClick={() => toggleFilter(LESS_ACCURATE)} />
        <KpiStatCard icon={HelpCircle} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={shown(rows.filter((row) => row.accuracyM === null).length)} label="Sem precisão informada" hint={hint("leitura sem margem de erro")} {...marked(NO_ACCURACY)} onClick={() => toggleFilter(NO_ACCURACY)} />
      </div>

      {rows.length > 0 ? (
        <Card title="Pontos por dia">
          <ProportionBars
            ariaLabel="Pontos por dia"
            pressedKey={listFilter}
            onSelect={toggleFilter}
            items={[...dayCounts].map(([day, count]) => ({ key: `${DAY_PREFIX}${day}`, label: day, value: count, displayValue: String(count), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      {display === "loading" ? (
        <Card title="Trajeto">
          <Skeleton lines={6} />
        </Card>
      ) : null}

      {display === "fallback" ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar o rastreamento"
          detail="Houve uma falha ao buscar o trajeto. A tela volta a tentar automaticamente em alguns instantes."
          actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
        />
      ) : null}

      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />

      <div className="telemetry-track-results">
        {rows.length > 0 ? (
          <Card title="Pontos do trajeto" action={<span style={countStyle}>{dense.total} ponto(s)</span>}>
            {dense.total === 0 ? (
              <StatePanel tone="empty" embedded title="Nenhum ponto neste filtro" detail="Tire o filtro para ver os outros pontos do período." />
            ) : (
              <>
                <DenseTable
                  rows={dense.visibleItems}
                  keyForRow={(item) => item.key}
                  columns={columns}
                  sort={dense.sort}
                  onSort={dense.toggleSort}
                  onRowClick={(item) => setExpandedKey((current) => (current === item.key ? null : item.key))}
                  expandedKey={expandedKey}
                  renderDetail={(item) => (
                    <div className="pat-ab-detail-content">
                      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                        <div className="pat-ab-detail-col">
                          <DetailProp label="Quando">{formatLastSeen(item.capturedAt)}</DetailProp>
                        </div>
                        <div className="pat-ab-detail-col">
                          <DetailProp label="Precisão">{formatAccuracy(item.accuracyM)}</DetailProp>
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
            )}
          </Card>
        ) : null}

        {display === "track" || display === "empty" ? (
          <Card
            title="Trajeto"
            action={
              <span style={countStyle}>
                {summary.count} ponto(s){isRefreshing ? " · atualizando…" : ""}
              </span>
            }
          >
            {display === "track" ? (
              <p style={captionStyle}>
                {summary.count} ponto(s) · {describePeriod(period)} · precisão média {formatAccuracy(average)}
              </p>
            ) : null}
            <div style={mapWrapStyle}>
              <TrackMapCanvas points={items} />
              {display === "empty" ? (
                <div style={emptyOverlayStyle} role="status">
                  {TRACK_EMPTY_MESSAGE}
                </div>
              ) : null}
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}

export default RastreamentoPage;
