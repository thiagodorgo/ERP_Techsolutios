import { CalendarDays, Download, SlidersHorizontal, LogIn, LogOut } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Card, Chip, Skeleton } from "../../../components/ui";
import { downloadCsv } from "../../../lib/csv";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ProfessionalPicker } from "../components/ProfessionalPicker";
import { TELEMETRY_PERIOD_NOTE, TelemetryPeriodFilter } from "../components/TelemetryPeriodFilter";
import { getAccessTone } from "../telemetry.adapter";
import { DEFAULT_TELEMETRY_PERIOD } from "../telemetry.types";
import type { TelemetryAccessView, TelemetryPeriod } from "../telemetry.types";
import { useTelemetryAccess } from "../useTelemetryAccess";

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const fieldStyle: CSSProperties = { minWidth: 220 };
const noteStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginTop: "var(--space-6)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

// `key` identifica a linha; `order` é a posição na resposta do servidor (0 = mais recente).
type AccessRow = TelemetryAccessView & { readonly key: string; readonly day: string; readonly order: number };
type Loaded = { readonly items: readonly TelemetryAccessView[]; readonly forbidden: boolean };

const NOTHING_LOADED: Loaded = { items: [], forbidden: false };
const DAY_PREFIX = "dia:";

// O acesso não tem número próprio e dois podem ser iguais no mesmo minuto: a repetição entra na chave. Conta do mais
// antigo para o mais novo, para um acesso recém-chegado não tomar a chave (e o detalhe aberto) de outro.
function toRows(items: readonly TelemetryAccessView[]): AccessRow[] {
  const repeated = new Map<string, number>();
  return items.reduceRight<AccessRow[]>((rows, item, order) => {
    const base = `${item.when}·${item.event}·${item.professionalLabel}`;
    const occurrence = (repeated.get(base) ?? 0) + 1;
    repeated.set(base, occurrence);
    rows.unshift({ ...item, key: `${base}·${occurrence}`, day: item.when.split(" ")[0], order });
    return rows;
  }, []);
}

const isEntry = (row: TelemetryAccessView) => row.event === "conectou";
const eventLabel = (row: TelemetryAccessView) => (isEntry(row) ? "Conectou" : "Desconectou");

function matchesFilter(row: AccessRow, filter: string | null): boolean {
  if (filter === null) return true;
  if (filter === "entradas") return isEntry(row);
  if (filter === "saidas") return !isEntry(row);
  return filter === `${DAY_PREFIX}${row.day}`;
}

// Exporta SÓ os acessos reais carregados (D-007). §2.8: só profissional/evento/quando — nunca IP/coordenada.
function exportAccessCsv(rows: readonly TelemetryAccessView[]): void {
  const header = ["Profissional", "Evento", "Quando"];
  const body = rows.map((row) => [row.professionalLabel, row.event, row.when]);
  downloadCsv("acessos-app.csv", header, body);
}

// Ω4C PR-14 — Acessos (Telemetria): conectou/desconectou do APP de campo por profissional/dispositivo.
// DISTINTO de Controle·Usuários·Acessos (login web, PR-11) — o texto acima do título "Controle · Telemetria" desambigua.
export function AcessosTelemetriaPage() {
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
        title="Acessos"
        subtitle="Entradas e saídas do aplicativo de campo por profissional, com o horário de cada conexão."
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
                title={canExport ? "Exportar os acessos carregados" : "Nenhum acesso carregado para exportar."}
                onClick={() => exportAccessCsv(loaded.items)}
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

      <AccessResult key={queryKey} professionalId={professionalId} period={period} onLoaded={setLoaded} />
    </section>
  );
}

function AccessResult({
  professionalId,
  period,
  onLoaded,
}: {
  readonly professionalId: string;
  readonly period: TelemetryPeriod;
  readonly onLoaded: (loaded: Loaded) => void;
}) {
  const { data, loading, isRefreshing, refresh } = useTelemetryAccess(professionalId, period);
  const { source } = data;
  const [listFilter, setListFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // A falha devolve lista vazia: a tela mantém a última resposta boa desta mesma consulta e avisa.
  const failed = source === "fallback";
  const lastGood = useRef<{ items: readonly TelemetryAccessView[]; at: string } | null>(null);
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

  const rows = useMemo(() => toRows(items), [items]);
  const filteredRows = useMemo(() => rows.filter((row) => matchesFilter(row, listFilter)), [rows, listFilter]);

  const columns: DenseColumn<AccessRow>[] = [
    { key: "professional", header: "Profissional", sortable: true, sortValue: (item) => item.professionalLabel, render: (item) => <strong>{item.professionalLabel}</strong> },
    {
      key: "event",
      header: "Evento",
      sortable: true,
      sortValue: (item) => item.event,
      render: (item) =>
        isEntry(item) ? (
          <StatusPill sm label={eventLabel(item)} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
        ) : (
          <StatusPill sm label={eventLabel(item)} bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
        ),
    },
    // O texto é dia/mês e hora: ordenar por ele erraria na virada do mês. Vale a ordem do servidor.
    { key: "when", header: "Quando", align: "right", tabular: true, sortable: true, sortValue: (item) => -item.order, render: (item) => item.when },
  ];

  const denseFilter = useCallback((list: readonly AccessRow[], base: { search: string }) => {
    const search = base.search.trim().toLowerCase();
    if (!search) return [...list];
    return list.filter((item) => item.professionalLabel.toLowerCase().includes(search));
  }, []);

  const dense = useDenseList<AccessRow>({ items: filteredRows, columns, filter: denseFilter, defaultSort: { key: "when", dir: "desc" } });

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
    return <StatePanel tone="empty" title="Selecione um profissional" detail="Use Filtrar para escolher um profissional para consultar os acessos do período." />;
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

  const filterLabel =
    listFilter === null ? null : listFilter === "entradas" ? "Entradas" : listFilter === "saidas" ? "Saídas" : `Dia ${listFilter.slice(DAY_PREFIX.length)}`;

  return (
    <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={loading || undefined}>
        <KpiStatCard icon={LogIn} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown(rows.filter(isEntry).length)} label="Entradas" hint={hint("conectou ao aplicativo")} {...marked("entradas")} onClick={() => toggleFilter("entradas")} />
        <KpiStatCard icon={LogOut} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={shown(rows.filter((row) => !isEntry(row)).length)} label="Saídas" hint={hint("desconectou do aplicativo")} {...marked("saidas")} onClick={() => toggleFilter("saidas")} />
        <KpiStatCard icon={CalendarDays} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(dayCounts.size)} label="Dias com acesso" hint={hint("mostra todos os acessos")} pressed={listFilter === null} onClick={() => applyFilter(null)} />
      </div>

      {rows.length > 0 ? (
        <Card title="Acessos por dia">
          <ProportionBars
            ariaLabel="Acessos por dia"
            pressedKey={listFilter}
            onSelect={toggleFilter}
            items={[...dayCounts].map(([day, count]) => ({ key: `${DAY_PREFIX}${day}`, label: day, value: count, displayValue: String(count), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />

      <Card
        title="Acessos do aplicativo"
        action={
          noData ? null : (
            <span style={countStyle}>
              {dense.total} evento(s){isRefreshing ? " · atualizando…" : ""}
            </span>
          )
        }
      >
        {loading && rows.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && failed && rows.length === 0 ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os acessos"
            detail="Houve uma falha ao buscar os acessos do aplicativo. A tela volta a tentar automaticamente em alguns instantes."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!noData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={rows.length > 0 ? "Nenhum acesso neste filtro" : "Sem acessos no período"}
            detail={rows.length > 0 ? "Tire o filtro para ver os outros acessos do período." : "Não há registros de entrada ou saída do aplicativo para este profissional no período."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.key}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpandedKey((current) => (current === item.key ? null : item.key))}
              expandedKey={expandedKey}
              cellTitle={(item, column) => (column === "professional" ? item.professionalLabel : undefined)}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Profissional"><strong>{item.professionalLabel}</strong></DetailProp>
                      <DetailProp label="Quando">{item.when}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Evento"><Chip tone={getAccessTone(item.event)}>{eventLabel(item)}</Chip></DetailProp>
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

export default AcessosTelemetriaPage;
