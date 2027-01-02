import { AlertTriangle, CalendarClock, Download, Filter, History, Inbox, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { CategoryDonut } from "../../../../components/charts/CategoryDonut";
import { useCompactOperationalTable } from "../../../../hooks/useCompactOperationalTable";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { AnalyticCard, FilterChip, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../../components/patterns";
import { SingleDesignNotice } from "../../../appearance/SingleDesignNotice";
import {
  dueLabel,
  formatInstantDate,
  isQueueTarget,
  isWorkTarget,
  KIND_LABELS,
  KIND_OPTIONS,
  readKind,
  readTarget,
  returnedLetterPresentation,
  STATUS_TONES,
  TARGET_LABELS,
  vehicleLabel,
} from "../notifications.adapter";
import type { LoadStatus, NotificationKind, NotificationsTarget, QueueVehicle, ToNotifyItem, ToNotifyResult, TrailItem, TrailResult } from "../notifications.types";
import { groupWorkRows, workRowsFor, type WorkRow, type WorkTrail } from "../workQueue";
import { DeliveryAlert, DeliveryCell } from "./NotificationDispatchPanel";

// B-LEG-M01-08 — "Notificações" (paridade com "Veículos a Notificar" e "Controle de Notificações" do sistema anterior).
// Componentes da biblioteca (PageHeader, DenseTable com grupos, AnalyticCard, CategoryDonut, StatusPill, TablePager).
// VIEW PURA: tudo chega pelo modelo; as ações moram na página.
// B-NOTIF-OPCAO-C — decisão do dono (31/12): a tela é a opção C da referência
// `screen-refs/notificacoes-ar-3opcoes.reference.html`: 4 blocos com o que fazer, uma Fila de trabalho agrupada pelo
// próximo passo e a coluna lateral. A lateral da referência pede dois agregados que o servidor ainda não tem (resultado
// das cartas em 90 dias; envios e retornos por semana): no lugar deles ficam a situação e os prazos, que são contados.

export type NotificacoesViewModel = {
  readonly status: LoadStatus;
  readonly stale: boolean;
  readonly lastUpdatedAt: Date | null;
  readonly queue: ToNotifyResult;
  readonly trail: TrailResult;
  /** As cartas da Fila de trabalho sem filtro: as que esperam retorno e as que voltaram, na página pedida. */
  readonly work?: WorkTrail;
  /** O filtro da leitura que está na tela (difere de `target` enquanto a leitura nova não chega ou quando ela falha). */
  readonly dataTarget?: NotificationsTarget | null;
  /** Prazos em aberto sem filtro nenhum, quando a placa ou o tipo esvaziaram a lista. */
  readonly dueOutside?: number;
  readonly target: NotificationsTarget | null;
  readonly kind?: NotificationKind | null;
  readonly plate: string;
  readonly page: number;
  readonly pageSize: number;
  readonly openKey: string | null;
  readonly now?: Date;
  readonly onTarget: (target: NotificationsTarget | null) => void;
  readonly onKind?: (kind: NotificationKind | null) => void;
  readonly onClearFilters?: () => void;
  readonly onPlate: (plate: string) => void;
  readonly onPage: (page: number) => void;
  readonly onPageSize: (size: number) => void;
  readonly onToggle: (key: string) => void;
  readonly onRetry: () => void;
  /** Baixa a lista carregada em planilha (CSV), como o "Exportar" das OS; sem ele, o botão não aparece. */
  readonly onExport?: () => void;
  readonly onSeals?: () => void;
  readonly renderQueueDetail: (item: ToNotifyItem) => ReactNode;
  readonly renderTrailDetail: (item: TrailItem) => ReactNode;
};

const EMPTY_WORK: WorkTrail = { awaiting: [], returned: [] };

const timeFormatter = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

function PlateCell({ plate }: { readonly plate: string | null }) {
  return plate ? <strong className="nt-placa">{plate}</strong> : <span className="pat-cell-muted">sem placa</span>;
}

/** "Marca Modelo · Cor", com a cor em segundo plano, como na referência. */
function VehicleCell({ vehicle }: { readonly vehicle: QueueVehicle }) {
  const name = [vehicle.brand, vehicle.model].filter(Boolean).join(" ");
  if (!name) return <>{vehicleLabel(vehicle)}</>;
  return <>{name}{vehicle.color ? <span className="nt-cor"> · {vehicle.color}</span> : null}</>;
}

function QueueAlert({ item }: { readonly item: ToNotifyItem }) {
  const returned = returnedLetterPresentation(item);
  if (!item.overdue && !returned) return null;
  const reason = returned ? `Carta devolvida: preparar edital complementar. ${dueLabel(item)}` : dueLabel(item);
  return (
    <span className="nt-alerta" role="img" title={reason} aria-label={`Atenção: ${reason}`}>
      <AlertTriangle size={15} aria-hidden="true" />
    </span>
  );
}

function QueueReturn({ item }: { readonly item: ToNotifyItem }) {
  if (item.notificationStatus === "FAILED")
    return <StatusPill sm label={returnedLetterPresentation(item) ? "Carta devolvida" : "Falha no envio"} bg={STATUS_TONES.FAILED.bg} fg={STATUS_TONES.FAILED.fg} />;
  return <em className="nt-nada">ainda não enviada</em>;
}

function ShortDue({ item }: { readonly item: ToNotifyItem }) {
  const tone = item.overdue ? "nt-due--late" : item.daysToDue <= 7 ? "nt-due--soon" : "nt-due--later";
  const amount = Math.abs(item.daysToDue);
  const relative = item.daysToDue === 0 ? (item.overdue ? "venceu hoje" : "vence hoje") : item.daysToDue < 0 ? `há ${amount} ${amount === 1 ? "dia" : "dias"}` : `em ${amount} ${amount === 1 ? "dia" : "dias"}`;
  return <span className="nt-due"><span className="nt-data">{formatInstantDate(item.dueAt)}</span> · <strong className={tone}>{relative}</strong></span>;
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

// ── peças da tela ──────────────────────────────────────────────────────────────────────────────────────────
type Shared = {
  readonly model: NotificacoesViewModel;
  readonly onWork: boolean;
  readonly rows: readonly WorkRow[];
  /** Total da lista ativa, sempre das contagens do servidor. */
  readonly total: number;
  readonly pages: number;
  readonly now: Date;
  /** Sem leitura boa (carregando, erro) não se mostra número. */
  readonly hasNumbers: boolean;
  readonly filtersOpen: boolean;
  readonly toggleFilters: () => void;
  readonly press: (target: NotificationsTarget) => void;
};

const FILTERS_ID = "notificacoes-filtros";

function activeFilters(model: NotificacoesViewModel): number {
  const target = model.target !== null && model.target !== "registradas" ? 1 : 0;
  return target + (model.kind ? 1 : 0) + (model.plate.trim() ? 1 : 0);
}

const SITUATION_FILTER: readonly (readonly [NotificationsTarget, string])[] = [
  ["a-notificar", "A notificar"],
  ["devidas", "Devidas"],
  ["emitidas", "Emitida"],
  ["dispensadas", "Dispensada"],
  ["falharam", "Falhou"],
];
const DELIVERY_FILTER: readonly (readonly [NotificationsTarget, string])[] = [
  ["aguardando-retorno", "Aguardando retorno"],
  ["cartas-devolvidas", "Carta devolvida"],
];

/** O cartão "Filtrar": tipo, situação e entrega. Situação e entrega são o mesmo filtro da lista: escolher um troca o outro. */
function FilterCard({ shared }: { readonly shared: Shared }) {
  const { model, filtersOpen } = shared;
  if (!filtersOpen || model.status === "forbidden") return null;
  // "Todas" limpa só a situação/entrega e continua na mesma aba.
  const choose = (value: string) => model.onTarget(readTarget(value) ?? (isWorkTarget(model.target) ? null : "registradas"));
  const valueIn = (options: readonly (readonly [NotificationsTarget, string])[]) => options.find(([target]) => target === model.target)?.[0] ?? "";
  const select = (id: string, label: string, all: string, options: readonly (readonly [string, string])[], value: string, onChange: (value: string) => void) => (
    <div className="pat-filter-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{all}</option>
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </div>
  );
  return (
    <div className="pat-filter-card" id={FILTERS_ID} role="group" aria-label="Filtros da lista de notificações">
      <div className="pat-filter-grid nt-filtros">
        {select("nt-filtro-tipo", "Notificação", "Todas as notificações", KIND_OPTIONS.map((option) => [option.value, option.label] as const), model.kind ?? "", (value) => model.onKind?.(readKind(value)))}
        {select("nt-filtro-situacao", "Situação", "Todas as situações", SITUATION_FILTER, valueIn(SITUATION_FILTER), choose)}
        {select("nt-filtro-entrega", "Entrega", "Todas", DELIVERY_FILTER, valueIn(DELIVERY_FILTER), choose)}
        <button type="button" className="pat-btn" disabled={activeFilters(model) === 0} title={activeFilters(model) === 0 ? "Nenhum filtro ativo." : undefined} onClick={() => model.onClearFilters?.()}>
          Limpar
        </button>
      </div>
    </div>
  );
}

function Header({ shared }: { readonly shared: Shared }) {
  const { model, total, filtersOpen, toggleFilters } = shared;
  const forbidden = model.status === "forbidden";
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
            <button type="button" className={activeFilters(model) > 0 ? "pat-btn pat-btn--engaged" : "pat-btn"} aria-expanded={filtersOpen} aria-controls={filtersOpen ? FILTERS_ID : undefined} onClick={toggleFilters}>
              <Filter size={14} aria-hidden="true" />
              Filtrar
              {activeFilters(model) > 0 ? <span className="pat-btn__count">{activeFilters(model)}</span> : null}
            </button>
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

/** O que exige notificação hoje: prazos vencidos e reapresentações devidas (o mesmo que o filtro "vencidas" lista). */
const notifyNow = (model: NotificacoesViewModel) => model.queue.counts.overdue + (model.work?.repairsTotal ?? 0);

type BlockSpec = { readonly target: NotificationsTarget; readonly icon: LucideIcon; readonly tone: "perigo" | "info" | "laranja" | "aviso"; readonly label: string; readonly hint: string; readonly value: number };

function Blocks({ shared }: { readonly shared: Shared }) {
  const { model, press, hasNumbers } = shared;
  const blocks: readonly BlockSpec[] = [
    { target: "vencidas", icon: AlertTriangle, tone: "perigo", label: "Notificar agora", hint: "prazo vencido", value: notifyNow(model) },
    { target: "aguardando-retorno", icon: History, tone: "info", label: "Registrar retorno", hint: "carta enviada, AR sem retorno", value: model.trail.deliveryCounts.awaitingReturn },
    { target: "cartas-devolvidas", icon: Inbox, tone: "laranja", label: "Reenviar ou publicar edital", hint: "carta devolvida", value: model.trail.deliveryCounts.returnedUndelivered },
    { target: "vencem-7-dias", icon: CalendarClock, tone: "aviso", label: "Vencem em 7 dias", hint: "prazo nos próximos 7 dias", value: model.queue.counts.dueSoon },
  ];
  return (
    <div className="nt-blocos" aria-busy={model.status === "loading" ? true : undefined}>
      {blocks.map(({ target, icon: Icon, tone, label, hint, value }) => {
        const shown = hasNumbers ? String(value) : "—";
        return (
          <button key={target} type="button" className="nt-bloco" aria-pressed={model.target === target} aria-label={`${label}: ${hasNumbers ? shown : "sem dado agora"} — filtrar a lista`} onClick={() => press(target)}>
            <span className={`pat-kpi__tile nt-bloco__i nt-bloco__i--${tone}`}><Icon size={16} aria-hidden="true" /></span>
            <span className="nt-bloco__t"><strong>{shown}</strong><span title={label}>{label}</span><small title={hint}>{hint}</small></span>
          </button>
        );
      })}
    </div>
  );
}

const DUE_BANDS = [
  ["vencidas", "Vencidos", "Vencidos", "overdue"],
  ["vencem-7-dias", "Até 7", "Até 7 dias", "dueSoon"],
  ["vencem-8-14", "8 a 14", "8 a 14 dias", "due8To14"],
  ["vencem-15-21", "15 a 21", "15 a 21 dias", "due15To21"],
  ["vencem-depois-21", "Mais", "Mais de 21 dias", "dueAfter21"],
] as const;

function DueBands({ shared }: { readonly shared: Shared }) {
  const { model, press } = shared;
  const peak = Math.max(1, ...DUE_BANDS.map(([target, , , count]) => target === "vencidas" ? notifyNow(model) : model.queue.counts[count]));
  return (
    <div className="nt-colunas" role="group" aria-label="Prazos de notificação por dias até o vencimento">
      {DUE_BANDS.map(([target, short, label, count]) => {
        const value = target === "vencidas" ? notifyNow(model) : model.queue.counts[count];
        return (
          <button key={target} type="button" className="nt-coluna" title={`${label}: ${value}`} aria-pressed={model.target === target} aria-label={`${label}: ${value} — filtrar a lista`} onClick={() => press(target)}>
            <strong>{value}</strong>
            <i aria-hidden="true"><b className={`nt-coluna__barra nt-coluna__barra--${target}`} style={{ height: `${value === 0 ? 2 : Math.max(6, Math.round((value / peak) * 100))}%` }} /></i>
            <span>{short}</span>
          </button>
        );
      })}
    </div>
  );
}

function trailTotal(model: NotificacoesViewModel): number {
  const { DUE, ISSUED, WAIVED, FAILED } = model.trail.counts;
  return DUE + ISSUED + WAIVED + FAILED;
}

function Side({ shared }: { readonly shared: Shared }) {
  const { model, hasNumbers, press } = shared;
  const { counts } = model.trail;
  if (!hasNumbers && model.status !== "loading") return null;
  const skeleton = <div className="pat-skel nt-lado__skel" aria-hidden="true" />;
  return (
    <aside className="nt-lado" aria-label="Resumo das notificações">
      <AnalyticCard title="Situação das notificações" hint="registradas">
        {hasNumbers ? (
          <CategoryDonut
            ariaLabel="Notificações registradas por situação"
            centerValue={trailTotal(model)}
            centerLabel="registradas"
            pressedKey={model.target}
            onSelect={(key) => press(key as NotificationsTarget)}
            segments={[
              { key: "emitidas", label: "Emitidas", count: counts.ISSUED, color: "var(--tela-ok)" },
              { key: "devidas", label: "Devidas", count: counts.DUE, color: "var(--tela-aviso-marca)" },
              { key: "dispensadas", label: "Dispensadas", count: counts.WAIVED, color: "var(--tela-texto-4)" },
              { key: "falharam", label: "Falharam", count: counts.FAILED, color: "var(--tela-perigo-marca)" },
            ]}
          />
        ) : skeleton}
      </AnalyticCard>
      <AnalyticCard title="Prazos de notificação" hint="em dias">
        {hasNumbers ? <DueBands shared={shared} /> : skeleton}
      </AnalyticCard>
    </aside>
  );
}

function SituationFilter({ shared }: { readonly shared: Shared }) {
  const { model } = shared;
  const counts = model.trail.counts;
  const options: readonly (readonly [NotificationsTarget, string, number])[] = [
    ["registradas", "Todas", counts.DUE + counts.ISSUED + counts.WAIVED + counts.FAILED],
    ["devidas", "Devidas", counts.DUE],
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

/** "2 envios · 05/12/2026": a quantidade de envios válidos e a data do último. */
function DispatchDate({ item }: { readonly item: TrailItem }) {
  const { dispatchCount, lastSentAt } = item.delivery;
  return <span className="nt-due">{dispatchCount} {dispatchCount === 1 ? "envio" : "envios"} · <span className="nt-data">{formatInstantDate(lastSentAt)}</span></span>;
}

/** Reapresentação devida: ainda não há envio; o que importa é o prazo que passou. */
function RepairDue({ item }: { readonly item: TrailItem }) {
  return <span className="nt-due"><span className="nt-data">{formatInstantDate(item.dueAt)}</span> · <strong className="nt-due--late">vencido</strong></span>;
}

const rowPlate = (row: WorkRow) => (row.source === "prazo" ? row.item.plate : row.item.vehicle.plate);

function RowAlert({ row, now }: { readonly row: WorkRow; readonly now: Date }) {
  return row.source === "prazo" ? <QueueAlert item={row.item} /> : <DeliveryAlert delivery={row.item.delivery} now={now} />;
}

function workColumns(now: Date, compact: boolean): readonly DenseColumn<WorkRow>[] {
  const columns: readonly DenseColumn<WorkRow>[] = [
    { key: "alerta", header: "", width: 30, render: (row) => <RowAlert row={row} now={now} /> },
    { key: "placa", header: "PLACA", width: 84, render: (row) => <PlateCell plate={rowPlate(row)} /> },
    { key: "veiculo", header: "VEÍCULO", width: 146, render: (row) => <VehicleCell vehicle={row.source === "prazo" ? row.item : row.item.vehicle} /> },
    { key: "tipo", header: "NOTIFICAÇÃO", render: (row) => row.item.kindLabel },
    { key: "prazo", header: "PRAZO OU ENVIO", width: 160, tabular: true, render: (row) => (row.source === "prazo" ? <ShortDue item={row.item} /> : row.item.status === "DUE" ? <RepairDue item={row.item} /> : <DispatchDate item={row.item} />) },
    { key: "retorno", header: "ÚLTIMO RETORNO", width: 190, render: (row) => (row.source === "prazo" ? <QueueReturn item={row.item} /> : <DeliveryCell delivery={row.item.delivery} issued={row.item.status === "ISSUED"} channel={row.item.channel} now={now} waitingLabel="Aguardando retorno" />) },
  ];
  if (!compact) return columns;
  const widths: Record<string, string> = { placa: "22%", tipo: "24%", prazo: "28%", retorno: "26%" };
  return columns
    .filter((column) => column.key in widths)
    .map((column) => ({
      ...column,
      width: widths[column.key],
      ...(column.key === "placa" ? { render: (row: WorkRow) => <span className="nt-placa-compacta"><RowAlert row={row} now={now} /><PlateCell plate={rowPlate(row)} /></span> } : {}),
      ...(column.key === "retorno" ? { header: "RETORNO", render: (row: WorkRow) => (row.source === "prazo" ? <QueueReturn item={row.item} /> : <DeliveryCell delivery={row.item.delivery} issued={row.item.status === "ISSUED"} channel={row.item.channel} now={now} />) } : {}),
    }));
}

function trailColumns(now: Date, compact: boolean): readonly DenseColumn<TrailItem>[] {
  const columns: readonly DenseColumn<TrailItem>[] = [
    { key: "alerta", header: "", width: 30, render: (item) => <DeliveryAlert delivery={item.delivery} now={now} /> },
    { key: "placa", header: "PLACA", width: 92, render: (item) => <PlateCell plate={item.vehicle.plate} /> },
    { key: "veiculo", header: "VEÍCULO", width: 170, render: (item) => <VehicleCell vehicle={item.vehicle} /> },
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

function workTitle(row: WorkRow, key: string): string | undefined {
  if (key === "veiculo") return vehicleLabel(row.source === "prazo" ? row.item : row.item.vehicle);
  if (key === "tipo") return row.item.kindLabel;
  if (key !== "prazo") return undefined;
  return row.source === "prazo" ? `${formatInstantDate(row.item.dueAt)} · ${dueLabel(row.item)}` : row.item.status === "DUE" ? `Prazo vencido em ${formatInstantDate(row.item.dueAt)}` : `Último envio em ${formatInstantDate(row.item.delivery.lastSentAt)}`;
}

function trailTitle(item: TrailItem, key: string): string | undefined {
  return key === "veiculo" ? vehicleLabel(item.vehicle) : key === "tipo" ? item.kindLabel : key === "emissao" ? formatInstantDate(item.issuedAt) : undefined;
}

function ListState({ shared }: { readonly shared: Shared }): ReactNode | null {
  const { model, onWork, total } = shared;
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
  if (total === 0) {
    const due = model.dueOutside ?? model.queue.counts.all;
    const dueText = `Há ${due} ${due === 1 ? "prazo" : "prazos"} em aberto`;
    const workDetail = activeFilters(model) > 0
      ? `Nada bate com o filtro.${due > 0 ? ` ${dueText} fora dele.` : ""} Limpe o filtro para ver toda a fila.`
      : due > 0
        ? `${dueText}. Volte à primeira página para vê-los.`
        : "Nenhum prazo em aberto e nenhuma carta esperando retorno ou devolvida. Os prazos aparecem aqui quando um veículo entra no pátio sob um perfil normativo que exige notificação.";
    return (
      <StatePanel tone="empty"
        title={model.plate.trim() ? "Nenhum veículo com essa placa" : activeFilters(model) > 0 ? "Nenhuma notificação com este filtro" : onWork ? "Nada na fila de trabalho" : "Nenhuma notificação registrada"}
        detail={onWork ? workDetail : "Emissões, envios com AR, retornos e dispensas aparecem aqui."}
      />
    );
  }
  return null;
}

function Tabs({ shared }: { readonly shared: Shared }) {
  const { model, onWork, total, hasNumbers } = shared;
  const workTotal = (model.work?.repairsTotal ?? 0) + model.queue.counts.all + model.trail.deliveryCounts.awaitingReturn + model.trail.deliveryCounts.returnedUndelivered;
  const tab = (active: boolean, label: string, count: number, onClick: () => void) => (
    <button type="button" role="tab" aria-selected={active} className={active ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={onClick}>
      {label}
      <span className="nt-tabn">{hasNumbers ? count : "—"}</span>
    </button>
  );
  return (
    <div className="pat-table__topbar">
      <div className="pat-os-tabs" role="tablist" aria-label="Listas de notificação">
        {tab(onWork, "Fila de trabalho", workTotal, () => model.onTarget(null))}
        {tab(!onWork, "Todas as notificações", trailTotal(model), () => model.onTarget("registradas"))}
      </div>
      {hasNumbers ? <span className="pat-table__count">{total === 1 ? "1 item" : `${total} itens`}</span> : null}
    </div>
  );
}

function TargetFilter({ shared }: { readonly shared: Shared }) {
  const { model } = shared;
  if (!model.target || model.target === "registradas") return null;
  return <FilterChip label={TARGET_LABELS[model.target]} clearLabel={`Remover o filtro ${TARGET_LABELS[model.target]}`} onClear={() => model.onTarget(isWorkTarget(model.target) ? null : "registradas")} />;
}

function Legend({ shared }: { readonly shared: Shared }) {
  const { model, onWork } = shared;
  const { lastAutomaticRefreshAt: last, nextAutomaticRefreshAt: next } = model.queue;
  return (
    <div className="nt-legenda">
      <AlertTriangle size={13} aria-hidden="true" />
      <span>{onWork ? "prazo vencido, carta devolvida" : "carta devolvida"} ou AR sem retorno há mais de 20 dias · passe o mouse no triângulo para ler o motivo</span>
      {onWork && last && next ? <span className="nt-refresh">Fila atualizada sozinha às {timeFormatter.format(new Date(last))} · a próxima até {timeFormatter.format(new Date(next))}</span> : null}
    </div>
  );
}

function Pager({ shared }: { readonly shared: Shared }) {
  const { model, onWork, total, pages } = shared;
  if (total === 0 || !(model.status === "ready" || model.stale)) return null;
  // Sem filtro, a Fila de trabalho lê a mesma página de três listas: com mais de uma página, "1–25" seria falso.
  const severalLists = model.target === null || (model.target === "vencidas" && (model.work?.repairsTotal ?? 0) > 0);
  const range = onWork && severalLists && pages > 1
    ? `Página ${model.page} de ${pages} · até ${model.pageSize} de cada lista`
    : `${(model.page - 1) * model.pageSize + 1}–${pages === 1 ? total : Math.min(model.page * model.pageSize, total)} de ${total}`;
  return (
    <TablePager
      pageSize={model.pageSize}
      onPageSize={model.onPageSize}
      pageSizeOptions={[25, 50, 100]}
      rangeLabel={range}
      onPrev={() => model.onPage(model.page - 1)}
      onNext={() => model.onPage(model.page + 1)}
      canPrev={model.page > 1}
      canNext={model.page < pages}
    />
  );
}

function Rows({ shared }: { readonly shared: Shared }) {
  const compact = useCompactOperationalTable();
  const { model, onWork, rows, now } = shared;
  const state = ListState({ shared });
  if (state) return <>{state}</>;
  return onWork ? (
    <DenseTable
      columns={workColumns(now, compact)}
      rows={rows}
      groups={groupWorkRows(rows).map((group) => ({
        key: group.key,
        rows: group.rows,
        label: <><i className={`nt-ponto nt-ponto--${group.key}`} aria-hidden="true" />{group.label} <span>{group.rows.length} nesta página</span></>,
      }))}
      keyForRow={(row) => row.key}
      sort={null}
      onSort={() => undefined}
      onRowClick={(row) => model.onToggle(row.key)}
      expandedKey={model.openKey}
      renderDetail={(row) => (row.source === "prazo" ? model.renderQueueDetail(row.item) : model.renderTrailDetail(row.item))}
      cellTitle={workTitle}
      detailColumnWidth={34}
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
  const { model, onWork } = shared;
  return (
    <div className="pat-table">
      <Tabs shared={shared} />
      {!onWork && model.status !== "forbidden" ? <SituationFilter shared={shared} /> : null}
      <TargetFilter shared={shared} />
      <FilterChip label={model.kind ? KIND_LABELS[model.kind] : null} clearLabel="Remover o filtro de notificação" onClear={() => model.onKind?.(null)} />
      <FilterChip label={model.plate ? `Placa ${model.plate}` : null} onClear={() => model.onPlate("")} />
      <Rows shared={shared} />
      {model.status === "ready" && shared.total > 0 ? <Legend shared={shared} /> : null}
      <Pager shared={shared} />
    </div>
  );
}

export function NotificacoesView(model: NotificacoesViewModel) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const now = model.now ?? new Date();
  const onWork = isWorkTarget(model.target);
  const { awaitingReturn, returnedUndelivered } = model.trail.deliveryCounts;
  // As listas que compõem a visão ativa: sem filtro são três; com filtro ou em "Todas as notificações", uma.
  const shown = model.dataTarget === undefined ? model.target : model.dataTarget;
  const totals = shown === null ? [model.queue.total, awaitingReturn, returnedUndelivered, model.work?.repairsTotal ?? 0] : shown === "vencidas" ? [model.queue.total, model.work?.repairsTotal ?? 0] : isQueueTarget(shown) ? [model.queue.total] : [model.trail.total];
  const shared: Shared = {
    model,
    onWork,
    rows: onWork ? workRowsFor(shown, model.queue.items, model.trail.items, model.work ?? EMPTY_WORK, now) : [],
    total: totals.reduce((sum, value) => sum + value, 0),
    pages: Math.max(1, ...totals.map((value) => Math.ceil(value / model.pageSize))),
    now,
    hasNumbers: model.status === "ready",
    filtersOpen,
    toggleFilters: () => setFiltersOpen((open) => !open),
    press: (target) => model.onTarget(model.target !== target ? target : onWork ? null : "registradas"),
  };
  if (model.status === "forbidden")
    return (
      <div className="aparos nt-tela" data-aparencia="C">
        <Header shared={shared} />
        <ListState shared={shared} />
      </div>
    );
  return (
    <div className="aparos nt-tela" data-aparencia="C">
      <Header shared={shared} />
      <SingleDesignNotice screenKey="notificacoes-ar" />
      <Stale model={model} />
      <FilterCard shared={shared} />
      <Blocks shared={shared} />
      <div className={onWork ? "nt-mesa" : "nt-mesa nt-mesa--todas"}>
        <ListCard shared={shared} />
        <Side shared={shared} />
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
