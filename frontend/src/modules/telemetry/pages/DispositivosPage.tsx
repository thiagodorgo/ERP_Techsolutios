import { Download, Smartphone, SmartphoneNfc, TabletSmartphone } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { downloadCsv } from "../../../lib/csv";
import { useTenantContext } from "../../../providers/TenantProvider";
import { TELEMETRY_PERIOD_NOTE, TelemetryPeriodFilter } from "../components/TelemetryPeriodFilter";
import { formatLastSeen } from "../telemetry.adapter";
import { DEFAULT_TELEMETRY_PERIOD } from "../telemetry.types";
import type { TelemetryDeviceView, TelemetryPeriod } from "../telemetry.types";
import { useTelemetryDevices } from "../useTelemetryDevices";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const noteStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginTop: "var(--space-6)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

type DeviceRow = TelemetryDeviceView & { readonly key: string };
type Loaded = { readonly items: readonly TelemetryDeviceView[]; readonly forbidden: boolean };

const NOTHING_LOADED: Loaded = { items: [], forbidden: false };
const VERSION_PREFIX = "versao:";
const NO_VERSION = "sem-versao";
const WITH_VERSION = "com-versao";

// Barra "Sem versão" e cartão "Sem versão informada" são o mesmo filtro.
const versionFilter = (row: TelemetryDeviceView) => (row.appVersion ? `${VERSION_PREFIX}${row.appVersion}` : NO_VERSION);

function matchesFilter(row: DeviceRow, filter: string | null): boolean {
  if (filter === null) return true;
  if (filter === WITH_VERSION) return row.appVersion !== null;
  return filter === versionFilter(row);
}

// Dois aparelhos podem ter o mesmo rótulo para o mesmo nome: a repetição entra na chave.
function toRows(items: readonly TelemetryDeviceView[]): DeviceRow[] {
  const repeated = new Map<string, number>();
  return items.map((item) => {
    const base = `${item.professionalLabel}·${item.deviceLabel}`;
    const occurrence = (repeated.get(base) ?? 0) + 1;
    repeated.set(base, occurrence);
    return { ...item, key: `${base}·${occurrence}` };
  });
}

// Exporta SÓ os dispositivos reais carregados (D-007). §2.8: rótulo grosseiro — nunca sdk_int cru/IP/coordenada.
function exportDevicesCsv(rows: readonly TelemetryDeviceView[]): void {
  const header = ["Profissional", "Dispositivo", "Versão do app", "Último acesso"];
  const body = rows.map((row) => [row.professionalLabel, row.deviceLabel, row.appVersion ?? "—", formatLastSeen(row.lastSeenAt)]);
  downloadCsv("dispositivos.csv", header, body);
}

// Ω4C PR-14 — Dispositivos (Telemetria): aparelho por profissional (rótulo GROSSEIRO, anti-fingerprint) +
// versão do app + último acesso. SEM seletor de profissional (lista do tenant inteiro). §2.8: nunca sdk_int
// cru/IP — o DTO já não os traz.
export function DispositivosPage() {
  const { activeContext } = useTenantContext();
  const [period, setPeriod] = useState(DEFAULT_TELEMETRY_PERIOD);
  const [loaded, setLoaded] = useState<Loaded>(NOTHING_LOADED);
  const canExport = loaded.items.length > 0;
  // Cada consulta tem o seu resultado: ao trocar, a resposta anterior (mesmo atrasada) não aparece sob o filtro novo.
  const queryKey = [activeContext?.tenantId, activeContext?.branchId, period.from, period.to].join("|");

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Controle · Telemetria"
        title="Dispositivos"
        subtitle="Aparelhos usados pelos profissionais no aplicativo de campo, com a versão do app e o último acesso."
        actions={
          loaded.forbidden ? undefined : (
            <button
              type="button"
              className="pat-btn"
              disabled={!canExport}
              title={canExport ? "Exportar os dispositivos carregados" : "Nenhum dispositivo carregado para exportar."}
              onClick={() => exportDevicesCsv(loaded.items)}
            >
              <Download size={15} aria-hidden /> Exportar CSV
            </button>
          )
        }
      />

      {loaded.forbidden ? null : (
        <Card title="Filtros">
          <div style={filterRowStyle}>
            <TelemetryPeriodFilter period={period} onChange={setPeriod} />
          </div>
          <p style={noteStyle}>{TELEMETRY_PERIOD_NOTE}</p>
        </Card>
      )}

      <DeviceResult key={queryKey} period={period} onLoaded={setLoaded} />
    </section>
  );
}

function DeviceResult({ period, onLoaded }: { readonly period: TelemetryPeriod; readonly onLoaded: (loaded: Loaded) => void }) {
  const { data, loading, isRefreshing, refresh } = useTelemetryDevices(period);
  const { source } = data;
  const [listFilter, setListFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // A falha devolve lista vazia: a tela mantém a última resposta boa desta mesma consulta e avisa.
  const failed = source === "fallback";
  const forbidden = source === "forbidden";
  const lastGood = useRef<{ items: readonly TelemetryDeviceView[]; at: string } | null>(null);
  if (source === "api" && data.items.length > 0 && lastGood.current?.items !== data.items) {
    lastGood.current = { items: data.items, at: new Date().toISOString() };
  } else if (forbidden || (source === "api" && !loading && data.items.length === 0)) {
    lastGood.current = null;
  }
  const kept = failed ? lastGood.current : null;
  const items = kept ? kept.items : data.items;

  useEffect(() => {
    onLoaded({ items, forbidden });
  }, [items, forbidden, onLoaded]);

  const rows = useMemo(() => toRows(items), [items]);
  const filteredRows = useMemo(() => rows.filter((row) => matchesFilter(row, listFilter)), [rows, listFilter]);

  const columns: DenseColumn<DeviceRow>[] = [
    { key: "professional", header: "Profissional", sortable: true, sortValue: (item) => item.professionalLabel, render: (item) => <strong>{item.professionalLabel}</strong> },
    { key: "device", header: "Dispositivo", sortable: true, sortValue: (item) => item.deviceLabel, render: (item) => item.deviceLabel },
    { key: "appVersion", header: "Versão do app", sortable: true, width: 140, sortValue: (item) => item.appVersion ?? "", render: (item) => item.appVersion ?? "—" },
    { key: "lastSeen", header: "Último acesso", align: "right", tabular: true, sortable: true, width: 150, sortValue: (item) => item.lastSeenAt, render: (item) => formatLastSeen(item.lastSeenAt) },
  ];

  const denseFilter = useCallback((list: readonly DeviceRow[], base: { search: string }) => {
    const search = base.search.trim().toLowerCase();
    if (!search) return [...list];
    return list.filter((item) => item.professionalLabel.toLowerCase().includes(search) || item.deviceLabel.toLowerCase().includes(search));
  }, []);

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<DeviceRow>({ items: filteredRows, columns, filter: denseFilter, defaultSort: { key: "lastSeen", dir: "desc" } });

  if (forbidden) {
    return (
      <StatePanel
        tone="forbidden"
        title="Acesso não permitido"
        detail="Seu perfil não tem permissão para consultar a telemetria desta organização. Fale com um administrador se precisar deste acesso."
      />
    );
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
  const versionCounts = new Map<string, { label: string; count: number }>();
  for (const row of rows) {
    const key = versionFilter(row);
    versionCounts.set(key, { label: row.appVersion ?? "Sem versão", count: (versionCounts.get(key)?.count ?? 0) + 1 });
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
    listFilter === null ? null : listFilter === NO_VERSION ? "Sem versão informada" : listFilter === WITH_VERSION ? "Com versão informada" : `Versão ${listFilter.slice(VERSION_PREFIX.length)}`;

  return (
    <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={loading || undefined}>
        <KpiStatCard icon={TabletSmartphone} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(rows.length)} label="Dispositivos" hint={hint("mostra todos os aparelhos")} pressed={listFilter === null} onClick={() => applyFilter(null)} />
        <KpiStatCard icon={SmartphoneNfc} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown(rows.filter((row) => row.appVersion !== null).length)} label="Com versão informada" hint={hint("versão do app conhecida")} {...marked(WITH_VERSION)} onClick={() => toggleFilter(WITH_VERSION)} />
        <KpiStatCard icon={Smartphone} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(rows.filter((row) => row.appVersion === null).length)} label="Sem versão informada" hint={hint("o app não disse a versão")} {...marked(NO_VERSION)} onClick={() => toggleFilter(NO_VERSION)} />
      </div>

      {rows.length > 0 ? (
        <Card title="Dispositivos por versão do app">
          <ProportionBars
            ariaLabel="Dispositivos por versão do app"
            pressedKey={listFilter}
            onSelect={toggleFilter}
            items={[...versionCounts]
              .sort((a, b) => b[1].count - a[1].count)
              .map(([key, { label, count }]) => ({ key, label, value: count, displayValue: String(count), color: key === NO_VERSION ? "var(--ps-aviso)" : "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />

      <Card
        title="Dispositivos"
        action={
          noData ? null : (
            <span style={countStyle}>
              {dense.total} dispositivo(s){isRefreshing ? " · atualizando…" : ""}
            </span>
          )
        }
      >
        {loading && rows.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && failed && rows.length === 0 ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os dispositivos"
            detail="Houve uma falha ao buscar os dispositivos. A tela volta a tentar automaticamente em alguns instantes."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!noData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={rows.length > 0 ? "Nenhum dispositivo neste filtro" : "Sem dispositivos no período"}
            detail={rows.length > 0 ? "Tire o filtro para ver os outros dispositivos do período." : "Nenhum profissional acessou o aplicativo de campo no período."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.key}
              columns={tight ? columns.filter((column) => column.key !== "appVersion") : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpandedKey((current) => (current === item.key ? null : item.key))}
              expandedKey={expandedKey}
              cellTitle={(item, column) => (column === "professional" ? item.professionalLabel : column === "device" ? item.deviceLabel : undefined)}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Profissional"><strong>{item.professionalLabel}</strong></DetailProp>
                      <DetailProp label="Dispositivo">{item.deviceLabel}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Versão do app">{item.appVersion ?? "—"}</DetailProp>
                      <DetailProp label="Último acesso">{formatLastSeen(item.lastSeenAt)}</DetailProp>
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

export default DispositivosPage;
