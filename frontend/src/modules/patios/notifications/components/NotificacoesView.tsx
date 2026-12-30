import { AlarmClock, AlertTriangle, BellRing, CalendarClock, CheckCircle2, Download, History, Inbox, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { useCompactOperationalTable } from "../../../../hooks/useCompactOperationalTable";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../../components/patterns";
import { SingleDesignNotice } from "../../../appearance/SingleDesignNotice";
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
import type { LoadStatus, NotificationsTarget, ToNotifyItem, ToNotifyResult, TrailItem, TrailResult } from "../notifications.types";
import { DeliveryAlert, DeliveryCell } from "./NotificationDispatchPanel";

// B-LEG-M01-08 — "Notificações" (paridade com "Veículos a Notificar" e "Controle de Notificações" do sistema anterior).
// Tela-modelo: a lista padronizada de Ordens de Serviço (`WorkOrdersPage` → `WorkOrdersViewA`): cabeçalho com título e
// subtítulo, blocos clicáveis que filtram a lista (com o filtro visível e removível), linha de UMA altura sem botão que
// abre o detalhe logo abaixo (um por vez), paginação do servidor. Componentes da biblioteca (PageHeader, KpiStatCard,
// DenseTable, StatusPill, TablePager). VIEW PURA: tudo chega pelo modelo; as ações moram na página.
// B-CONFIGURACOES-USUARIO (F7) — um desenho só ("Lista de hoje, com os envios no detalhe"; referência
// `screen-refs/notificacoes-ar-3opcoes.reference.html`, opção A). Os blocos "Aguardando retorno" e "Cartas devolvidas"
// vêm das contagens do servidor (`deliveryCounts`).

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
    <>
    <div className="pat-kpi-row pat-kpi-row--4" aria-busy={model.status === "loading" ? true : undefined}>
      {kpiSpecs(model).slice(0, 4).map((spec) => (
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
    <div className="pat-ab-detail-actions ondas-recortes" aria-label="Retorno das cartas">
      {kpiSpecs(model).slice(4).map((spec) => <button key={spec.target} type="button" className="pat-btn" aria-pressed={model.target === spec.target} aria-label={`${spec.label}: ${spec.value} — filtrar a lista`} onClick={() => press(spec.target)}>{spec.label}: {spec.value}</button>)}
    </div>
    </>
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

function queueColumns(compact: boolean): readonly DenseColumn<ToNotifyItem>[] {
  const columns: readonly DenseColumn<ToNotifyItem>[] = [
    { key: "placa", header: "PLACA", width: 110, render: (item) => <PlateCell plate={item.plate} /> },
    { key: "veiculo", header: "VEÍCULO", render: (item) => vehicleLabel(item) },
    { key: "tipo", header: "NOTIFICAÇÃO", width: "26%", render: (item) => item.kindLabel },
    { key: "entrada", header: "ENTRADA", width: 104, tabular: true, render: (item) => formatInstantDate(item.enteredAt) },
    { key: "prazo", header: "PRAZO", width: 150, tabular: true, render: (item) => <ShortDue item={item} /> },
    { key: "situacao", header: "SITUAÇÃO", width: 104, render: (item) => <QueueSituation item={item} /> },
  ];
  if (!compact) return columns;
  const widths: Record<string, string> = { placa: "22%", tipo: "28%", prazo: "28%", situacao: "22%" };
  return columns.filter((column) => column.key in widths).map((column) => ({ ...column, width: widths[column.key] }));
}

function trailColumns(now: Date, compact: boolean): readonly DenseColumn<TrailItem>[] {
  const columns: readonly DenseColumn<TrailItem>[] = [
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
  if (!compact) return columns;
  const widths: Record<string, string> = { placa: "22%", tipo: "28%", retorno: "28%", situacao: "22%" };
  return columns.filter((column) => column.key in widths).map((column) => ({ ...column, width: widths[column.key], ...(column.key === "retorno" ? { header: "RETORNO" } : {}), ...(column.key === "placa" ? { render: (item: TrailItem) => <span className="nt-placa-compacta"><DeliveryAlert delivery={item.delivery} now={now} /><PlateCell plate={item.vehicle.plate} /></span> } : {}) }));
}

function queueTitle(item: ToNotifyItem, key: string): string | undefined {
  return key === "veiculo" ? vehicleLabel(item) : key === "tipo" ? item.kindLabel : key === "prazo" ? `${formatInstantDate(item.dueAt)} · ${dueLabel(item)}` : undefined;
}

function trailTitle(item: TrailItem, key: string): string | undefined {
  return key === "veiculo" ? vehicleLabel(item.vehicle) : key === "tipo" ? item.kindLabel : key === "emissao" ? formatInstantDate(item.issuedAt) : undefined;
}

function ListState({ shared }: { readonly shared: Shared }): ReactNode | null {
  const { model, onQueue, total } = shared;
  if (model.status === "forbidden") return <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não tem permissão para ver as notificações do pátio. Fale com o administrador da organização." />;
  if (model.status === "error")
    return (
      <StatePanel tone="error" title="Não foi possível carregar as notificações" detail="Verifique a conexão e tente novamente. Se o problema continuar, avise o suporte da organização." actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />} />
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
      <StatePanel tone="empty"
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

function TargetFilter({ shared }: { readonly shared: Shared }) {
  const { model } = shared;
  if (!model.target || model.target === "a-notificar" || model.target === "registradas") return null;
  return <FilterChip label={TARGET_LABELS[model.target]} clearLabel={`Remover o filtro ${TARGET_LABELS[model.target]}`} onClear={() => model.onTarget(isQueueTarget(model.target) ? null : "registradas")} />;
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
  const compact = useCompactOperationalTable();
  const { model, onQueue, now } = shared;
  const state = ListState({ shared });
  if (state) return <>{state}</>;
  return onQueue ? (
    <DenseTable
      columns={queueColumns(compact)}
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
      columns={trailColumns(now, compact)}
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

function ListCard({ shared }: { readonly shared: Shared }) {
  const { model, onQueue } = shared;
  const situationTarget = model.target === null || model.target === "registradas" || model.target === "emitidas" || model.target === "dispensadas" || model.target === "falharam";
  return (
    <div className="pat-table">
      <Tabs shared={shared} labels={["Veículos a notificar", "Notificações registradas"]} />
      {!onQueue && situationTarget && model.status !== "forbidden" ? <SituationFilter shared={shared} /> : null}
      <QueueExtras shared={shared} />
      <TargetFilter shared={shared} />
      <FilterChip label={model.plate ? `Placa ${model.plate}` : null} onClear={() => model.onPlate("")} />
      <Rows shared={shared} />
      {!onQueue && model.status === "ready" && shared.total > 0 ? <Legend /> : null}
      <Pager shared={shared} />
    </div>
  );
}

// ── o desenho (lista de hoje, com os envios no detalhe) ────────────────────────────────────────────────────
function ViewA({ shared }: { readonly shared: Shared }) {
  const { model, onQueue } = shared;
  return (
    <div className="aparos aparos--a nt-tela" data-aparencia="A">
      <Header model={model} />
      <SingleDesignNotice screenKey="notificacoes-ar" />
      <Stale model={model} />
      {model.status === "forbidden" ? null : <Kpis shared={shared} />}
      {model.status === "forbidden" || !onQueue ? null : <Weeks shared={shared} />}
      <ListCard shared={shared} />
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
  return <ViewA shared={shared} />;
}

export function DossieLink({ processId }: { readonly processId: string }) {
  return (
    <Link className="pat-btn" to={`/patios/processos/${processId}`}>
      Abrir dossiê
    </Link>
  );
}
