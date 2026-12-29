import { AlarmClock, AlertTriangle, BellRing, CalendarClock, CheckCircle2, Download, History, Inbox, Info, Search, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatusPill, TablePager } from "../../../../components/patterns";
import { EmptyState, ErrorState } from "../../../../components/ui";
import type { Appearance } from "../../../appearance/appearance.storage";
import {
  daysSince,
  dueLabel,
  formatInstantDate,
  isQueueTarget,
  returnedLetterPresentation,
  STATUS_TONES,
  TARGET_LABELS,
  vehicleLabel,
} from "../notifications.adapter";
import type { LoadStatus, NotificationAnalytics, NotificationsTarget, ToNotifyItem, ToNotifyResult, TrailItem, TrailResult } from "../notifications.types";
import { DeliveryAlert, DeliveryCell } from "./NotificationDispatchPanel";

// B-LEG-M01-08 — "Notificações" (paridade com "Veículos a Notificar" e "Controle de Notificações" do sistema anterior).
// Tela-modelo: a lista padronizada de Ordens de Serviço (`WorkOrdersPage` → `WorkOrdersViewA`): cabeçalho com título e
// subtítulo, blocos clicáveis que filtram a lista (com o filtro visível e removível), linha de UMA altura sem botão que
// abre o detalhe logo abaixo (um por vez), paginação do servidor. Componentes da biblioteca (PageHeader, KpiStatCard,
// DenseTable, StatusPill, TablePager). VIEW PURA: tudo chega pelo modelo; as ações moram na página.
// B-LEG-M08-05b — as 3 aparências aprovadas (`screen-refs/notificacoes-ar-3opcoes.reference.html`), escolhidas por
// usuário: A "Lista de hoje, com os envios no detalhe", B "Painel analítico das cartas", C "Fila de trabalho pelo
// próximo passo". As três recebem o MESMO modelo (trocar de aparência não refaz leitura). Os blocos novos "Aguardando
// retorno" e "Cartas devolvidas" vêm das contagens do servidor (`deliveryCounts`); os painéis que pedem agregado que o
// servidor ainda não tem (resultado das cartas, faixas de espera, série por semana) dizem que o dado falta, sem
// gráfico, taxa nem série inventados.

export type NotificacoesViewModel = {
  readonly status: LoadStatus;
  readonly stale: boolean;
  readonly lastUpdatedAt: Date | null;
  readonly queue: ToNotifyResult;
  readonly trail: TrailResult;
  readonly target: NotificationsTarget | null;
  readonly plate: string;
  readonly page: number;
  readonly pageSize: number;
  readonly openKey: string | null;
  /** A aparência pessoal do usuário (A é a inicial). */
  readonly appearance?: Appearance;
  /** Agregado analítico da B; o servidor ainda não tem (fatia de servidor própria): sempre `null` por ora. */
  readonly analytics?: NotificationAnalytics;
  readonly now?: Date;
  readonly onTarget: (target: NotificationsTarget | null) => void;
  readonly onPlate: (plate: string) => void;
  readonly onPage: (page: number) => void;
  readonly onPageSize: (size: number) => void;
  readonly onToggle: (key: string) => void;
  readonly onRetry: () => void;
  readonly onOpenNextStep: (key: string) => void;
  /** Baixa a lista carregada em planilha (CSV), como o "Exportar" das OS; sem ele, o botão não aparece. */
  readonly onExport?: () => void;
  readonly onSeals?: () => void;
  readonly renderQueueDetail: (item: ToNotifyItem) => ReactNode;
  readonly renderTrailDetail: (item: TrailItem) => ReactNode;
};

export const queueRowKey = (item: ToNotifyItem) => `${item.processId}:${item.kind}`;

const timeFormatter = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

// Tons dos blocos (os mesmos da tela de antes; os novos usam token).
const TONE = {
  red: { fg: "var(--tela-perigo-marca)", bg: "var(--tela-perigo-fundo)" },
  amber: { fg: "var(--tela-aviso)", bg: "var(--tela-aviso-fundo-2)" },
  blue: { fg: "var(--tela-info)", bg: "var(--tela-info-fundo)" },
  green: { fg: "var(--tela-ok)", bg: "var(--tela-ok-fundo-2)" },
  navy: { fg: "var(--tela-info-forte)", bg: "var(--color-neutral-50)" },
  orange: { fg: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
} as const;

function PlateCell({ plate }: { readonly plate: string | null }) {
  return plate ? <strong>{plate}</strong> : <span className="pat-cell-muted">sem placa</span>;
}

function QueueSituation({ item }: { readonly item: ToNotifyItem }) {
  if (item.notificationStatus === "FAILED") return <StatusPill sm label="Falha" bg={STATUS_TONES.FAILED.bg} fg={STATUS_TONES.FAILED.fg} />;
  if (item.overdue) return <StatusPill sm label="Vencida" bg={TONE.red.bg} fg={TONE.red.fg} />;
  return <StatusPill sm label="A vencer" bg={TONE.blue.bg} fg={TONE.navy.fg} />;
}

function ShortDue({ item }: { readonly item: ToNotifyItem }) {
  const tone = item.daysToDue <= 0 ? "nt-due--late" : item.daysToDue <= 7 ? "nt-due--soon" : "nt-due--later";
  const amount = Math.abs(item.daysToDue);
  const relative = item.daysToDue === 0 ? "venceu hoje" : item.daysToDue < 0 ? `há ${amount} ${amount === 1 ? "dia" : "dias"}` : `em ${amount} ${amount === 1 ? "dia" : "dias"}`;
  return <span className="nt-due"><span>{formatInstantDate(item.dueAt)}</span> · <strong className={tone}>{relative}</strong></span>;
}

export function NotificationAnomalyNotice({ item }: { readonly item: ToNotifyItem | TrailItem }) {
  // B-LEG-M08-05b — com envio registrado, o aviso vem do RESULTADO registrado (painel de envios); a leitura do texto do
  // fundamento fica só para a notificação sem envio.
  if ("delivery" in item && item.delivery.dispatchCount > 0) return null;
  const returned = returnedLetterPresentation(item);
  if (!returned) return null;
  return (
    <aside className="nt-anomaly" role="status">
      <strong>Carta devolvida · {returned.plate}</strong>
      <span>{returned.reason}</span>
      <span>{returned.guidance}</span>
    </aside>
  );
}

// ── peças compartilhadas pelas 3 aparências ────────────────────────────────────────────────────────────────
type Shared = {
  readonly model: NotificacoesViewModel;
  readonly onQueue: boolean;
  readonly total: number;
  readonly first: number;
  readonly last: number;
  readonly now: Date;
  readonly press: (target: NotificationsTarget) => void;
};

function Header({ model }: { readonly model: NotificacoesViewModel }) {
  const forbidden = model.status === "forbidden";
  const total = isQueueTarget(model.target) ? model.queue.total : model.trail.total;
  const exportReason =
    model.status === "loading" ? "Aguarde: a lista ainda está carregando." : model.status === "error" ? "Nada para exportar: a lista não carregou." : total === 0 ? "Nenhuma notificação na lista para exportar." : null;
  return (
    <PageHeader
      kicker="PÁTIOS"
      title="Notificações ao proprietário"
      subtitle="Prazos de notificação, as cartas enviadas com AR e o retorno de cada uma."
      actions={
        forbidden ? undefined : (
          <>
            <div className="pat-header-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" value={model.plate} onChange={(event) => model.onPlate(event.target.value)} placeholder="Buscar pela placa" aria-label="Buscar pela placa" />
            </div>
            {model.onSeals ? (
              <button type="button" className="pat-btn" onClick={model.onSeals}>Selos de autoridade</button>
            ) : null}
            {model.onExport ? (
              <button
                type="button"
                className="pat-btn"
                disabled={exportReason !== null}
                title={exportReason ?? `Baixar a lista da tela em planilha (CSV).${model.stale ? " Atenção: a última atualização falhou; os dados podem estar desatualizados." : ""}`}
                onClick={model.onExport}
              >
                <Download size={14} aria-hidden="true" />
                Exportar
              </button>
            ) : null}
          </>
        )
      }
    />
  );
}

function Stale({ model }: { readonly model: NotificacoesViewModel }) {
  if (!model.stale) return null;
  return <StaleDataBanner lastUpdatedAt={model.lastUpdatedAt ? model.lastUpdatedAt.toISOString() : null} onRetry={model.onRetry} />;
}

type KpiSpec = { readonly target: NotificationsTarget; readonly icon: LucideIcon; readonly tone: { readonly fg: string; readonly bg: string }; readonly label: string; readonly hint: string; readonly value: number };

function kpiSpecs(model: NotificacoesViewModel): readonly KpiSpec[] {
  return [
    { target: "vencidas", icon: AlarmClock, tone: TONE.red, label: "Prazo vencido", hint: "a notificar, prazo já passou", value: model.queue.counts.overdue },
    { target: "vencem-7-dias", icon: CalendarClock, tone: TONE.amber, label: "Vencem em 7 dias", hint: "prazo nos próximos 7 dias", value: model.queue.counts.dueSoon },
    { target: "a-notificar", icon: BellRing, tone: TONE.blue, label: "A notificar", hint: "todos os prazos em aberto", value: model.queue.counts.all },
    { target: "emitidas", icon: CheckCircle2, tone: TONE.green, label: "Emitidas", hint: "registradas na trilha", value: model.trail.counts.ISSUED },
    { target: "aguardando-retorno", icon: History, tone: TONE.navy, label: "Aguardando retorno", hint: "carta enviada, AR sem retorno", value: model.trail.deliveryCounts.awaitingReturn },
    { target: "cartas-devolvidas", icon: Inbox, tone: TONE.orange, label: "Cartas devolvidas", hint: "último AR voltou sem entrega", value: model.trail.deliveryCounts.returnedUndelivered },
  ];
}

function Kpis({ shared }: { readonly shared: Shared }) {
  const { model, press } = shared;
  return (
    <div className="pat-kpi-row pat-kpi-row--6" aria-busy={model.status === "loading" ? true : undefined}>
      {kpiSpecs(model).map((spec) => (
        <KpiStatCard
          key={spec.target}
          icon={spec.icon}
          iconColor={spec.tone.fg}
          iconBg={spec.tone.bg}
          border={spec.target === "vencidas" && spec.value > 0 ? "var(--tela-perigo-borda-2)" : undefined}
          value={spec.value}
          label={spec.label}
          hint={spec.hint}
          pressed={model.target === spec.target}
          onClick={() => press(spec.target)}
          ariaLabel={`${spec.label}: ${spec.value} — ${spec.target === "a-notificar" ? "ver a lista" : "filtrar a lista"}`}
        />
      ))}
    </div>
  );
}

function weekBars(model: NotificacoesViewModel) {
  return [
    ["vencidas", "Vencidos", model.queue.counts.overdue],
    ["vencem-7-dias", "Até 7 dias", model.queue.counts.dueSoon],
    ["vencem-8-14", "8 a 14 dias", model.queue.counts.due8To14],
    ["vencem-15-21", "15 a 21 dias", model.queue.counts.due15To21],
    ["vencem-depois-21", "Mais de 21 dias", model.queue.counts.dueAfter21],
  ] as const;
}

function Weeks({ shared }: { readonly shared: Shared }) {
  const { model, press } = shared;
  const chart = weekBars(model);
  const chartMax = Math.max(1, ...chart.map((entry) => entry[2]));
  return (
    <section className="nt-weeks" aria-labelledby="nt-weeks-title">
      <div className="nt-weeks__head"><h2 id="nt-weeks-title">Prazos nas próximas semanas</h2><span>clique numa barra para filtrar a lista</span></div>
      <div className="nt-weeks__bars">
        {chart.map(([target, label, value]) => (
          <button key={target} type="button" aria-pressed={model.target === target} aria-label={`${label}: ${value} — filtrar a lista`} onClick={() => press(target)}>
            <span>{label}</span><i><b style={{ width: `${Math.max(2, Math.round((value / chartMax) * 100))}%` }} /></i><strong>{value}</strong>
          </button>
        ))}
      </div>
    </section>
  );
}

/** O painel cujo agregado o servidor ainda não conta: nada desenhado, o motivo escrito. */
function AnalyticsUnavailable({ what }: { readonly what: string }) {
  return (
    <div className="nt-an-vazio" data-analitico="indisponivel">
      <Info size={16} aria-hidden="true" />
      <strong>Dados analíticos ainda não disponíveis</strong>
      <span>{what}</span>
    </div>
  );
}

function SituationFilter({ shared }: { readonly shared: Shared }) {
  const { model } = shared;
  const counts = model.trail.counts;
  const options: readonly (readonly [NotificationsTarget, string, number])[] = [
    ["registradas", "Todas", counts.DUE + counts.ISSUED + counts.WAIVED + counts.FAILED],
    ["emitidas", "Emitidas", counts.ISSUED],
    ["dispensadas", "Dispensadas", counts.WAIVED],
    ["falharam", "Falharam", counts.FAILED],
  ];
  const current = model.target ?? "registradas";
  return (
    <div className="nt-sub">
      Situação
      <div className="nt-seg" role="group" aria-label="Situação da notificação">
        {options.map(([target, label, value]) => (
          <button key={target} type="button" aria-pressed={current === target} onClick={() => model.onTarget(target)}>
            {label}
            <span className="nt-seg__n">{value}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function queueColumns(): readonly DenseColumn<ToNotifyItem>[] {
  return [
    { key: "placa", header: "PLACA", width: 110, render: (item) => <PlateCell plate={item.plate} /> },
    { key: "veiculo", header: "VEÍCULO", render: (item) => vehicleLabel(item) },
    { key: "tipo", header: "NOTIFICAÇÃO", width: "26%", render: (item) => item.kindLabel },
    { key: "entrada", header: "ENTRADA", width: 104, tabular: true, render: (item) => formatInstantDate(item.enteredAt) },
    { key: "prazo", header: "PRAZO", width: 150, tabular: true, render: (item) => <ShortDue item={item} /> },
    { key: "situacao", header: "SITUAÇÃO", width: 104, render: (item) => <QueueSituation item={item} /> },
  ];
}

function trailColumns(now: Date): readonly DenseColumn<TrailItem>[] {
  return [
    { key: "alerta", header: "", width: 30, render: (item) => <DeliveryAlert delivery={item.delivery} now={now} /> },
    { key: "placa", header: "PLACA", width: 92, render: (item) => <PlateCell plate={item.vehicle.plate} /> },
    { key: "veiculo", header: "VEÍCULO", width: 170, render: (item) => vehicleLabel(item.vehicle) },
    { key: "tipo", header: "NOTIFICAÇÃO", render: (item) => item.kindLabel },
    { key: "emissao", header: "EMISSÃO", width: 96, tabular: true, render: (item) => formatInstantDate(item.issuedAt) },
    { key: "canal", header: "CANAL", width: 86, render: (item) => item.channelLabel ?? <span className="pat-cell-muted">—</span> },
    { key: "envios", header: "ENVIOS", width: 70, tabular: true, render: (item) => <strong>{item.delivery.dispatchCount}</strong> },
    { key: "retorno", header: "ÚLTIMO RETORNO", width: 180, render: (item) => <DeliveryCell delivery={item.delivery} issued={item.status === "ISSUED"} channel={item.channel} now={now} /> },
    {
      key: "situacao",
      header: "SITUAÇÃO",
      width: 104,
      render: (item) => <StatusPill sm label={item.statusLabel} bg={STATUS_TONES[item.status].bg} fg={STATUS_TONES[item.status].fg} />,
    },
  ];
}

function queueTitle(item: ToNotifyItem, key: string): string | undefined {
  return key === "veiculo" ? vehicleLabel(item) : key === "tipo" ? item.kindLabel : key === "prazo" ? `${formatInstantDate(item.dueAt)} · ${dueLabel(item)}` : undefined;
}

function trailTitle(item: TrailItem, key: string): string | undefined {
  return key === "veiculo" ? vehicleLabel(item.vehicle) : key === "tipo" ? item.kindLabel : key === "emissao" ? formatInstantDate(item.issuedAt) : undefined;
}

function ListState({ shared }: { readonly shared: Shared }): ReactNode | null {
  const { model, onQueue, total } = shared;
  if (model.status === "forbidden") return <EmptyState title="Acesso não permitido" detail="O seu perfil não tem permissão para ver as notificações do pátio. Fale com o administrador da organização." />;
  if (model.status === "error")
    return (
      <div className="pat-table__empty" role="alert">
        <ErrorState title="Não foi possível carregar as notificações" detail="Verifique a conexão e tente novamente. Se o problema continuar, avise o suporte da organização." />
        <button type="button" className="pat-btn" onClick={model.onRetry}>
          Tentar novamente
        </button>
      </div>
    );
  if (model.status === "loading")
    return (
      <div aria-busy="true" className="nt-skel">
        {Array.from({ length: 6 }).map((_, index) => (
          <div key={index} className="pat-skel" style={{ height: 14, margin: "12px 0", width: index % 2 ? "70%" : "92%" }} />
        ))}
        <span className="nt-sr" role="status">
          Carregando as notificações…
        </span>
      </div>
    );
  if (total === 0)
    return (
      <EmptyState
        title={model.plate.trim() ? "Nenhum veículo com essa placa" : model.target && model.target !== "a-notificar" && model.target !== "registradas" ? "Nenhuma notificação com este filtro" : onQueue ? "Nenhum prazo de notificação em aberto" : "Nenhuma notificação registrada"}
        detail={onQueue ? "Os prazos aparecem aqui quando um veículo entra no pátio sob perfil normativo público." : "Emissões, envios com AR, retornos e dispensas aparecem aqui."}
      />
    );
  return null;
}

function Tabs({ shared, labels }: { readonly shared: Shared; readonly labels: readonly [string, string] }) {
  const { model, onQueue, total, first, last } = shared;
  return (
    <div className="pat-table__topbar">
      <div className="pat-os-tabs" role="tablist" aria-label="Listas de notificação">
        <button type="button" role="tab" aria-selected={onQueue} className={onQueue ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => model.onTarget(null)}>
          {labels[0]}
          <span className="nt-tabn">{model.queue.counts.all}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!onQueue}
          className={!onQueue ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
          onClick={() => model.onTarget(onQueue ? "registradas" : model.target)}
        >
          {labels[1]}
          <span className="nt-tabn">{onQueue ? model.trail.total : model.trail.counts.DUE + model.trail.counts.ISSUED + model.trail.counts.WAIVED + model.trail.counts.FAILED}</span>
        </button>
      </div>
      <span className="pat-table__count">{total === 0 ? "0 itens" : `${first}–${last} de ${total}`}</span>
    </div>
  );
}

function QueueExtras({ shared }: { readonly shared: Shared }) {
  const { model, onQueue } = shared;
  if (!onQueue || model.status !== "ready") return null;
  const returnedLetters = model.queue.items.filter((item) => returnedLetterPresentation(item) !== null);
  const returnedNextStep = returnedLetters[0];
  const nextStep = returnedNextStep ?? model.queue.items.find((item) => item.notificationStatus === "DUE" && item.overdue);
  const delayed = model.queue.items.filter((item) => item.daysToDue < -3);
  return (
    <>
      {model.queue.lastAutomaticRefreshAt && model.queue.nextAutomaticRefreshAt ? (
        <div className="nt-toolbar">
          <span className="nt-refresh">Fila atualizada sozinha às {timeFormatter.format(new Date(model.queue.lastAutomaticRefreshAt))} · a próxima até {timeFormatter.format(new Date(model.queue.nextAutomaticRefreshAt))}</span>
        </div>
      ) : null}
      <p className="nt-memory">Seus filtros e a aba ficam guardados: ao voltar, a tela abre como você deixou.</p>
      {nextStep ? (
        <div className="nt-next" role="status"><span><strong>Próximo passo:</strong> {returnedNextStep ? `preparar edital complementar para ${nextStep.plate ?? "veículo sem placa"} após carta devolvida.` : `registrar a notificação de ${nextStep.plate ?? "veículo sem placa"}, ${dueLabel(nextStep).toLowerCase()}.`}</span><button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onOpenNextStep(queueRowKey(nextStep))}>Abrir</button></div>
      ) : null}
      {returnedLetters.length > 0 || model.trail.counts.FAILED > 0 || delayed.length > 0 ? (
        <div className="nt-outliers"><strong>Fora do normal</strong>{returnedLetters.map((item) => <button type="button" className="nt-outlier-chip" key={`returned:${queueRowKey(item)}`} onClick={() => model.onOpenNextStep(queueRowKey(item))}>Carta devolvida · {item.plate ?? "veículo sem placa"} · edital complementar</button>)}{model.trail.counts.FAILED > 0 && returnedLetters.length === 0 ? <span>{model.trail.counts.FAILED} notificação com falha</span> : null}{delayed.map((item) => <button type="button" className="nt-outlier-chip" key={`delayed:${queueRowKey(item)}`} onClick={() => model.onOpenNextStep(queueRowKey(item))}>{item.plate ?? "veículo sem placa"} · {dueLabel(item).toLowerCase()}</button>)}</div>
      ) : null}
    </>
  );
}

function FilterChip({ shared }: { readonly shared: Shared }) {
  const { model } = shared;
  if (!model.target || model.target === "a-notificar" || model.target === "registradas") return null;
  return (
    <div className="pat-filtro-chip-bar">
      <span className="pat-filtro-chip" data-filtro-ativo>
        {`Filtro: ${TARGET_LABELS[model.target]}`}
        <button type="button" onClick={() => model.onTarget(isQueueTarget(model.target) ? null : "registradas")} aria-label={`Remover o filtro ${TARGET_LABELS[model.target]}`} title="Limpar filtro">
          ✕
        </button>
      </span>
    </div>
  );
}

function Legend() {
  return (
    <div className="nt-legenda">
      <AlertTriangle size={13} aria-hidden="true" />
      carta devolvida ou AR sem retorno há mais de 20 dias · passe o mouse no triângulo para ler o motivo
    </div>
  );
}

function Pager({ shared }: { readonly shared: Shared }) {
  const { model, total, first, last } = shared;
  if (total === 0 || !(model.status === "ready" || model.stale)) return null;
  return (
    <TablePager
      pageSize={model.pageSize}
      onPageSize={model.onPageSize}
      pageSizeOptions={[25, 50, 100]}
      rangeLabel={`${first}–${last} de ${total}`}
      onPrev={() => model.onPage(model.page - 1)}
      onNext={() => model.onPage(model.page + 1)}
      canPrev={model.page > 1}
      canNext={last < total}
    />
  );
}

function Rows({ shared }: { readonly shared: Shared }) {
  const { model, onQueue, now } = shared;
  const state = ListState({ shared });
  if (state) return <>{state}</>;
  return onQueue ? (
    <DenseTable
      columns={queueColumns()}
      rows={model.queue.items}
      keyForRow={queueRowKey}
      sort={null}
      onSort={() => undefined}
      onRowClick={(item) => model.onToggle(queueRowKey(item))}
      expandedKey={model.openKey}
      renderDetail={model.renderQueueDetail}
      cellTitle={queueTitle}
    />
  ) : (
    <DenseTable
      columns={trailColumns(now)}
      rows={model.trail.items}
      keyForRow={(item) => item.id}
      sort={null}
      onSort={() => undefined}
      onRowClick={(item) => model.onToggle(item.id)}
      expandedKey={model.openKey}
      renderDetail={model.renderTrailDetail}
      cellTitle={trailTitle}
    />
  );
}

function ListCard({ shared, withSituation }: { readonly shared: Shared; readonly withSituation: boolean }) {
  const { model, onQueue } = shared;
  const situationTarget = model.target === null || model.target === "registradas" || model.target === "emitidas" || model.target === "dispensadas" || model.target === "falharam";
  return (
    <div className="pat-table">
      <Tabs shared={shared} labels={["Veículos a notificar", "Notificações registradas"]} />
      {withSituation && !onQueue && situationTarget && model.status !== "forbidden" ? <SituationFilter shared={shared} /> : null}
      <QueueExtras shared={shared} />
      <FilterChip shared={shared} />
      <Rows shared={shared} />
      {!onQueue && model.status === "ready" && shared.total > 0 ? <Legend /> : null}
      <Pager shared={shared} />
    </div>
  );
}

// ── A — Lista de hoje, com os envios no detalhe ────────────────────────────────────────────────────────────
function ViewA({ shared }: { readonly shared: Shared }) {
  const { model, onQueue } = shared;
  return (
    <div className="aparos aparos--a nt-tela" data-aparencia="A">
      <Header model={model} />
      <Stale model={model} />
      {model.status === "forbidden" ? null : <Kpis shared={shared} />}
      {model.status === "forbidden" || !onQueue ? null : <Weeks shared={shared} />}
      <ListCard shared={shared} withSituation />
    </div>
  );
}

// ── B — Painel analítico das cartas ────────────────────────────────────────────────────────────────────────
function ViewB({ shared, hasAnalyticCounts }: { readonly shared: Shared; readonly hasAnalyticCounts: boolean }) {
  const { model, press } = shared;
  const chart = weekBars(model);
  const chartMax = Math.max(1, ...chart.map((entry) => entry[2]));
  return (
    <div className="aparos nt-tela" data-aparencia="B">
      <Header model={model} />
      <Stale model={model} />
      {model.status === "forbidden" ? null : (
        <>
          <Kpis shared={shared} />
          <div className="nt-analitico">
            <section className="nt-an-card" aria-labelledby="nt-an-semanas">
              <h2 id="nt-an-semanas" className="nt-an-card__t">
                Prazos nas próximas semanas <small>a notificar</small>
              </h2>
              <div className="nt-colunas" role="group" aria-label="Prazos de notificação nas próximas semanas">
                {chart.map(([target, label, value]) => (
                  <button key={target} type="button" className="nt-coluna" aria-pressed={model.target === target} aria-label={`${label}: ${value} prazos. Filtrar a lista`} onClick={() => press(target)}>
                    <strong>{value}</strong>
                    <i>
                      <b className={`nt-coluna__barra nt-coluna__barra--${target}`} style={{ height: `${Math.max(4, Math.round((value / chartMax) * 100))}%` }} />
                    </i>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </section>
            <section className="nt-an-card" aria-labelledby="nt-an-resultado">
              <h2 id="nt-an-resultado" className="nt-an-card__t">
                Resultado das cartas <small>último retorno de cada uma</small>
              </h2>
              {hasAnalyticCounts ? null : <AnalyticsUnavailable what="A contagem por resultado no universo da organização ainda não existe no servidor; contar só a página daria número parcial." />}
            </section>
            <section className="nt-an-card" aria-labelledby="nt-an-espera">
              <h2 id="nt-an-espera" className="nt-an-card__t">
                Aguardando retorno <small>dias desde o envio</small>
              </h2>
              {hasAnalyticCounts ? null : <AnalyticsUnavailable what="As faixas de dias desde o envio (0–7, 8–14, 15–20, 21 ou mais) ainda não são contadas no servidor. O total aguardando está no bloco acima." />}
            </section>
          </div>
        </>
      )}
      <ListCard shared={shared} withSituation={false} />
    </div>
  );
}

// ── C — Fila de trabalho pelo próximo passo ────────────────────────────────────────────────────────────────
type Group = { readonly key: string; readonly title: string; readonly tone: string };
const QUEUE_GROUPS: readonly Group[] = [
  { key: "agora", title: "Notificar agora · prazo vencido", tone: "late" },
  { key: "semana", title: "Vencem em 7 dias", tone: "attention" },
  { key: "depois", title: "Mais adiante", tone: "later" },
];
const TRAIL_GROUPS: readonly Group[] = [
  { key: "atrasado", title: "AR sem retorno há mais de 20 dias", tone: "late" },
  { key: "devolvida", title: "Carta devolvida · corrigir endereço, reenviar ou edital", tone: "attention" },
  { key: "aguardando", title: "Aguardando retorno", tone: "info" },
  { key: "outras", title: "Demais notificações", tone: "later" },
];

function queueGroup(item: ToNotifyItem): string {
  return item.daysToDue < 0 || item.overdue ? "agora" : item.daysToDue <= 7 ? "semana" : "depois";
}

function trailGroup(item: TrailItem, now: Date): string {
  if (item.delivery.openDispatches > 0) {
    const days = daysSince(item.delivery.lastSentAt, now);
    return days !== null && days > 20 ? "atrasado" : "aguardando";
  }
  return item.delivery.returnedUndelivered ? "devolvida" : "outras";
}

function GroupedRows({ shared }: { readonly shared: Shared }) {
  const { model, onQueue, now } = shared;
  const state = ListState({ shared });
  if (state) return <>{state}</>;
  if (onQueue) {
    return (
      <>
        {QUEUE_GROUPS.map((group) => {
          const rows = model.queue.items.filter((item) => queueGroup(item) === group.key);
          if (rows.length === 0) return null;
          return (
            <div key={group.key} className="nt-grupo">
              <h3 className={`nt-grupo__t nt-grupo__t--${group.tone}`}>
                {group.title} <span>{rows.length} nesta página</span>
              </h3>
              <DenseTable columns={queueColumns()} rows={rows} keyForRow={queueRowKey} sort={null} onSort={() => undefined} onRowClick={(item) => model.onToggle(queueRowKey(item))} expandedKey={model.openKey} renderDetail={model.renderQueueDetail} cellTitle={queueTitle} />
            </div>
          );
        })}
      </>
    );
  }
  return (
    <>
      {TRAIL_GROUPS.map((group) => {
        const rows = model.trail.items.filter((item) => trailGroup(item, now) === group.key);
        if (rows.length === 0) return null;
        return (
          <div key={group.key} className="nt-grupo">
            <h3 className={`nt-grupo__t nt-grupo__t--${group.tone}`}>
              {group.title} <span>{rows.length} nesta página</span>
            </h3>
            <DenseTable columns={trailColumns(now)} rows={rows} keyForRow={(item) => item.id} sort={null} onSort={() => undefined} onRowClick={(item) => model.onToggle(item.id)} expandedKey={model.openKey} renderDetail={model.renderTrailDetail} cellTitle={trailTitle} />
          </div>
        );
      })}
    </>
  );
}

function ViewC({ shared, hasAnalyticCounts }: { readonly shared: Shared; readonly hasAnalyticCounts: boolean }) {
  const { model, press, onQueue } = shared;
  const blocks: readonly { readonly target: NotificationsTarget; readonly icon: LucideIcon; readonly tone: { readonly fg: string; readonly bg: string }; readonly action: string; readonly hint: string; readonly value: number }[] = [
    { target: "vencidas", icon: AlarmClock, tone: TONE.red, action: "Notificar agora", hint: "prazo vencido", value: model.queue.counts.overdue },
    { target: "aguardando-retorno", icon: History, tone: TONE.navy, action: "Registrar retorno", hint: "carta enviada, AR sem retorno", value: model.trail.deliveryCounts.awaitingReturn },
    { target: "cartas-devolvidas", icon: Inbox, tone: TONE.orange, action: "Reenviar ou publicar edital", hint: "carta devolvida", value: model.trail.deliveryCounts.returnedUndelivered },
    { target: "vencem-7-dias", icon: CalendarClock, tone: TONE.amber, action: "Vencem em 7 dias", hint: "prazo nos próximos 7 dias", value: model.queue.counts.dueSoon },
  ];
  return (
    <div className="aparos nt-tela" data-aparencia="C">
      <Header model={model} />
      <Stale model={model} />
      {model.status === "forbidden" ? null : (
        <div className="nt-blocos" aria-busy={model.status === "loading" ? true : undefined}>
          {blocks.map((block) => {
            const Icon = block.icon;
            return (
              <button key={block.target} type="button" className="nt-bloco" aria-pressed={model.target === block.target} aria-label={`${block.action}: ${block.value} — filtrar a lista`} onClick={() => press(block.target)}>
                <span className="pat-kpi__tile" style={{ background: block.tone.bg, color: block.tone.fg }} aria-hidden="true">
                  <Icon size={16} />
                </span>
                <span className="nt-bloco__t">
                  <strong>{block.value}</strong>
                  <span>{block.action}</span>
                  <small>{block.hint}</small>
                </span>
              </button>
            );
          })}
        </div>
      )}
      <div className="nt-mesa">
        <div className="pat-table">
          <Tabs shared={shared} labels={["Veículos a notificar", "Notificações registradas"]} />
          <QueueExtras shared={shared} />
          <FilterChip shared={shared} />
          <GroupedRows shared={shared} />
          {!onQueue && model.status === "ready" && shared.total > 0 ? <Legend /> : null}
          <Pager shared={shared} />
        </div>
        {model.status === "forbidden" ? null : (
          <aside className="nt-lado" aria-label="Saúde das cartas">
            <section className="nt-an-card" aria-labelledby="nt-c-resultado">
              <h2 id="nt-c-resultado" className="nt-an-card__t">
                Resultado das cartas <small>90 dias</small>
              </h2>
              {hasAnalyticCounts ? null : <AnalyticsUnavailable what="A contagem por resultado ainda não existe no servidor." />}
            </section>
            <section className="nt-an-card" aria-labelledby="nt-c-semanas">
              <h2 id="nt-c-semanas" className="nt-an-card__t">
                Envios e retornos <small>por semana</small>
              </h2>
              {hasAnalyticCounts ? null : <AnalyticsUnavailable what="A série de envios e retornos por semana ainda não existe no servidor." />}
            </section>
          </aside>
        )}
      </div>
    </div>
  );
}

export function NotificacoesView(model: NotificacoesViewModel) {
  const onQueue = isQueueTarget(model.target);
  const total = onQueue ? model.queue.total : model.trail.total;
  const first = total === 0 ? 0 : (model.page - 1) * model.pageSize + 1;
  const last = Math.min(model.page * model.pageSize, total);
  const press = (target: NotificationsTarget) => model.onTarget(model.target === target ? null : target);
  const shared: Shared = { model, onQueue, total, first, last, now: model.now ?? new Date(), press };
  const analytics = model.analytics ?? null;
  const hasAnalyticCounts = analytics !== null;
  if (model.appearance === "B") return <ViewB shared={shared} hasAnalyticCounts={hasAnalyticCounts} />;
  if (model.appearance === "C") return <ViewC shared={shared} hasAnalyticCounts={hasAnalyticCounts} />;
  return <ViewA shared={shared} />;
}

export function DossieLink({ processId }: { readonly processId: string }) {
  return (
    <Link className="pat-btn" to={`/patios/processos/${processId}`}>
      Abrir dossiê
    </Link>
  );
}
