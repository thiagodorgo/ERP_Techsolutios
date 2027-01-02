import { useCompactOperationalTable } from "../../../hooks/useCompactOperationalTable";
import { FilterChip } from "../../../components/patterns";
import type { ReactNode } from "react";

import { CategoryDonut, Sparkline } from "../../../components/charts";
import { parseCriticalOrder, type DashboardSummaryByStatus } from "../dashboard.adapter";
import {
  BlockEmpty,
  BlockTable,
  buildPriorityQueue,
  CRITICAL_TABS,
  CriticalRows,
  DashHeader,
  DashKpiGrid,
  DashStatusStrip,
  dayMonthOf,
  DispatchesCard,
  EventsCard,
  FieldCard,
  fieldLabel,
  KPI_QUEUE_FILTER,
  KpiPanel,
  queueWorkOrderId,
  RegistryStrip,
  SkeletonRows,
  sortCritical,
  SummaryFailure,
  visibleBlocks,
  VolumeBars,
  volumeBody,
  VolumeCard,
} from "./dashboard.shared";
import type { DashboardViewModel } from "./dashboard.view-model";
import { hasPriorityQueueSource, PriorityQueueRows, PriorityQueueUniverse } from "./DashboardPriorityQueue";

// B-APAR-DASH — APARÊNCIA B "Analítica" (referência aprovada `screen-refs/dashboard-3opcoes.reference.html`, `renderB`):
// mini-gráfico SÓ nos cartões que têm série real (OS hoje = abertas por dia; Concluídas = concluídas por dia); o painel do
// cartão decompõe "OS abertas"/"Em andamento" pelas situações do agregado; a faixa analítica com o volume dos últimos 30 dias
// (a MESMA série da A; clicar num dia lê o dia), a "Carteira ativa por etapa" (as 7 situações ATIVAS do `byStatus`, como a
// referência; cada uma filtra a lista) e o "Campo agora" (situação dos operadores, que filtra o status de campo); "OS que exigem atenção" com
// largura cheia, abas e o detalhe da linha (endereço e técnico por `GET /work-orders/:id`, pedido só ao abrir). VIEW PURA.

/** A carteira ATIVA: as 7 situações não finalizadas do agregado, na ordem do ciclo (referência `ETAPAS`). */
export const ETAPAS: readonly { readonly key: keyof DashboardSummaryByStatus; readonly label: string; readonly color: string }[] = [
  { key: "open", label: "Aberta", color: "var(--tela-texto-4)" },
  { key: "assigned", label: "Atribuída", color: "var(--tela-info-vivo)" },
  { key: "accepted", label: "Aceita", color: "var(--tela-info)" },
  { key: "on_route", label: "Em rota", color: "var(--tela-ceu-vivo)" },
  { key: "on_site", label: "No local", color: "var(--tela-ok-vivo)" },
  { key: "in_progress", label: "Em atendimento", color: "var(--tela-aviso-vivo)" },
  { key: "paused", label: "Pausada", color: "var(--tela-aviso)" },
];

/** As 5 situações de campo da referência (`CAMPO_SEG`), pelo rótulo de `fieldStatusMeta`. */
export const CAMPO_SEGMENTOS: readonly { readonly label: string; readonly color: string }[] = [
  { label: "Em rota", color: "var(--tela-info)" },
  { label: "No local", color: "var(--tela-ok-vivo)" },
  { label: "Em atendimento", color: "var(--tela-aviso-vivo)" },
  { label: "Disponível", color: "var(--tela-texto-4)" },
  { label: "Sem sinal recente", color: "var(--tela-perigo-marca)" },
];

function Carteira({ model }: { readonly model: DashboardViewModel }) {
  const by = model.summary.byStatus;
  if (!by) return <BlockEmpty state="error">Situações indisponíveis no momento.</BlockEmpty>;
  const bar = (group: typeof ETAPAS) => {
    const max = Math.max(1, ...group.map((etapa) => by[etapa.key]));
    return group.map((etapa) => {
      const n = by[etapa.key];
      const on = model.state.etapa === etapa.key;
      return (
        <button
          key={etapa.key}
          type="button"
          className="apardash-etapa-bar"
          aria-pressed={on}
          aria-label={`${etapa.label}: ${n} OS — filtrar a lista`}
          onClick={() => model.onState({ ...model.state, etapa: on ? null : etapa.key, bloco: "todas", linha: null })}
        >
          <span className="apardash-etapa-bar__rot">{etapa.label}</span>
          <span className="apardash-etapa-bar__trilho" aria-hidden="true">
            <i style={{ width: `${(n / max) * 100}%`, background: etapa.color }} />
          </span>
          <b>{n}</b>
        </button>
      );
    });
  };
  return (
    <div className="apardash-etapas-lista" role="group" aria-label="Carteira ativa por etapa">
      {bar(ETAPAS)}
    </div>
  );
}

function CampoAgora({ model }: { readonly model: DashboardViewModel }) {
  const { locations } = model;
  if (locations.status === "loading") return <span className="pat-skel" data-state="loading" style={{ display: "block", height: 96 }} />;
  if (locations.status === "error") return <BlockEmpty state="error">Não foi possível carregar as localizações.</BlockEmpty>;
  const counts = CAMPO_SEGMENTOS.map((segment) => ({ ...segment, count: locations.items.filter((location) => fieldLabel(location) === segment.label).length }));
  const total = counts.reduce((sum, segment) => sum + segment.count, 0);
  if (locations.items.length === 0) return <BlockEmpty>Nenhum operador com localização recente.</BlockEmpty>;
  const fora = locations.items.length - total;
  return (
    <>
      <CategoryDonut
        segments={counts.map((segment) => ({ key: segment.label, label: segment.label, count: segment.count, color: segment.color }))}
        centerValue={total}
        centerLabel="operadores"
        ariaLabel={`${total} operadores por situação`}
        pressedKey={model.state.campo}
        onSelect={(key) => model.onState({ ...model.state, campo: model.state.campo === key ? null : key, linha: null })}
        segmentAriaLabel={(segment) => `${segment.label}: ${segment.count} — filtrar o status de campo`}
      />
      {fora > 0 ? <p className="apardash-nota">{`${fora} ${fora === 1 ? "operador" : "operadores"} em outra situação (pausado, offline ou bloqueado), fora destas cinco.`}</p> : null}
    </>
  );
}

const PRIORITY_TABS = [
  { key: "campo_sem_sinal", label: "Sem sinal" },
  { key: "aprovacao_pendente", label: "Aprovações" },
  { key: "os_sem_operador", label: "Sem técnico" },
] as const;

export function DashboardViewB({ notice, ...model }: DashboardViewModel & { readonly notice?: ReactNode }) {
  const compact = useCompactOperationalTable();
  const header = <DashHeader model={model} kicker="VISÃO GERAL · ANALÍTICA" subtitle="Onde a operação trava, o que vence primeiro e quem está em campo" />;
  if (model.summary.status === "forbidden") {
    return (
      <div data-aparencia="B" className="apardash apardash--b">
        {header}
        <SummaryFailure model={model} />
      </div>
    );
  }
  const { state } = model;
  const seriesReady = model.access.readWorkOrders && model.series.status === "ready" && model.series.items.length > 0;
  const sparkFooter = (key: string) =>
    seriesReady && (key === "created_today" || key === "completed") ? (
      <span className="apardash-spark">
        <Sparkline
          data={model.series.items.map((point) => (key === "created_today" ? point.created : point.completed))}
          tone={key === "created_today" ? "info" : "success"}
          height={26}
          ariaLabel={key === "created_today" ? "Abertas por dia nos últimos 30 dias" : "Concluídas por dia nos últimos 30 dias"}
        />
      </span>
    ) : null;

  // B · volume dos últimos 30 dias: a série inteira (a mesma chamada da A); só a C recorta 14 dias.
  const days = model.series.items;
  const dia = state.dia !== null && state.dia < days.length ? state.dia : days.length - 1;
  const point = days[dia];

  const priorityTabs = PRIORITY_TABS.filter(({ key }) => hasPriorityQueueSource(model, key));
  const priorityTab = priorityTabs.find(({ key }) => state.bloco === key);
  const priorities = priorityTabs.length > 0 ? buildPriorityQueue(model).items : [];
  const criticalIds = new Set(model.summary.critical.map(({ id }) => id));
  const scheduledOrUrgent = new Set(priorities.filter(({ kind }) => kind === "os_atrasada" || kind === "os_prioritaria").map(queueWorkOrderId));
  const additionalCritical = (model.workOrders?.items ?? [])
    .filter(({ id }) => scheduledOrUrgent.has(id) && !criticalIds.has(id))
    .map(parseCriticalOrder)
    .filter((order) => order !== null);
  const all = sortCritical([...model.summary.critical, ...additionalCritical], model.now);
  const tab = CRITICAL_TABS.find((entry) => entry.key === state.aba) ?? CRITICAL_TABS[0];
  const kpiFilter = state.cartao ? KPI_QUEUE_FILTER[state.cartao] ?? null : null;
  const etapa = state.etapa ? ETAPAS.find((entry) => entry.key === state.etapa) ?? null : null;
  const rows = all
    .filter((order) => tab.match(order, model.now))
    .filter((order) => (kpiFilter ? kpiFilter.match(order, model.now) : true))
    .filter((order) => (etapa ? order.status === etapa.key : true));
  const chip = kpiFilter ? kpiFilter.label : etapa ? `Etapa ${etapa.label}` : null;
  const priorityRows = priorityTab ? priorities.filter(({ kind }) => kind === priorityTab.key) : [];
  const cardModel = {
    ...model,
    onState: (next: DashboardViewModel["state"]) => model.onState(
      next.cartao && next.cartao !== state.cartao ? { ...next, bloco: "todas" } : next,
    ),
  };

  let list;
  if (model.summary.status === "loading") list = <SkeletonRows cols={7} rows={4} />;
  else if (model.summary.status === "error")
    list = (
      <div className="apardash-lista-vazia" data-state="error">
        <b>Não foi possível carregar a fila crítica</b>
        <span>
          Tentaremos novamente na próxima atualização —{" "}
          <button type="button" className="pat-link" onClick={model.onRetry}>
            Tentar novamente
          </button>
        </span>
      </div>
    );
  else if (priorityTab) {
    list = (
      <>
        {priorityTab.key === "os_sem_operador" ? <PriorityQueueUniverse model={model} /> : null}
        <BlockTable widths={[138, null, 140, 40]} head={["Tipo", "Item", "Situação", ""]}>
          {priorityRows.length > 0 ? <PriorityQueueRows model={model} items={priorityRows} /> : (
            <tr>
              <td colSpan={4}><BlockEmpty>Nenhum item neste filtro.</BlockEmpty></td>
            </tr>
          )}
        </BlockTable>
      </>
    );
  } else
    list = (
      <>
        {additionalCritical.length > 0 ? (
          <div className="apardash-universo">A fila inclui as OS críticas do painel e as urgentes ou atrasadas na primeira página da lista.</div>
        ) : null}
        <FilterChip label={chip} onClear={() => model.onState({ ...state, cartao: null, etapa: null })} />
        <BlockTable widths={compact ? [76, null, 104, 28] : [76, 96, null, null, 88, 104, 40]} head={compact ? ["Agenda", "OS e cliente", "Situação", ""] : ["Agenda", "OS", "Cliente", "Serviço", "Prioridade", "Situação", ""]}>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={compact ? 4 : 7} style={{ padding: 0 }}>
                <div className="apardash-lista-vazia" data-state="empty">
                  <b>{all.length > 0 ? "Nenhuma OS crítica neste filtro" : "Nenhuma OS crítica no momento"}</b>
                  <span>{all.length > 0 ? "Limpe o filtro ou troque a aba." : "Quando uma OS vencer a agenda ou tiver prioridade alta, ela aparece aqui."}</span>
                </div>
              </td>
            </tr>
          ) : (
            <CriticalRows model={model} orders={rows} mode={compact ? "compacta" : "larga"} wideDetail />
          )}
        </BlockTable>
      </>
    );

  // Quadro sem acesso não aparece; com um a menos, os que ficam dividem a largura da faixa.
  const show = visibleBlocks(model);
  const fill = { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))" };

  const openCount = model.summary.byStatus ? ETAPAS.reduce((sum, entry) => sum + (model.summary.byStatus as DashboardSummaryByStatus)[entry.key], 0) : null;

  return (
    <div data-aparencia="B" className="apardash apardash--b">
      {header}
      {notice}
      <DashStatusStrip model={model} />
      {model.summary.status === "error" ? <SummaryFailure model={model} /> : null}
      <DashKpiGrid model={cardModel} footer={sparkFooter} />
      <RegistryStrip model={cardModel} />
      <KpiPanel model={model} breakdown filterText={`A lista abaixo está filtrada por este indicador (nas ${all.length} OS críticas).`} />

      {model.summary.status === "ready" ? (
        <div className="apardash-b-ana" style={show.volume && show.field ? undefined : fill}>
          <VolumeCard model={model} className="apardash-b-vol" subtitle="Últimos 30 dias · abertas, concluídas e canceladas">
            {volumeBody(model, days, () => (
              <>
                <VolumeBars points={days} selected={dia} onDay={(index) => model.onState({ ...state, dia: index })} />
                {point ? (
                  <div className="apardash-dia" aria-live="polite">
                    <b>{dia === days.length - 1 ? "Hoje" : dayMonthOf(point.date)}</b>
                    <span>
                      <span className="pat-dash-dot" style={{ background: "var(--tela-info)" }} aria-hidden="true" /> {point.created} abertas
                    </span>
                    <span>
                      <span className="pat-dash-dot" style={{ background: "var(--tela-ok-vivo)" }} aria-hidden="true" /> {point.completed} concluídas
                    </span>
                    <span>
                      <span className="pat-dash-dot" style={{ background: "var(--tela-trilho-forte)" }} aria-hidden="true" /> {point.cancelled} canceladas
                    </span>
                    <span className="apardash-dia__dica">· clique num dia</span>
                  </div>
                ) : null}
              </>
            ))}
          </VolumeCard>
          <section className="pat-card">
            <div className="pat-card__head">
              <h2 className="pat-card__title">Carteira ativa por etapa</h2>
            </div>
            <div className="pat-card__subtitle pat-card__subtitle--gap">{openCount === null ? "Situações indisponíveis" : `${openCount} OS em aberto · clique filtra a fila`}</div>
            <Carteira model={model} />
          </section>
          {show.field ? (
            <section className="pat-card">
              <div className="pat-card__head">
                <h2 className="pat-card__title">Campo agora</h2>
              </div>
              <div className="pat-card__subtitle pat-card__subtitle--gap">Situação dos operadores pela última posição</div>
              <CampoAgora model={model} />
            </section>
          ) : null}
        </div>
      ) : null}

      <section className="pat-table apardash-lista">
        <div className="pat-table__topbar">
          <div className="apardash-lista__head">
            <h2 className="pat-card__title">OS que exigem atenção</h2>
            <div className="pat-os-tabs" role="group" aria-label="Filtrar a lista">
              {CRITICAL_TABS.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  className={!priorityTab && entry.key === tab.key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                  aria-pressed={!priorityTab && entry.key === tab.key}
                  onClick={() => model.onState({ ...state, aba: entry.key, bloco: "todas", linha: null })}
                >
                  {entry.label}
                </button>
              ))}
              {priorityTabs.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  className={priorityTab?.key === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                  aria-pressed={priorityTab?.key === key}
                  aria-label={`${label}: ${priorities.filter(({ kind }) => kind === key).length} — filtrar a fila`}
                  onClick={() => model.onState({ ...state, bloco: key, cartao: null, etapa: null, linha: null })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {model.summary.status === "ready" ? <span className="pat-table__count">{priorityTab ? `${priorityRows.length} ${priorityRows.length === 1 ? "item" : "itens"}` : `${rows.length !== all.length ? `${rows.length} de ` : ""}${all.length} OS críticas`}</span> : null}
        </div>
        {list}
      </section>

      {show.dispatches || show.field ? (
        <div className="pat-dash-duo" style={show.dispatches && show.field ? undefined : fill}>
          <DispatchesCard model={model} />
          <FieldCard model={model} filter={state.campo} onClearFilter={() => model.onState({ ...state, campo: null })} />
        </div>
      ) : null}
      <EventsCard model={model} />
    </div>
  );
}
