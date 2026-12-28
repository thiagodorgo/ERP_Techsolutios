import { AlertTriangle, ArrowRight, Gauge, MapPin, Pencil, Plus, PowerOff, Truck, Unlock } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../../../components/dense-list";
import { useDenseList } from "../../../../../components/dense-list";
import { KpiStatCard, PageHeader, StatusPill, TablePager } from "../../../../../components/patterns";
import type { YardOccupancySummary } from "../../../dashboard/dashboard.types";
import { filterYards, getYardActiveLabel } from "../../yards.adapter";
import type { YardActiveFilter, YardItem } from "../../yards.types";
import {
  ACTIVE_TONE,
  ActiveFilterChip,
  FiscalFilterError,
  INACTIVE_TONE,
  PatiosHeaderActions,
  computeYardKpis,
  occupancyTone,
  shouldShowInvite,
  timezoneLabel,
  type PatiosViewProps,
} from "./patiosAparencias.shared";

// B-APARENCIA-USUARIO — aparência A · Padrão (referência `patios-3opcoes.reference.html`, opção A "Padrão fiel").
// É a tela de Pátios que já estava no ar (TELAS PADRONIZADAS PR-D), movida para cá SEM mudança de comportamento:
// grade `.pat-patios-grid`, KPIs de decisão com degradação honesta, abas Todos/Ativos/Inativos e linha que leva à
// página do pátio. Pátios é uma das 5 telas de D-OS-CABECALHO-PADRONIZADO, que ficam como estão até o dono
// responder a pergunta de D-PADRAO-BLOCOS-CLICAVEIS (CLAUDE.md §4 item 6) — por isso a A não troca a linha pelo
// detalhe embaixo dela.

const ACTIVE_TABS: readonly { value: YardActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

/** Colunas só para a mecânica de ordenação da dense-list (a renderização é a grade padronizada abaixo). */
const SORT_COLUMNS: readonly DenseColumn<YardItem>[] = [
  { key: "name", header: "Pátio", sortable: true, sortValue: (yard) => yard.name, render: () => null },
  { key: "address", header: "Endereço", sortable: true, sortValue: (yard) => yard.address, render: () => null },
  { key: "timezone", header: "Fuso horário", sortable: true, sortValue: (yard) => yard.timezone, render: () => null },
  // null → vazio: a dense-list já joga vazios para o fim (convenção das listas irmãs).
  { key: "capacity", header: "Ocupação", sortable: true, sortValue: (yard) => yard.capacityHint, render: () => null },
  { key: "active", header: "Situação", sortable: true, sortValue: (yard) => getYardActiveLabel(yard.active), render: () => null },
];

export function PatiosViewA({ items, missingFiscalItems, missingFiscalTotal, missingFiscalError = false, onRetryMissingFiscal, missingOnly, onToggleMissingOnly, completing = null, serverTotal, partialWindow, loading, error, onRetry, summary, summaryDenied, canCreate, canUpdate, onCreate, onEdit }: PatiosViewProps) {
  const visibleItems = useMemo(() => completing?.items ?? (missingOnly ? missingFiscalItems : items), [completing, items, missingFiscalItems, missingOnly]);
  const dense = useDenseList<YardItem>({ items: visibleItems, columns: SORT_COLUMNS, filter: filterYards, defaultSort: { key: "name", dir: "asc" } });

  // Ocupação REAL indexada por pátio (uma requisição). Ausente/negada → a coluna mostra a capacidade prevista.
  const occupancyByYard = useMemo(() => {
    const index = new Map<string, YardOccupancySummary>();
    for (const yard of summary?.occupancy ?? []) index.set(yard.yardId, yard);
    return index;
  }, [summary]);
  const hasOccupancy = occupancyByYard.size > 0;

  const kpis = useMemo(() => computeYardKpis(items, missingFiscalTotal), [items, missingFiscalTotal]);
  const windowNote = partialWindow ? " · na janela carregada" : "";
  // §7 — com erro e sem dado carregado, os KPIs NÃO afirmam zeros como fato (achado ALTA da junta).
  const kpisUnavailable = Boolean(error) && items.length === 0;

  const custodia = summary?.processesByPhase?.CUSTODY ?? null;
  const liberacoes = summary?.releaseQueueDepth ?? null;
  const ocupacaoMedia = useMemo(() => {
    const totals = (summary?.occupancy ?? []).reduce(
      (acc, yard) => ({ total: acc.total + yard.totalSpots, ocupadas: acc.ocupadas + yard.occupiedSpots }),
      { total: 0, ocupadas: 0 },
    );
    return totals.total > 0 ? Math.round((totals.ocupadas / totals.total) * 100) : null;
  }, [summary]);

  const showInvite = shouldShowInvite({ canCreate, loading, error, serverTotal, hasActiveFilters: dense.hasActiveFilters });

  return (
    <div style={{ color: "var(--text-strong)" }} data-aparencia="A">
      <PageHeader
        kicker="PÁTIOS"
        title="Pátios"
        subtitle="Locais de guarda da organização — endereço, capacidade, custódia e situação de cada pátio."
        actions={<PatiosHeaderActions search={dense.search} onSearch={dense.setSearch} canCreate={canCreate} onCreate={onCreate} />}
      />

      {error ? (
        <div role="alert" className="pat-banner pat-banner--warning">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>Não foi possível carregar os pátios.</span>
          <button type="button" className="pat-link" onClick={() => onRetry()}>
            Tentar novamente
          </button>
        </div>
      ) : null}

      {/* KPIs de decisão — ocupação/custódia/liberações vêm do resumo REAL; sem impound:read recaem em contagens
          do cadastro (declarado no hint). Com erro e sem dado, não renderizam número nenhum. */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 12, marginBottom: 14 }} aria-live="polite">
        {loading && items.length === 0 ? (
          Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="pat-kpi" aria-hidden="true">
              <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
              <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
              <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
            </div>
          ))
        ) : kpisUnavailable ? (
          <>
            <KpiStatCard icon={MapPin} iconColor="var(--tela-texto-4)" iconBg="var(--tela-neutro-fundo)" value="—" label="Pátios ativos" hint="dados indisponíveis" />
            <KpiStatCard icon={Truck} iconColor="var(--tela-texto-4)" iconBg="var(--tela-neutro-fundo)" value="—" label="Veículos em custódia" hint="dados indisponíveis" />
            <KpiStatCard icon={Gauge} iconColor="var(--tela-texto-4)" iconBg="var(--tela-neutro-fundo)" value="—" label="Ocupação média" hint="dados indisponíveis" />
            <KpiStatCard icon={Unlock} iconColor="var(--tela-texto-4)" iconBg="var(--tela-neutro-fundo)" value="—" label="Liberações pendentes" hint="dados indisponíveis" />
          </>
        ) : (
          <>
            <KpiStatCard
              icon={MapPin}
              iconColor="var(--tela-info)"
              iconBg="var(--tela-info-fundo)"
              value={kpis.ativos}
              label="Pátios ativos"
              hint={`locais de guarda em operação${windowNote}`}
              tag={serverTotal === 1 ? { label: "único local", bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" } : { label: `${serverTotal} cadastrados`, bg: "var(--tela-info-fundo)", fg: "var(--tela-info)" }}
            />
            {custodia !== null ? (
              <KpiStatCard
                icon={Truck}
                iconColor="var(--tela-ceu)"
                iconBg="var(--tela-ceu-fundo)"
                value={custodia}
                label="Veículos em custódia"
                hint="sob responsabilidade da organização"
                tag={{ label: "em guarda", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }}
              />
            ) : (
              <KpiStatCard
                icon={Truck}
                iconColor="var(--tela-ceu)"
                iconBg="var(--tela-ceu-fundo)"
                value={kpis.capacidadePrevista}
                label="Capacidade prevista"
                hint={`referência informada no cadastro${windowNote}`}
                tag={{ label: summaryDenied ? "sem acesso à custódia" : "cadastro", bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" }}
              />
            )}
            {ocupacaoMedia !== null ? (
              <KpiStatCard
                icon={Gauge}
                iconColor={occupancyTone(ocupacaoMedia).fg}
                iconBg={ocupacaoMedia > 85 ? "var(--tela-perigo-fundo)" : ocupacaoMedia >= 60 ? "var(--tela-aviso-fundo)" : "var(--tela-ok-fundo)"}
                value={`${ocupacaoMedia}%`}
                label="Ocupação média"
                hint="vagas ocupadas sobre o total cadastrado"
                tag={ocupacaoMedia > 85 ? { label: "crítica", bg: "var(--tela-perigo-fundo-2)", fg: "var(--tela-perigo)" } : ocupacaoMedia >= 60 ? { label: "atenção", bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" } : { label: "saudável", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }}
                border={ocupacaoMedia > 85 ? "var(--tela-perigo-borda-2)" : undefined}
              />
            ) : (
              <KpiStatCard
                icon={Gauge}
                iconColor="var(--tela-aviso)"
                iconBg="var(--tela-aviso-fundo)"
                value={kpis.semCapacidade}
                label="Sem capacidade informada"
                hint={`pátios ativos sem número de vagas${windowNote}`}
                tag={kpis.semCapacidade > 0 ? { label: "informar", bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" } : { label: "completo", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }}
                border={kpis.semCapacidade > 0 ? "var(--tela-perigo-borda-2)" : undefined}
              />
            )}
            {liberacoes !== null ? (
              <KpiStatCard
                icon={Unlock}
                iconColor="var(--tela-roxo)"
                iconBg="var(--tela-roxo-fundo)"
                value={liberacoes}
                label="Liberações pendentes"
                hint="processos aguardando restituição"
                tag={liberacoes > 0 ? { label: "revisar", bg: "var(--tela-roxo-fundo-2)", fg: "var(--tela-roxo)" } : { label: "em dia", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }}
              />
            ) : (
              <KpiStatCard
                icon={PowerOff}
                iconColor="var(--tela-texto-3)"
                iconBg="var(--tela-neutro-fundo)"
                value={kpis.inativos}
                label="Inativos"
                hint={`fora de operação no momento${windowNote}`}
                tag={{ label: kpis.inativos > 0 ? "revisar" : "nenhum", bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" }}
              />
            )}
            <KpiStatCard
              icon={AlertTriangle}
              iconColor="var(--tela-aviso)"
              iconBg="var(--tela-aviso-fundo)"
              value={missingFiscalError ? "—" : kpis.semDadoFiscal}
              label="Sem dado fiscal"
              hint={missingFiscalError ? "consulta indisponível no momento" : "CNPJ, código IBGE ou dados bancários incompletos"}
              onClick={onToggleMissingOnly}
              pressed={missingOnly}
              ariaLabel={`Pátios sem dado fiscal: ${missingFiscalError ? "indisponível" : kpis.semDadoFiscal} — filtrar a lista`}
              border={!missingFiscalError && kpis.semDadoFiscal > 0 ? "var(--tela-perigo-borda-2)" : undefined}
            />
          </>
        )}
      </div>

      <div className="pat-table">
        <div className="pat-table__topbar">
          <div className="pat-os-tabs" role="group" aria-label="Filtrar por situação">
            {ACTIVE_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                aria-pressed={dense.status === tab.value}
                onClick={() => dense.setStatus(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <span className="pat-table__count">
            {loading && items.length === 0 ? (
              <span className="pat-skel" style={{ display: "inline-block", width: 110, height: 12 }} aria-hidden="true" />
            ) : kpisUnavailable ? (
              "—"
            ) : dense.hasActiveFilters ? (
              `${dense.total} de ${serverTotal} pátios`
            ) : (
              `${serverTotal} ${serverTotal === 1 ? "pátio cadastrado" : "pátios cadastrados"}`
            )}
          </span>
        </div>
        {/* Filtro do bloco "Sem dado fiscal": visível acima da lista e removível com um clique (padrão das B e C). */}
        <ActiveFilterChip label={completing ? "Falta completar" : missingOnly ? "Pátios sem dado fiscal" : null} onClear={completing ? completing.onClear : onToggleMissingOnly} />

        <div className="pat-table__head pat-patios-grid">
          {SORT_COLUMNS.map((column) => {
            const label = column.key === "capacity" ? (hasOccupancy ? "OCUPAÇÃO" : "CAPACIDADE PREVISTA") : column.header.toUpperCase();
            const sorted = dense.sort?.key === column.key;
            return (
              <div key={column.key} aria-sort={sorted ? (dense.sort?.dir === "asc" ? "ascending" : "descending") : "none"}>
                <button
                  type="button"
                  className="pat-table__sort"
                  aria-label={`Ordenar por ${label.toLowerCase()}${sorted ? (dense.sort?.dir === "asc" ? " (crescente)" : " (decrescente)") : ""}`}
                  onClick={() => dense.toggleSort(column.key)}
                >
                  {label}
                  {sorted ? <span aria-hidden="true">{dense.sort?.dir === "asc" ? " ↑" : " ↓"}</span> : null}
                </button>
              </div>
            );
          })}
          <div style={{ textAlign: "right" }}>
            AÇÕES
          </div>
        </div>

        {loading && items.length === 0
          ? [0, 1, 2].map((index) => (
              <div key={index} className="pat-table__row pat-patios-grid" aria-hidden="true">
                {Array.from({ length: 6 }).map((_, cell) => (
                  <div key={cell} className="pat-skel" style={{ height: 14 }} />
                ))}
              </div>
            ))
          : null}

        {error && dense.total === 0 && !loading ? (
          <div className="pat-table__empty">
            <div className="pat-table__empty-title">Não foi possível carregar os pátios</div>
            <div className="pat-table__empty-detail">
              Verifique a conexão e tente novamente —{" "}
              <button type="button" className="pat-link" onClick={() => onRetry()}>
                Tentar novamente
              </button>
            </div>
          </div>
        ) : null}

        {missingOnly && missingFiscalError && !loading ? <FiscalFilterError onRetry={onRetryMissingFiscal} /> : null}

        {!loading && !error && dense.total === 0 && !(missingOnly && missingFiscalError) ? (
          <div className="pat-table__empty">
            <div className="pat-table__empty-title">Nenhum pátio encontrado</div>
            <div className="pat-table__empty-detail">
              {dense.hasActiveFilters
                ? "Ajuste a busca ou a situação para encontrar pátios."
                : "Cadastre o primeiro pátio para organizar as áreas e vagas de guarda."}
            </div>
          </div>
        ) : null}

        {!error && dense.total > 0
          ? dense.visibleItems.map((yard) => {
              const tone = yard.active ? ACTIVE_TONE : INACTIVE_TONE;
              const occupancy = occupancyByYard.get(yard.id);
              const pct = occupancy && occupancy.totalSpots > 0 ? Math.round((occupancy.occupiedSpots / occupancy.totalSpots) * 100) : null;
              return (
                <div key={yard.id} className="pat-table__row pat-patios-grid">
                  <div className="pat-patio-name">
                    <span className="pat-patio-tile" aria-hidden="true">
                      <MapPin size={16} />
                    </span>
                    <Link to={`/patios/patios/${yard.id}`} className="pat-cell-main pat-cell-truncate" aria-label={`Abrir o pátio ${yard.name}`}>
                      {yard.name}
                    </Link>
                  </div>
                  <div className="pat-cell-body pat-cell-truncate">
                    {yard.address || "—"}
                  </div>
                  <div className="pat-cell-body">
                    {timezoneLabel(yard.timezone)}
                  </div>
                  <div>
                    {pct !== null && occupancy ? (
                      <>
                        <div className="pat-occ-head">
                          <span className="pat-occ-count">{`${occupancy.occupiedSpots} de ${occupancy.totalSpots} vagas`}</span>
                          <span className="pat-occ-pct" style={{ color: occupancyTone(pct).fg }}>{`${pct}%`}</span>
                        </div>
                        <div className="pat-occ-bar">
                          <span style={{ width: `${Math.min(100, pct)}%`, background: occupancyTone(pct).bar }} />
                        </div>
                      </>
                    ) : yard.capacityHint !== null ? (
                      <span className="pat-cell-body">
                        <strong className="pat-occ-count">{yard.capacityHint}</strong> vagas previstas
                      </span>
                    ) : (
                      <span className="pat-cell-muted">não informada</span>
                    )}
                  </div>
                  <div>
                    <StatusPill label={getYardActiveLabel(yard.active)} bg={tone.bg} fg={tone.fg} dot={tone.dot} />
                  </div>
                  <div className="pat-row-actions">
                    <Link to={`/patios/patios/${yard.id}`} className="pat-row-link" aria-label={`Abrir o pátio ${yard.name}`}>
                      Abrir <ArrowRight size={12} aria-hidden="true" />
                    </Link>
                    {canUpdate ? (
                      <button
                        type="button"
                        className="pat-icon-btn"
                        title="Editar pátio"
                        aria-label={`Editar o pátio ${yard.name}`}
                        onClick={() => onEdit(yard)}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })
          : null}

        {!error && dense.total > 0 ? (
          <TablePager
            pageSize={dense.pageSize}
            onPageSize={dense.setPageSize}
            pageSizeOptions={dense.pageSizeOptions}
            rangeLabel={`${dense.pageStart}–${dense.pageEnd} de ${dense.total}`}
            onPrev={() => dense.setPage(dense.page - 1)}
            onNext={() => dense.setPage(dense.page + 1)}
            canPrev={dense.page > 1}
            canNext={dense.page < dense.totalPages}
          />
        ) : null}
      </div>

      {/* Convite honesto do protótipo — só com 1 pátio REAL no servidor, sem filtro e para quem pode criar. */}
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
