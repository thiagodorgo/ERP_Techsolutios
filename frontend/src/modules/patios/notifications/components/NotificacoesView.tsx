import { AlarmClock, Ban, BellRing, CalendarClock, CheckCircle2, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StatusPill, TablePager } from "../../../../components/patterns";
import { EmptyState, ErrorState, SearchBar } from "../../../../components/ui";
import {
  dueLabel,
  formatInstantDate,
  isQueueTarget,
  returnedLetterPresentation,
  STATUS_TONES,
  TARGET_LABELS,
  vehicleLabel,
} from "../notifications.adapter";
import type { LoadStatus, NotificationsTarget, ToNotifyItem, ToNotifyResult, TrailItem, TrailResult } from "../notifications.types";

// B-LEG-M01-08 — "Notificações" (paridade com "Veículos a Notificar" e "Controle de Notificações" do sistema anterior).
// Tela-modelo: a lista padronizada de Ordens de Serviço (`WorkOrdersPage` → `WorkOrdersViewA`): cabeçalho com título e
// subtítulo, blocos clicáveis que filtram a lista (com o filtro visível e removível), linha de UMA altura sem botão que
// abre o detalhe logo abaixo (um por vez), paginação do servidor. Componentes da biblioteca (PageHeader, KpiStatCard,
// DenseTable, StatusPill, TablePager). VIEW PURA: tudo chega pelo modelo; as ações moram na página.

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
  readonly onTarget: (target: NotificationsTarget | null) => void;
  readonly onPlate: (plate: string) => void;
  readonly onPage: (page: number) => void;
  readonly onPageSize: (size: number) => void;
  readonly onToggle: (key: string) => void;
  readonly onRetry: () => void;
  readonly onOpenNextStep: (key: string) => void;
  readonly renderQueueDetail: (item: ToNotifyItem) => ReactNode;
  readonly renderTrailDetail: (item: TrailItem) => ReactNode;
};

export const queueRowKey = (item: ToNotifyItem) => `${item.processId}:${item.kind}`;

const timeFormatter = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

function PlateCell({ plate }: { readonly plate: string | null }) {
  return plate ? <strong>{plate}</strong> : <span className="pat-cell-muted">sem placa</span>;
}

function QueueSituation({ item }: { readonly item: ToNotifyItem }) {
  if (item.notificationStatus === "FAILED") return <StatusPill sm label="Falha" bg={STATUS_TONES.FAILED.bg} fg={STATUS_TONES.FAILED.fg} />;
  if (item.overdue) return <StatusPill sm label="Vencida" bg="#FEF2F2" fg="#DC2626" />;
  return <StatusPill sm label="A vencer" bg="#EFF6FF" fg="#1D4ED8" />;
}

function ShortDue({ item }: { readonly item: ToNotifyItem }) {
  const tone = item.daysToDue <= 0 ? "nt-due--late" : item.daysToDue <= 7 ? "nt-due--soon" : "nt-due--later";
  const amount = Math.abs(item.daysToDue);
  const relative = item.daysToDue === 0 ? "venceu hoje" : item.daysToDue < 0 ? `há ${amount} ${amount === 1 ? "dia" : "dias"}` : `em ${amount} ${amount === 1 ? "dia" : "dias"}`;
  return <span className="nt-due"><span>{formatInstantDate(item.dueAt)}</span> · <strong className={tone}>{relative}</strong></span>;
}

export function NotificationAnomalyNotice({ item }: { readonly item: ToNotifyItem | TrailItem }) {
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

export function NotificacoesView(model: NotificacoesViewModel) {
  const onQueue = isQueueTarget(model.target);
  const loadingFirst = model.status === "loading";

  const press = (target: NotificationsTarget) => model.onTarget(model.target === target ? null : target);
  const chart = [
    ["vencidas", "Vencidos", model.queue.counts.overdue],
    ["vencem-7-dias", "Até 7 dias", model.queue.counts.dueSoon],
    ["vencem-8-14", "8 a 14 dias", model.queue.counts.due8To14],
    ["vencem-15-21", "15 a 21 dias", model.queue.counts.due15To21],
    ["vencem-depois-21", "Mais de 21 dias", model.queue.counts.dueAfter21],
  ] as const;
  const chartMax = Math.max(1, ...chart.map((entry) => entry[2]));
  const returnedLetters = model.queue.items.filter((item) => returnedLetterPresentation(item) !== null);
  const returnedNextStep = returnedLetters[0];
  const nextStep = returnedNextStep ?? model.queue.items.find((item) => item.notificationStatus === "DUE" && item.overdue);
  const delayed = model.queue.items.filter((item) => item.daysToDue < -3);
  const kpis = (
    <div className="pat-kpi-row pat-kpi-row--6" aria-busy={loadingFirst ? true : undefined}>
      <KpiStatCard
        icon={AlarmClock}
        iconColor="#DC2626"
        iconBg="#FEF2F2"
        border={model.queue.counts.overdue > 0 ? "#FCA5A5" : undefined}
        value={model.queue.counts.overdue}
        label="Prazo vencido"
        hint="a notificar, prazo já passou"
        pressed={model.target === "vencidas"}
        onClick={() => press("vencidas")}
        ariaLabel={`Prazo vencido: ${model.queue.counts.overdue} — filtrar a lista`}
      />
      <KpiStatCard
        icon={CalendarClock}
        iconColor="#B45309"
        iconBg="#FEF3C7"
        value={model.queue.counts.dueSoon}
        label="Vencem em 7 dias"
        hint="prazo nos próximos 7 dias"
        pressed={model.target === "vencem-7-dias"}
        onClick={() => press("vencem-7-dias")}
        ariaLabel={`Vencem em 7 dias: ${model.queue.counts.dueSoon} — filtrar a lista`}
      />
      <KpiStatCard
        icon={BellRing}
        iconColor="#2563EB"
        iconBg="#EFF6FF"
        value={model.queue.counts.all}
        label="A notificar"
        hint="todos os prazos em aberto"
        pressed={model.target === "a-notificar"}
        onClick={() => press("a-notificar")}
        ariaLabel={`A notificar: ${model.queue.counts.all} — ver a lista`}
      />
      <KpiStatCard
        icon={CheckCircle2}
        iconColor="#15803D"
        iconBg="#DCFCE7"
        value={model.trail.counts.ISSUED}
        label="Emitidas"
        hint="registradas na trilha"
        pressed={model.target === "emitidas"}
        onClick={() => press("emitidas")}
        ariaLabel={`Emitidas: ${model.trail.counts.ISSUED} — filtrar a lista`}
      />
      <KpiStatCard
        icon={Ban}
        iconColor="#475569"
        iconBg="#F1F5F9"
        value={model.trail.counts.WAIVED}
        label="Dispensadas"
        hint="com fundamento registrado"
        pressed={model.target === "dispensadas"}
        onClick={() => press("dispensadas")}
        ariaLabel={`Dispensadas: ${model.trail.counts.WAIVED} — filtrar a lista`}
      />
      <KpiStatCard
        icon={XCircle}
        iconColor="#DC2626"
        iconBg="#FEF2F2"
        value={model.trail.counts.FAILED}
        label="Falharam"
        hint="tentativa sem sucesso"
        pressed={model.target === "falharam"}
        onClick={() => press("falharam")}
        ariaLabel={`Falharam: ${model.trail.counts.FAILED} — filtrar a lista`}
      />
    </div>
  );

  const queueColumns: readonly DenseColumn<ToNotifyItem>[] = [
    { key: "placa", header: "PLACA", width: 110, render: (item) => <PlateCell plate={item.plate} /> },
    { key: "veiculo", header: "VEÍCULO", render: (item) => vehicleLabel(item) },
    { key: "tipo", header: "NOTIFICAÇÃO", width: "26%", render: (item) => item.kindLabel },
    { key: "entrada", header: "ENTRADA", width: 104, tabular: true, render: (item) => formatInstantDate(item.enteredAt) },
    { key: "prazo", header: "PRAZO", width: 150, tabular: true, render: (item) => <ShortDue item={item} /> },
    { key: "situacao", header: "SITUAÇÃO", width: 104, render: (item) => <QueueSituation item={item} /> },
  ];
  const trailColumns: readonly DenseColumn<TrailItem>[] = [
    { key: "placa", header: "PLACA", width: 110, render: (item) => <PlateCell plate={item.vehicle.plate} /> },
    { key: "veiculo", header: "VEÍCULO", render: (item) => vehicleLabel(item.vehicle) },
    { key: "tipo", header: "NOTIFICAÇÃO", width: "26%", render: (item) => item.kindLabel },
    { key: "prazo", header: "PRAZO", width: 104, tabular: true, render: (item) => formatInstantDate(item.dueAt) },
    { key: "emissao", header: "EMISSÃO", width: 104, tabular: true, render: (item) => formatInstantDate(item.issuedAt) },
    {
      key: "situacao",
      header: "SITUAÇÃO",
      width: 110,
      render: (item) => <StatusPill sm label={item.statusLabel} bg={STATUS_TONES[item.status].bg} fg={STATUS_TONES[item.status].fg} />,
    },
  ];

  const total = onQueue ? model.queue.total : model.trail.total;
  const first = total === 0 ? 0 : (model.page - 1) * model.pageSize + 1;
  const last = Math.min(model.page * model.pageSize, total);

  let body: ReactNode;
  if (model.status === "forbidden") {
    body = <EmptyState title="Acesso não permitido" detail="O seu perfil não tem permissão para ver as notificações do pátio. Fale com o administrador da organização." />;
  } else if (model.status === "error") {
    body = (
      <div className="pat-table__empty">
        <ErrorState title="Não foi possível carregar as notificações" detail="Tente de novo em instantes." />
        <button type="button" className="pat-btn" onClick={model.onRetry}>
          Tentar de novo
        </button>
      </div>
    );
  } else if (loadingFirst) {
    body = (
      <div aria-busy="true" style={{ padding: "12px 18px" }}>
        {Array.from({ length: 5 }).map((_, index) => (
          <div key={index} className="pat-skel" style={{ height: 14, margin: "12px 0", width: index % 2 ? "70%" : "92%" }} />
        ))}
      </div>
    );
  } else if (total === 0) {
    body = (
      <EmptyState
        title={model.plate.trim() ? "Nenhum veículo com essa placa" : onQueue ? "Nenhum prazo de notificação em aberto" : "Nenhuma notificação registrada"}
        detail={onQueue ? "Os prazos aparecem aqui quando um veículo entra no pátio sob perfil normativo público." : "Emissões, dispensas e falhas aparecem aqui."}
      />
    );
  } else if (onQueue) {
    body = (
      <DenseTable
        columns={queueColumns}
        rows={model.queue.items}
        keyForRow={queueRowKey}
        sort={null}
        onSort={() => undefined}
        onRowClick={(item) => model.onToggle(queueRowKey(item))}
        expandedKey={model.openKey}
        renderDetail={model.renderQueueDetail}
        cellTitle={(item, key) => (key === "veiculo" ? vehicleLabel(item) : key === "tipo" ? item.kindLabel : key === "prazo" ? `${formatInstantDate(item.dueAt)} · ${dueLabel(item)}` : undefined)}
      />
    );
  } else {
    body = (
      <DenseTable
        columns={trailColumns}
        rows={model.trail.items}
        keyForRow={(item) => item.id}
        sort={null}
        onSort={() => undefined}
        onRowClick={(item) => model.onToggle(item.id)}
        expandedKey={model.openKey}
        renderDetail={model.renderTrailDetail}
        cellTitle={(item, key) => (key === "veiculo" ? vehicleLabel(item.vehicle) : key === "tipo" ? item.kindLabel : key === "prazo" ? formatInstantDate(item.dueAt) : undefined)}
      />
    );
  }

  return (
    <div className="aparos aparos--a" style={{ color: "#0F172A" }}>
      <PageHeader kicker="PÁTIOS" title="Notificações ao proprietário" subtitle="Prazos de notificação ao proprietário e a trilha de emissões, dispensas e falhas." />
      {model.stale ? (
        <div className="pat-banner pat-banner--warning" role="status">
          Dados desatualizados: mostrando a última leitura{model.lastUpdatedAt ? ` (${timeFormatter.format(model.lastUpdatedAt)})` : ""}.{" "}
          <button type="button" className="pat-link" onClick={model.onRetry}>
            Atualizar
          </button>
        </div>
      ) : null}
      {model.status === "forbidden" ? null : kpis}
      {model.status === "forbidden" ? null : (
        <section className="nt-weeks" aria-labelledby="nt-weeks-title">
          <div className="nt-weeks__head"><h2 id="nt-weeks-title">Prazos nas próximas semanas</h2><span>clique numa barra para filtrar a lista</span></div>
          <div className="nt-weeks__bars">
            {chart.map(([target, label, value]) => (
              <button key={target} type="button" aria-pressed={model.target === target} onClick={() => press(target)}>
                <span>{label}</span><i><b style={{ width: `${Math.max(2, Math.round((value / chartMax) * 100))}%` }} /></i><strong>{value}</strong>
              </button>
            ))}
          </div>
        </section>
      )}
      <div className="pat-table">
        <div className="pat-table__topbar">
          <div className="pat-os-tabs" role="tablist" aria-label="Listas de notificação">
            <button
              type="button"
              role="tab"
              aria-selected={onQueue}
              className={onQueue ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              onClick={() => model.onTarget(null)}
            >
              Veículos a notificar
              <span style={{ marginLeft: 6, fontWeight: 800 }}>{model.queue.counts.all}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!onQueue}
              className={!onQueue ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              onClick={() => model.onTarget(onQueue ? "registradas" : model.target)}
            >
              Notificações registradas
            </button>
          </div>
          <span className="pat-table__count">{total === 0 ? "0 itens" : `${first}–${last} de ${total}`}</span>
        </div>
        <div className="nt-toolbar">
          <div className="nt-search"><SearchBar value={model.plate} onChange={model.onPlate} placeholder="Buscar pela placa" /></div>
          {onQueue && model.queue.lastAutomaticRefreshAt && model.queue.nextAutomaticRefreshAt ? (
            <span className="nt-refresh">Fila atualizada sozinha às {timeFormatter.format(new Date(model.queue.lastAutomaticRefreshAt))} · a próxima até {timeFormatter.format(new Date(model.queue.nextAutomaticRefreshAt))}</span>
          ) : null}
        </div>
        {onQueue ? <p className="nt-memory">Seus filtros e a aba ficam guardados: ao voltar, a tela abre como você deixou.</p> : null}
        {onQueue && nextStep ? (
          <div className="nt-next" role="status"><span><strong>Próximo passo:</strong> {returnedNextStep ? `preparar edital complementar para ${nextStep.plate ?? "veículo sem placa"} após carta devolvida.` : `registrar a notificação de ${nextStep.plate ?? "veículo sem placa"}, ${dueLabel(nextStep).toLowerCase()}.`}</span><button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onOpenNextStep(queueRowKey(nextStep))}>Abrir</button></div>
        ) : null}
        {onQueue && (returnedLetters.length > 0 || model.trail.counts.FAILED > 0 || delayed.length > 0) ? (
          <div className="nt-outliers"><strong>Fora do normal</strong>{returnedLetters.map((item) => <button type="button" className="nt-outlier-chip" key={`returned:${queueRowKey(item)}`} onClick={() => model.onOpenNextStep(queueRowKey(item))}>Carta devolvida · {item.plate ?? "veículo sem placa"} · edital complementar</button>)}{model.trail.counts.FAILED > 0 && returnedLetters.length === 0 ? <span>{model.trail.counts.FAILED} notificação com falha</span> : null}{delayed.map((item) => <button type="button" className="nt-outlier-chip" key={`delayed:${queueRowKey(item)}`} onClick={() => model.onOpenNextStep(queueRowKey(item))}>{item.plate ?? "veículo sem placa"} · {dueLabel(item).toLowerCase()}</button>)}</div>
        ) : null}
        {model.target && model.target !== "a-notificar" && model.target !== "registradas" ? (
          <div className="pat-filtro-chip-bar">
            <span className="pat-filtro-chip">
              {`Filtro: ${TARGET_LABELS[model.target]}`}
              <button type="button" onClick={() => model.onTarget(isQueueTarget(model.target) ? null : "registradas")} aria-label={`Remover o filtro ${TARGET_LABELS[model.target]}`}>
                ✕
              </button>
            </span>
          </div>
        ) : null}
        {body}
        {total > 0 && (model.status === "ready" || model.stale) ? (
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
        ) : null}
      </div>
    </div>
  );
}

export function DossieLink({ processId }: { readonly processId: string }) {
  return (
    <Link className="pat-btn" to={`/patios/processos/${processId}`}>
      Abrir dossiê
    </Link>
  );
}
