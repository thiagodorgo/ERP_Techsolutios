import { AlertTriangle, ArrowRight, Gauge, MapPin, Pencil, Plus, PowerOff, Truck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { usePaletteSource } from "../../../../../components/command-palette/sources";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../../../components/patterns";
import { DenseExpandableRow } from "../../../../../components/dense-list/DenseExpandableRow";
import { Select } from "../../../../../components/ui";
import { SingleDesignNotice } from "../../../../appearance";
import type { PatiosDashboardSummary } from "../../../dashboard/dashboard.types";
import { getYardActiveLabel } from "../../yards.adapter";
import {
  ACTIVE_TONE,
  ActiveFilterChip,
  DetailField,
  FiscalFilterError,
  INACTIVE_TONE,
  OccupancyInline,
  ariaSort,
  buildYardRows,
  computeYardKpis,
  networkTotals,
  occupancyBandTag,
  occupancyTone,
  rowKeyToggle,
  shouldShowInvite,
  sortLabel,
  timezoneLabel,
  useYardRowList,
  yardMatchesSearch,
  type NetworkTotals,
  type OccupancyBand,
  type PatiosViewProps,
  type YardRow,
  type YardRowSortKey,
} from "./patiosAparencias.shared";
import { YardSpotMiniMap } from "./YardSpotBoard";

// B-APARENCIA-USUARIO — aparência B · Analítica (referência `patios-3opcoes.reference.html`, opção B; padrão de
// Pátios pela D-APARENCIA-RESPOSTAS (b)). KPIs clicáveis que filtram a lista, faixa analítica em SVG inline
// (PD-004: ocupação da rede, ocupação por pátio, processos por fase), abas por faixa de ocupação e linha de UMA
// linha que abre o detalhe embaixo com o mapa resumido das vagas (D-PADRAO-BLOCOS-CLICAVEIS).
// Fonte: cadastro (/yards) + resumo (/patios/dashboard/summary) — os dois chegam por props, uma requisição cada.
// Sem o resumo (sem impound:read, ou sem vaga cadastrada) a B DEGRADA honestamente para os números do cadastro,
// como a A: nenhum gráfico é desenhado sem dado (D-007).

type BandTab = "todos" | "critica" | "atencao" | "saudavel" | "inativo" | "ativos" | "inativos";
type Target = "ativos" | "ocupadas" | "criticos" | "bloqueadas" | "sem-dado-fiscal";

const BAND_TABS: readonly { value: BandTab; label: string }[] = [
  { value: "todos", label: "Todos" },
  { value: "critica", label: "Críticos (>85%)" },
  { value: "atencao", label: "Atenção (60–85%)" },
  { value: "saudavel", label: "Saudáveis (<60%)" },
  { value: "inativo", label: "Inativos" },
];
// Sem ocupação não há faixa: as abas voltam a ser a situação do cadastro.
const SITUATION_TABS: readonly { value: BandTab; label: string }[] = [
  { value: "todos", label: "Todos" },
  { value: "ativos", label: "Ativos" },
  { value: "inativos", label: "Inativos" },
];

const TARGET_LABEL: Readonly<Record<Target, string>> = {
  ativos: "Pátios ativos",
  ocupadas: "Ordenado por ocupação",
  criticos: "Ocupação crítica (acima de 85%)",
  bloqueadas: "Com vagas bloqueadas",
  "sem-dado-fiscal": "Pátios sem dado fiscal",
};

// F7: a ordenação por endereço e fuso veio da antiga aparência A (a tabela desta não tem essas colunas).
const SORT_OPTIONS: readonly { value: YardRowSortKey; label: string }[] = [
  { value: "name", label: "Nome" },
  { value: "address", label: "Endereço" },
  { value: "timezone", label: "Fuso horário" },
  { value: "occupancy", label: "Ocupação" },
  { value: "active", label: "Situação" },
];

function applyTab(rows: readonly YardRow[], tab: BandTab): YardRow[] {
  if (tab === "todos") return [...rows];
  if (tab === "ativos") return rows.filter((row) => row.yard.active);
  if (tab === "inativos") return rows.filter((row) => !row.yard.active);
  return rows.filter((row) => row.band === (tab as OccupancyBand));
}

function applyTarget(rows: readonly YardRow[], target: Target | null): YardRow[] {
  if (target === "ativos") return rows.filter((row) => row.yard.active);
  if (target === "criticos") return rows.filter((row) => row.band === "critica");
  if (target === "bloqueadas") return rows.filter((row) => (row.occupancy?.blockedSpots ?? 0) > 0);
  // "sem-dado-fiscal" já chega filtrado pelo SERVIDOR (missingFiscalItems) — sem filtro client-side.
  return [...rows];
}

export function PatiosViewB({ items, missingFiscalItems, missingFiscalTotal, missingFiscalError = false, onRetryMissingFiscal, missingOnly, onToggleMissingOnly, completing = null, serverTotal, partialWindow, loading, error, stale = false, lastUpdatedAt = null, onRetry, summary, summaryDenied, canCreate, canUpdate, onCreate, onEdit, apiContext }: PatiosViewProps) {
  const navigate = useNavigate();
  const rows = useMemo(() => buildYardRows(completing?.items ?? (missingOnly ? missingFiscalItems : items), summary), [completing, items, missingFiscalItems, missingOnly, summary]);
  const totals = useMemo(() => networkTotals(summary), [summary]);
  const kpis = useMemo(() => computeYardKpis(items, missingFiscalTotal), [items, missingFiscalTotal]);
  const hasOccupancy = totals.total > 0;
  const kpisUnavailable = Boolean(error) && items.length === 0;
  const windowNote = partialWindow ? " · na janela carregada" : "";

  const [tab, setTab] = useState<BandTab>("todos");
  const [target, setTarget] = useState<Target | null>(null);
  const [selectedYardId, setSelectedYardId] = useState<string | null>(null);
  // Ligar "Falta completar" solta o bloco escolhido: um filtro por vez, e o chip mostra o que vale.
  const completingOn = completing !== null;
  useEffect(() => {
    if (completingOn) {
      setSelectedYardId(null);
      setTarget(null);
    }
  }, [completingOn]);
  const tabs = hasOccupancy ? BAND_TABS : SITUATION_TABS;
  const effectiveTab = tabs.some((item) => item.value === tab) ? tab : "todos";

  const selectedYard = items.find((yard) => yard.id === selectedYardId);
  const filteredRows = useMemo(() => {
    const matchingRows = applyTarget(applyTab(rows, effectiveTab), target);
    return selectedYard ? matchingRows.filter(({ yard }) => yard.id === selectedYard.id) : matchingRows;
  }, [rows, effectiveTab, target, selectedYard]);
  const list = useYardRowList(filteredRows);
  const openSearchResult = useRef<(id: string) => void>(() => undefined);
  openSearchResult.current = (id) => {
    if (!items.some((yard) => yard.id === id)) return;
    completing?.onClear();
    if (missingOnly) onToggleMissingOnly();
    setTarget(null);
    setTab("todos");
    setSelectedYardId(id);
    list.setPage(1);
    list.setOpenId(id);
  };
  const paletteSource = useCallback((term: string) =>
    items.filter((yard) => yardMatchesSearch(yard, term)).slice(0, 8).map((yard) => ({
      id: yard.id,
      label: [yard.name, yard.address].filter(Boolean).join(" · "),
      open: () => openSearchResult.current(yard.id),
    })),
  [items]);
  usePaletteSource(apiContext.tenantId && !loading && !error ? paletteSource : null);

  const critical = rows.filter((row) => row.band === "critica");
  const pickTarget = (next: Target) => {
    setSelectedYardId(null);
    if (next === "sem-dado-fiscal") {
      onToggleMissingOnly();
      setTarget(null);
      list.setOpenId(null);
      return;
    }
    completing?.onClear();
    // V8/achado 6 — trocar de bloco limpa o filtro fiscal: um bloco filtra por vez, e o chip mostra o que vale.
    if (missingOnly) onToggleMissingOnly();
    setTarget((current) => (current === next ? null : next));
    list.setOpenId(null);
    if (next === "ocupadas") list.setSort({ key: "occupancy", dir: "desc" });
  };
  const fiscalValue = missingFiscalError ? "—" : kpis.semDadoFiscal;
  const fiscalOnly = missingOnly && missingFiscalError;
  const custodia = summary?.processesByPhase?.CUSTODY ?? null;
  const hasActiveFilters = selectedYard !== undefined || effectiveTab !== "todos" || target !== null || missingOnly || completingOn;
  const showInvite = shouldShowInvite({ canCreate, loading, error, serverTotal, hasActiveFilters });

  return (
    <div style={{ color: "var(--text-strong)" }} data-aparencia="B">
      <PageHeader
        kicker="PÁTIOS · VISÃO ANALÍTICA"
        title="Pátios"
        subtitle="Locais de guarda da organização — ocupação da rede, pátios sob pressão e o que está em cada vaga, sem sair da lista."
        actions={canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={onCreate}>
            <Plus size={15} aria-hidden="true" /> Novo pátio
          </button>
        ) : undefined}
      />

      <SingleDesignNotice screenKey="patios" />
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt?.toISOString() ?? null} onRetry={onRetry} /> : null}

      {error && (loading || list.total > 0) ? (
        <div role="alert" className="pat-banner pat-banner--warning">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>Não foi possível carregar os pátios.</span>
          <button type="button" className="pat-link" onClick={onRetry}>
            Tentar novamente
          </button>
        </div>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--auto" aria-live="polite">
        {loading && items.length === 0 ? (
          Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="pat-kpi" aria-hidden="true">
              <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
              <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
              <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
            </div>
          ))
        ) : kpisUnavailable ? (
          ["Pátios ativos", "Vagas ocupadas", "Pátios em nível crítico", "Sem dado fiscal"].map((label) => (
            <KpiStatCard key={label} icon={MapPin} iconColor="var(--tela-texto-4)" iconBg="var(--tela-neutro-fundo)" value="—" label={label} hint="dados indisponíveis" />
          ))
        ) : hasOccupancy && summary ? (
          <AnalyticKpis
            totals={totals}
            ativos={kpis.ativos}
            serverTotal={serverTotal}
            critical={critical}
            semDadoFiscal={fiscalValue}
            fiscalPressed={missingOnly}
            onTarget={pickTarget}
            target={target}
          />
        ) : (
          <>
            <KpiStatCard
              icon={MapPin}
              iconColor="var(--tela-info)"
              iconBg="var(--tela-info-fundo)"
              value={kpis.ativos}
              label="Pátios ativos"
              hint={`locais de guarda em operação${windowNote}`}
              tag={{ label: `${serverTotal} cadastrados`, bg: "var(--tela-info-fundo)", fg: "var(--tela-info)" }}
              pressed={target === "ativos"}
              onClick={() => pickTarget("ativos")}
              ariaLabel={`Pátios ativos: ${kpis.ativos} — filtrar a lista`}
            />
            <KpiStatCard
              icon={Truck}
              iconColor="var(--tela-ceu)"
              iconBg="var(--tela-ceu-fundo)"
              value={custodia ?? kpis.capacidadePrevista}
              label={custodia !== null ? "Veículos em custódia" : "Capacidade prevista"}
              hint={`${custodia !== null ? "sob responsabilidade da organização" : "referência informada no cadastro"} · ${kpis.semCapacidade} sem capacidade informada${windowNote}`}
              tag={
                custodia !== null
                  ? { label: "em guarda", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }
                  : { label: summaryDenied ? "sem acesso à custódia" : "cadastro", bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" }
              }
            />
            <KpiStatCard
              icon={PowerOff}
              iconColor="var(--tela-texto-3)"
              iconBg="var(--tela-neutro-fundo)"
              value={kpis.inativos}
              label="Inativos"
              hint={`fora de operação no momento${windowNote}`}
              tag={{ label: kpis.inativos > 0 ? "revisar" : "nenhum", bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" }}
              pressed={effectiveTab === "inativos"}
              onClick={() => {
                if (missingOnly) onToggleMissingOnly();
                setSelectedYardId(null);
                setTab("inativos");
                setTarget(null);
              }}
              ariaLabel={`Inativos: ${kpis.inativos} — filtrar a lista`}
            />
            <KpiStatCard
              icon={AlertTriangle}
              iconColor="var(--tela-aviso)"
              iconBg="var(--tela-aviso-fundo)"
              value={fiscalValue}
              label="Sem dado fiscal"
              hint={missingFiscalError ? "consulta indisponível no momento" : "CNPJ, código IBGE ou dados bancários incompletos"}
              onClick={() => pickTarget("sem-dado-fiscal")}
              pressed={missingOnly}
              ariaLabel={`Pátios sem dado fiscal: ${missingFiscalError ? "indisponível" : kpis.semDadoFiscal} — filtrar a lista`}
            />
          </>
        )}
      </div>

      {hasOccupancy && summary && !kpisUnavailable ? (
        <div className="pat-analitico">
          <NetworkDonut
            totals={totals}
            releaseQueueDepth={summary.releaseQueueDepth}
            activeYards={kpis.ativos}
            blockedFilter={target === "bloqueadas"}
            onToggleBlocked={() => pickTarget("bloqueadas")}
          />
          <OccupancyBars rows={rows} onOpen={(yardId) => navigate(`/patios/patios/${yardId}`)} />
          <PhasePanel summary={summary} rows={rows} />
        </div>
      ) : null}

      <div className="pat-table">
        <div className="pat-table__topbar">
          <div className="pat-os-tabs" role="group" aria-label={hasOccupancy ? "Filtrar por faixa de ocupação" : "Filtrar por situação"}>
            {tabs.map((item) => (
              <button
                key={item.value}
                type="button"
                className={effectiveTab === item.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                aria-pressed={effectiveTab === item.value}
                onClick={() => {
                  setSelectedYardId(null);
                  setTab(item.value);
                  list.setOpenId(null);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <Select
            id="patios-ordenar"
            label="Ordenar por"
            value={list.sort.key}
            onChange={(event) => {
              const key = event.target.value as YardRowSortKey;
              list.setSort({ key, dir: key === "occupancy" ? "desc" : "asc" });
            }}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <span className="pat-table__count">
            {loading && items.length === 0 ? (
              <span className="pat-skel" style={{ display: "inline-block", width: 110, height: 12 }} aria-hidden="true" />
            ) : kpisUnavailable ? (
              "—"
            ) : list.total !== serverTotal ? (
              `${list.total} de ${serverTotal} pátios`
            ) : (
              `${serverTotal} ${serverTotal === 1 ? "pátio cadastrado" : "pátios cadastrados"}`
            )}
          </span>
        </div>
        <FilterChip
          label={selectedYard ? `Pátio: ${selectedYard.name}` : null}
          clearLabel="Limpar pátio encontrado"
          onClear={() => {
            setSelectedYardId(null);
            list.setOpenId(null);
          }}
        />
        <ActiveFilterChip label={completing ? "Falta completar" : target ? TARGET_LABEL[target] : missingOnly ? TARGET_LABEL["sem-dado-fiscal"] : null} onClear={completing ? completing.onClear : () => (target ? setTarget(null) : onToggleMissingOnly())} />

        <table className="pat-ab-table">
          <colgroup>
            <col style={{ width: "30%" }} />
            <col />
            <col style={{ width: "12%" }} />
            <col style={{ width: "17%" }} />
            <col style={{ width: "17%" }} />
            <col style={{ width: 40 }} />
          </colgroup>
          <thead>
            <tr>
              <th aria-sort={ariaSort(list.sort, "name")}>
                <button type="button" className="pat-table__sort" onClick={() => list.toggleSort("name")}>
                  {`PÁTIO${sortLabel(list.sort, "name")}`}
                </button>
              </th>
              <th aria-sort={ariaSort(list.sort, "occupancy")}>
                <button type="button" className="pat-table__sort" onClick={() => list.toggleSort("occupancy")}>
                  {`${hasOccupancy ? "OCUPAÇÃO" : "CAPACIDADE PREVISTA"}${sortLabel(list.sort, "occupancy")}`}
                </button>
              </th>
              <th>LIVRES</th>
              <th>BLOQUEADAS</th>
              <th aria-sort={ariaSort(list.sort, "active")}>
                <button type="button" className="pat-table__sort" onClick={() => list.toggleSort("active")}>
                  {`SITUAÇÃO${sortLabel(list.sort, "active")}`}
                </button>
              </th>
              <th>
                <span className="sr-only">Abrir detalhe</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && items.length === 0
              ? [0, 1, 2].map((index) => (
                  <tr key={index} className="pat-ab-row" aria-hidden="true">
                    {Array.from({ length: 6 }).map((_, cell) => (
                      <td key={cell}>
                        <span className="pat-skel" style={{ display: "inline-block", width: "80%", height: 12, verticalAlign: "middle" }} />
                      </td>
                    ))}
                  </tr>
                ))
              : null}
            {error && list.total === 0 && !loading ? (
              <tr>
                <td colSpan={6}>
                  <StatePanel
                    embedded
                    tone="error"
                    title="Não foi possível carregar os pátios"
                    detail="Verifique a conexão e tente novamente."
                    actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
                  />
                </td>
              </tr>
            ) : null}
            {fiscalOnly && !loading ? (
              <tr>
                <td colSpan={6}>
                  <FiscalFilterError onRetry={onRetryMissingFiscal} />
                </td>
              </tr>
            ) : null}
            {!loading && !error && list.total === 0 && !fiscalOnly ? (
              <tr>
                <td colSpan={6}>
                  <StatePanel
                    embedded
                    tone="empty"
                    title="Nenhum pátio encontrado"
                    detail={items.length > 0 ? "Ajuste a busca, a faixa ou o filtro para encontrar pátios." : "Cadastre o primeiro pátio para organizar as áreas e vagas de guarda."}
                  />
                </td>
              </tr>
            ) : null}
            {!error || list.total > 0
              ? list.visible.map((row) => {
                  const open = list.openId === row.yard.id;
                  const tone = row.yard.active ? ACTIVE_TONE : INACTIVE_TONE;
                  const count = (value: number | undefined, color: string) =>
                    row.occupancy && row.occupancy.totalSpots > 0 ? (
                      <span className="pat-mono" style={{ fontWeight: 700, color: value ? color : "var(--tela-texto-4)" }}>
                        {value ?? 0}
                      </span>
                    ) : (
                      "—"
                    );
                  return (
                    <DenseExpandableRow
                      key={row.yard.id}
                      rowKey={row.yard.id}
                      expanded={open}
                      onToggle={() => list.toggleOpen(row.yard.id)}
                      colSpan={6}
                      cells={[
                        {
                          key: "yard",
                          title: row.yard.name,
                          content: (
                            <>
                              <span className="pat-patio-tile pat-patio-tile--sm" aria-hidden="true">
                                <MapPin size={14} />
                              </span>
                              <span className="pat-nome-patio">{row.yard.name}</span>
                            </>
                          ),
                        },
                        { key: "occupancy", content: <OccupancyInline row={row} /> },
                        { key: "free", content: count(row.occupancy?.freeSpots, "var(--tela-ok-marca)") },
                        { key: "blocked", content: count(row.occupancy?.blockedSpots, "var(--tela-perigo-marca)") },
                        { key: "status", content: <StatusPill label={getYardActiveLabel(row.yard.active)} bg={tone.bg} fg={tone.fg} dot={tone.dot} /> },
                      ]}
                      detail={
                        <div className="pat-ab-detail-content">
                          <div className="pat-b-detalhe">
                            <YardSpotMiniMap yard={row.yard} apiContext={apiContext} />
                            <div className="pat-b-props">
                              <DetailField label="Endereço">{row.yard.address || "—"}</DetailField>
                              <DetailField label="Fuso horário">{timezoneLabel(row.yard.timezone)}</DetailField>
                              {row.occupancy && row.occupancy.totalSpots > 0 ? (
                                <DetailField label="Vagas">
                                  {`${row.occupancy.totalSpots} · ${row.occupancy.freeSpots} livres · ${row.occupancy.occupiedSpots} ocupadas · ${row.occupancy.blockedSpots} bloqueadas`}
                                </DetailField>
                              ) : (
                                <DetailField label="Capacidade prevista">{row.yard.capacityHint !== null ? `${row.yard.capacityHint} vagas` : "não informada"}</DetailField>
                              )}
                              {row.pct !== null ? (
                                <DetailField label="Ocupação">
                                  <b style={{ color: occupancyTone(row.pct).fg }}>{`${row.pct}% · ${occupancyBandTag(row.pct).label}`}</b>
                                </DetailField>
                              ) : null}
                              <DetailField label="Situação">{getYardActiveLabel(row.yard.active)}</DetailField>
                            </div>
                          </div>
                          <div className="pat-ab-detail-actions">
                            <Link to={`/patios/patios/${row.yard.id}`} className="pat-btn pat-btn--primary">
                              <ArrowRight size={14} aria-hidden="true" /> Abrir vagas
                            </Link>
                            {canUpdate ? (
                              <button type="button" className="pat-btn" onClick={() => onEdit(row.yard)}>
                                <Pencil size={13} aria-hidden="true" /> Editar pátio
                              </button>
                            ) : null}
                          </div>
                        </div>
                      }
                    />
                  );
                })
              : null}
          </tbody>
        </table>

        {!error && list.total > 0 ? (
          <TablePager
            pageSize={list.pageSize}
            onPageSize={list.setPageSize}
            pageSizeOptions={[20, 50, 100]}
            rangeLabel={`${list.pageStart}–${list.pageEnd} de ${list.total}`}
            onPrev={() => list.setPage(list.page - 1)}
            onNext={() => list.setPage(list.page + 1)}
            canPrev={list.page > 1}
            canNext={list.page < list.totalPages}
          />
        ) : null}
      </div>

      {/* Convite (F7, veio da antiga A): só com 1 pátio real no servidor, sem filtro e para quem pode criar. */}
      {showInvite ? (
        <div className="pat-invite">
          <span className="pat-invite__icon" aria-hidden="true">
            <MapPin size={20} />
          </span>
          <div className="pat-invite__body">
            <strong>Sua organização tem apenas 1 pátio cadastrado</strong>
            <p>Cadastre os demais locais de guarda para distribuir a custódia e acompanhar a ocupação por unidade.</p>
          </div>
          <button type="button" className="pat-btn pat-btn--primary" onClick={onCreate}>
            <Plus size={14} aria-hidden="true" /> Novo pátio
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Rótulo curto dos gráficos e do KPI de crítico (referência: o prefixo "Pátio " sai). */
function shortYardName(name: string): string {
  return name.replace(/^Pátio\s+/i, "");
}

function AnalyticKpis({
  totals,
  ativos,
  serverTotal,
  critical,
  semDadoFiscal,
  fiscalPressed,
  onTarget,
  target,
}: {
  readonly totals: NetworkTotals;
  readonly ativos: number;
  readonly serverTotal: number;
  readonly critical: readonly YardRow[];
  readonly semDadoFiscal: number | string;
  readonly fiscalPressed: boolean;
  readonly onTarget: (target: Target) => void;
  readonly target: Target | null;
}) {
  const pct = totals.pct ?? 0;
  const band = occupancyBandTag(pct);
  const criticalNames = critical.map((row) => `${shortYardName(row.yard.name).split(" — ")[0]} ${row.pct ?? 0}%`).join(" · ");
  return (
    <>
      <KpiStatCard
        icon={MapPin}
        iconColor="var(--tela-info)"
        iconBg="var(--tela-info-fundo)"
        value={ativos}
        label="Pátios ativos"
        hint="locais de guarda em operação"
        tag={{ label: `${serverTotal} cadastrados`, bg: "var(--tela-info-fundo)", fg: "var(--tela-info)" }}
        pressed={target === "ativos"}
        onClick={() => onTarget("ativos")}
        ariaLabel={`Pátios ativos: ${ativos} — filtrar a lista`}
      />
      <KpiStatCard
        icon={Gauge}
        iconColor={occupancyTone(pct).fg}
        iconBg={band.bg}
        value={totals.occupied}
        label="Vagas ocupadas"
        hint={`de ${totals.total} vagas · ${totals.free} livres`}
        tag={{ label: `${pct}% · ${band.label}`, bg: band.bg, fg: band.fg }}
        pressed={target === "ocupadas"}
        onClick={() => onTarget("ocupadas")}
        ariaLabel={`Vagas ocupadas: ${totals.occupied} — ordenar a lista por ocupação`}
      />
      <KpiStatCard
        icon={AlertTriangle}
        iconColor="var(--tela-perigo-marca)"
        iconBg="var(--tela-perigo-fundo)"
        value={critical.length}
        label="Pátios em nível crítico"
        hint={critical.length > 0 ? criticalNames : "nenhum pátio acima de 85%"}
        tag={critical.length > 0 ? { label: "ação imediata", bg: "var(--tela-perigo-fundo-2)", fg: "var(--tela-perigo)" } : { label: "em dia", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }}
        border={critical.length > 0 ? "var(--tela-perigo-borda-2)" : undefined}
        pressed={target === "criticos"}
        onClick={() => onTarget("criticos")}
        ariaLabel={`Pátios em nível crítico: ${critical.length} — filtrar a lista`}
      />
      <KpiStatCard
        icon={AlertTriangle}
        iconColor="var(--tela-aviso)"
        iconBg="var(--tela-aviso-fundo)"
        value={semDadoFiscal}
        label="Sem dado fiscal"
        hint={typeof semDadoFiscal === "number" ? "CNPJ, código IBGE ou dados bancários incompletos" : "consulta indisponível no momento"}
        onClick={() => onTarget("sem-dado-fiscal")}
        pressed={fiscalPressed}
        ariaLabel={`Pátios sem dado fiscal: ${typeof semDadoFiscal === "number" ? semDadoFiscal : "indisponível"} — filtrar a lista`}
      />
    </>
  );
}

function NetworkDonut({ totals, releaseQueueDepth, activeYards, blockedFilter, onToggleBlocked }: {
  readonly totals: NetworkTotals;
  readonly releaseQueueDepth: number;
  readonly activeYards: number;
  readonly blockedFilter: boolean;
  readonly onToggleBlocked: () => void;
}) {
  const segments = [
    { value: totals.occupied, color: "var(--tela-aviso-vivo)", label: "Ocupadas" },
    { value: totals.free, color: "var(--tela-ok-vivo)", label: "Livres" },
    { value: totals.blocked, color: "var(--tela-perigo-marca)", label: "Bloqueadas" },
  ];
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <div className="pat-an-card">
      <div className="pat-an-card__title">
        <span>Ocupação da rede</span>
        <small>{`${totals.total} vagas · ${activeYards} ${activeYards === 1 ? "pátio ativo" : "pátios ativos"}`}</small>
      </div>
      <div className="pat-donut-wrap">
        <svg width="110" height="110" viewBox="0 0 110 110" role="img" aria-label={`${totals.pct ?? 0}% das vagas ocupadas`}>
          <circle cx="55" cy="55" r={radius} fill="none" stroke="var(--tela-neutro-fundo)" strokeWidth="16" />
          {segments.map((segment) => {
            const length = totals.total > 0 ? (segment.value / totals.total) * circumference : 0;
            const element = (
              <circle
                key={segment.label}
                cx="55"
                cy="55"
                r={radius}
                fill="none"
                stroke={segment.color}
                strokeWidth="16"
                strokeDasharray={`${length.toFixed(2)} ${(circumference - length).toFixed(2)}`}
                strokeDashoffset={(-offset).toFixed(2)}
                transform="rotate(-90 55 55)"
              >
                <title>{`${segment.label}: ${segment.value}`}</title>
              </circle>
            );
            offset += length;
            return element;
          })}
          <text x="55" y="53" textAnchor="middle" fontSize="20" fontWeight="800" fill="var(--text-strong)">{`${totals.pct ?? 0}%`}</text>
          <text x="55" y="69" textAnchor="middle" fontSize="10" fill="var(--tela-texto-3)">
            ocupadas
          </text>
        </svg>
        <div className="pat-lg-list" style={{ flex: 1 }}>
          {segments.map((segment) => (
            <div key={segment.label}>
              <span className="pat-lg-sw" style={{ background: segment.color }} />
              {segment.label === "Bloqueadas" ? (
                <button
                  type="button"
                  className="pat-link"
                  aria-pressed={blockedFilter}
                  aria-label={`Vagas bloqueadas: ${segment.value} — filtrar a lista`}
                  onClick={onToggleBlocked}
                >
                  {segment.label}
                </button>
              ) : segment.label}
              <b>{segment.value}</b>
            </div>
          ))}
          <div style={{ borderTop: "1px solid var(--tela-neutro-fundo)", paddingTop: 6 }}>
            <span className="pat-lg-sw" style={{ background: "var(--tela-roxo)" }} />
            <Link to="/patios/liberacoes" className="pat-link" aria-label={`Liberações pendentes: ${releaseQueueDepth} — abrir a fila de liberações`}>Liberações pendentes</Link>
            <b>{releaseQueueDepth}</b>
          </div>
        </div>
      </div>
    </div>
  );
}

function OccupancyBars({ rows, onOpen }: { readonly rows: readonly YardRow[]; readonly onOpen: (yardId: string) => void }) {
  const bars = rows.filter((row) => row.yard.active && row.pct !== null).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0));
  const width = 440;
  const rowHeight = 22;
  const top = 16;
  const left = 150;
  const barWidth = width - left - 44;
  const height = top + bars.length * rowHeight + 6;
  const guide = (pct: number) => {
    const x = left + (barWidth * pct) / 100;
    return (
      <g key={`guia-${pct}`} aria-hidden="true">
        <line x1={x} y1={top - 6} x2={x} y2={height - 4} stroke="var(--tela-fio-forte)" strokeDasharray="3 3" />
        <text x={x} y={top - 8} textAnchor="middle" fontSize="9" fill="var(--tela-texto-4)">{`${pct}%`}</text>
      </g>
    );
  };
  return (
    <div className="pat-an-card">
      <div className="pat-an-card__title">
        <span>Ocupação por pátio</span>
        <small>clique numa barra para abrir as vagas</small>
      </div>
      {bars.length === 0 ? (
        <div className="pat-cell-muted">Nenhum pátio ativo com vagas cadastradas.</div>
      ) : (
        <svg className="pat-bars-svg" viewBox={`0 0 ${width} ${height}`} width="100%" role="group" aria-label="Ocupação por pátio">
          {guide(60)}
          {guide(85)}
          {bars.map((row, index) => {
            const y = top + index * rowHeight;
            const pct = row.pct ?? 0;
            const tone = occupancyTone(pct);
            const short = shortYardName(row.yard.name);
            const name = short.length > 24 ? `${short.slice(0, 23)}…` : short;
            return (
              <g
                key={row.yard.id}
                role="button"
                tabIndex={0}
                aria-label={`${row.yard.name}: ${pct}% ocupado — abrir as vagas`}
                onClick={() => onOpen(row.yard.id)}
                onKeyDown={(event) => rowKeyToggle(event, () => onOpen(row.yard.id))}
              >
                <title>{`${row.yard.name}: ${pct}% ocupado`}</title>
                <rect className="pat-bar-bg" x="0" y={y} width={width} height={rowHeight - 2} rx="4" fill="transparent" />
                <text x="6" y={y + 14} fontSize="11" fontWeight="600" fill="var(--tela-texto)">
                  {name}
                </text>
                <rect x={left} y={y + 5} width={barWidth} height="9" rx="4.5" fill="var(--tela-neutro-fundo)" />
                <rect x={left} y={y + 5} width={((barWidth * Math.min(100, pct)) / 100).toFixed(1)} height="9" rx="4.5" fill={tone.bar} />
                <text x={width - 4} y={y + 14} textAnchor="end" fontSize="11" fontWeight="800" fill={tone.fg}>{`${pct}%`}</text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function PhasePanel({ summary, rows }: { readonly summary: PatiosDashboardSummary; readonly rows: readonly YardRow[] }) {
  const phases = [
    { label: "Recepção", value: summary.processesByPhase.RECEPTION, color: "var(--tela-ceu-vivo)" },
    { label: "Custódia", value: summary.processesByPhase.CUSTODY, color: "var(--tela-ok-vivo)" },
    { label: "Liberação", value: summary.processesByPhase.RELEASE, color: "var(--tela-roxo)" },
    { label: "Leilão", value: summary.processesByPhase.AUCTION, color: "var(--tela-aviso-vivo)" },
  ];
  const total = phases.reduce((sum, phase) => sum + phase.value, 0);
  const bands: readonly { key: OccupancyBand; label: string; color: string }[] = [
    { key: "critica", label: "Crítica (>85%)", color: "var(--tela-perigo-marca)" },
    { key: "atencao", label: "Atenção (60–85%)", color: "var(--tela-aviso-vivo)" },
    { key: "saudavel", label: "Saudável (<60%)", color: "var(--tela-ok-vivo)" },
    { key: "inativo", label: "Inativos", color: "var(--tela-texto-4)" },
  ];
  return (
    <div className="pat-an-card">
      <div className="pat-an-card__title">
        <span>Processos por fase</span>
        <small>{`${summary.processesByPhase.CUSTODY ?? 0} em custódia · ${total} veículos nos pátios`}</small>
      </div>
      <div className="pat-fase-bar" role="img" aria-label={phases.map((phase) => `${phase.label}: ${phase.value}`).join(", ")}>
        {total > 0
          ? phases
              .filter((phase) => phase.value > 0)
              .map((phase) => <span key={phase.label} style={{ width: `${(phase.value / total) * 100}%`, background: phase.color }} title={`${phase.label}: ${phase.value}`} />)
          : null}
      </div>
      <div className="pat-lg-list">
        {phases.map((phase) => (
          <div key={phase.label}>
            <span className="pat-lg-sw" style={{ background: phase.color }} />
            {phase.label}
            <b>{phase.value}</b>
          </div>
        ))}
      </div>
      <div className="pat-an-card__title" style={{ margin: "12px 0 6px" }}>
        <span style={{ fontSize: 12 }}>Pátios por faixa de ocupação</span>
      </div>
      <div className="pat-lg-list">
        {bands.map((band) => (
          <div key={band.key}>
            <span className="pat-lg-sw" style={{ background: band.color }} />
            {band.label}
            <b>{rows.filter((row) => row.band === band.key).length}</b>
          </div>
        ))}
      </div>
    </div>
  );
}
