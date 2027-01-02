import { AlertTriangle, Car, ChevronRight, Clock, FileText, Gavel, History, Info, Lock, PencilLine, Plus, Warehouse, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { ProportionBars } from "../../../../../components/charts";
import type { CategoryDonutSegment, ColumnBarsItem, ProportionBarItem } from "../../../../../components/charts";
import { DenseListPagination, DenseTable } from "../../../../../components/dense-list";
import type { DenseColumn } from "../../../../../components/dense-list";
import { KpiStatCard, StaleDataBanner, StatePanel } from "../../../../../components/patterns";
import type { KpiStatTag } from "../../../../../components/patterns";
import { Alert, Chip } from "../../../../../components/ui";
import { AUCTION_FUNNEL_STAGES } from "../../auction.adapter";
import {
  auctionClassificationTone,
  auctionEventSituationLabel,
  auctionEventSituationTone,
  computeAuctionSituation,
} from "../../auction.adapter";
import type { AuctionClassification, AuctionEventListItem, AuctionFunnelProcessRow, AuctionLotRow, AuctionReleasedRow } from "../../auction.types";
import { EventLotActions, type EventLotAccess } from "../../components/EventLotActions";
import { EventResultImport } from "../../components/EventResultImport";
import { EventResultBatch } from "../../components/EventResultBatch";
import { EnviadoPorFora } from "../../components/EnviadoPorFora";
import { RetiradosPanel } from "../../components/RetiradosPanel";
import { EnvioAcoes, EnvioLeiloeiro } from "./EnvioLeiloeiro";
import type { LeiloesTab, LeiloesViewModel } from "./leiloes.view-model";

// B-LEG-M06-01 (01c) — as peças que as três aparências de Leilões dividem (referência aprovada
// `screen-refs/leiloes-3opcoes.reference.html`). Molde: `work-orders.shared.tsx` e `ProcessosViewA.tsx`. SÓ tokens,
// nunca hex (catraca de cores): a cor semântica vem de `--color-status-*` e dos tons do `<Chip>`.
// Nenhum número é fabricado (D-007): o indicador sem resposta mostra "—". Linha de uma altura que abre o detalhe
// embaixo (D-PADRAO-BLOCOS-CLICAVEIS), via `DenseTable renderDetail`.

export const LEILOES_TITLE = "Leilões";
export const LEILOES_KICKER = "PÁTIOS";
export const LEILOES_SUBTITLE = "Os leilões da organização, com as datas, a classificação e os veículos de cada um.";

// =============================== Tokens de cor (sem hex) ===============================

export type ToneKey = "info" | "warning" | "escalated" | "pending" | "success" | "danger" | "audit";
const TOKEN: Readonly<Record<ToneKey, string>> = {
  info: "var(--color-status-info)",
  warning: "var(--color-status-warning)",
  escalated: "var(--color-status-escalated)",
  pending: "var(--color-status-pending)",
  success: "var(--color-status-success)",
  danger: "var(--color-status-danger)",
  audit: "var(--color-status-audit)",
};
const soft = (tone: ToneKey) => `color-mix(in srgb, ${TOKEN[tone]} 12%, var(--surface-panel))`;
/** Cor e fundo de um tom de estado, para os blocos das outras abas. */
export const statusTint = (tone: ToneKey) => ({ fg: TOKEN[tone], bg: soft(tone) });
const NEUTRAL_FG = "var(--text-secondary)";
const NEUTRAL_BG = "var(--surface-panel-muted)";
const tag = (label: string, tone: ToneKey): KpiStatTag => ({ label, bg: soft(tone), fg: TOKEN[tone] });

// Cor (token) de cada etapa do funil, na ordem do rito. O tom é subconjunto do `Chip` (sem "escalated").
type StageTone = "info" | "warning" | "success" | "danger" | "audit";
const STAGE_TONE: Readonly<Record<string, StageTone>> = {
  AUCTION_ELIGIBLE: "warning",
  AUCTION_PREP: "warning",
  LOTTED: "info",
  AUCTIONED: "success",
  AUCTION_CLOSED: "audit",
  DIRECT_RECYCLING: "danger",
};

// =============================== Datas (fuso de São Paulo) ===============================

export function formatDateBr(iso: string | null): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
}

export function formatDateTimeBr(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return formatDateBr(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  const sp = new Date(date.getTime() - 3 * 3_600_000);
  return `${pad(sp.getUTCDate())}/${pad(sp.getUTCMonth() + 1)}/${sp.getUTCFullYear()} ${pad(sp.getUTCHours())}:${pad(sp.getUTCMinutes())}`;
}

export function todayInSaoPaulo(now: Date): string {
  return new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

export function daysUntil(dateOnly: string, today: string): number | null {
  const a = Date.parse(`${dateOnly}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((a - b) / 86_400_000) : null;
}

export function formatCountDash(value: number | null | undefined): string {
  return typeof value === "number" ? String(value) : "—";
}

function relativeDate(item: AuctionEventListItem, today: string): string | null {
  if (item.status === "CANCELLED") return null;
  const d = daysUntil(item.auctionOn, today);
  if (d === null) return null;
  if (d === 0) return "hoje";
  if (d > 0) return `em ${d} dia${d > 1 ? "s" : ""}`;
  return d > -60 ? `há ${-d} dias` : null;
}

// =============================== Alertas da linha ===============================

export function eventAlerts(item: AuctionEventListItem, today: string, lotSent = false): string[] {
  if (item.status === "CANCELLED") return [];
  const alerts: string[] = [];
  if (item.classificationPending) alerts.push("Classe do sistema antigo sem correspondência aprovada");
  else if (!item.classification) alerts.push("Sem classificação: defina antes de preparar o lote");
  const d = daysUntil(item.auctionOn, today);
  if (!lotSent && item.status === "DRAFT" && d !== null && d >= 0 && d <= 45) alerts.push(`Lote ainda não enviado ao leiloeiro e o leilão está a ${d} dia${d === 1 ? "" : "s"}`);
  if (item.status === "DRAFT" && (item.lotCount ?? 0) === 0) alerts.push("Nenhum veículo incluído");
  return alerts;
}

/** O envio só é conhecido no leilão aberto: ali, o aviso de lote não enviado some quando o servidor diz que foi. */
function lotAlreadySent(model: LeiloesViewModel, item: AuctionEventListItem): boolean {
  return model.openId === item.id && model.envio.dispatches.some((dispatch) => dispatch.status === "SENT" || dispatch.status === "CONFIRMED");
}

// =============================== Selos (Chip por tom; sem hex) ===============================

export function SituationChip({ item, today }: { readonly item: AuctionEventListItem; readonly today: string }) {
  const situation = computeAuctionSituation(item.status, item.auctionOn, today);
  return <Chip tone={auctionEventSituationTone(situation)}>{auctionEventSituationLabel(situation)}</Chip>;
}

export function ClassificationChip({ item }: { readonly item: AuctionEventListItem }) {
  if (item.classification) return <Chip tone={auctionClassificationTone(item.classification)}>{item.classificationLabel ?? "—"}</Chip>;
  if (item.legacyClassificationLabel) {
    return (
      <Chip tone="pending">
        <span title={`Classe do sistema antigo: ${item.legacyClassificationLabel}. Ainda sem correspondência aprovada; nenhuma classe foi presumida.`}>Classe antiga</span>
      </Chip>
    );
  }
  return <span style={{ color: NEUTRAL_FG }} title="Defina a classificação para preparar o lote">Definir</span>;
}

// =============================== Indicadores (5) ===============================

type KpiSpec = { readonly key: string; readonly label: string; readonly hint: string; readonly icon: LucideIcon; readonly tone: ToneKey; readonly value: (summary: LeiloesViewModel["summary"]) => number | null; readonly filters?: Record<string, string>; readonly trend?: boolean };

const KPIS: readonly KpiSpec[] = [
  { key: "ativos", label: "Leilões ativos", hint: "mostrar todos os leilões ativos", icon: Gavel, tone: "info", value: (s) => s?.active ?? null },
  { key: "prep", label: "Em preparação", hint: "ainda podem ser corrigidos", icon: PencilLine, tone: "warning", value: (s) => s?.draft ?? null, filters: { situation: "draft" } },
  { key: "pub", label: "Lote preparado", hint: "data do leilão ainda por vir", icon: FileText, tone: "info", value: (s) => s?.published ?? null, filters: { situation: "published" } },
  { key: "prox", label: "Nos próximos 30 dias", hint: "contados de hoje", icon: Clock, tone: "pending", value: (s) => s?.next30 ?? null, filters: { window: "next_30" } },
  { key: "semClasse", label: "Sem classificação", hint: "definir antes de preparar o lote", icon: AlertTriangle, tone: "escalated", value: (s) => s?.noClassification ?? null, filters: { classification: "none" } },
];

export function LeiloesKpiGrid({ model, withTrend = false }: { readonly model: LeiloesViewModel; readonly withTrend?: boolean }) {
  const degraded = model.status !== "ready";
  const summary = model.summary;
  return (
    <div className="pat-kpi-row pat-kpi-row--5" aria-live="polite">
      {KPIS.map((spec) => {
        const raw = spec.value(summary);
        if (degraded) {
          return <KpiStatCard key={spec.key} icon={spec.icon} iconColor={NEUTRAL_FG} iconBg={NEUTRAL_BG} value="—" label={spec.label} hint="sem resposta do servidor" />;
        }
        const kpiTag = kpiTagFor(spec, summary, withTrend);
        const onClick = spec.filters ? () => model.onFilter({ key: spec.key, label: spec.label, filters: spec.filters as never }) : model.onClearFilter;
        return (
          <KpiStatCard
            key={spec.key}
            icon={spec.icon}
            iconColor={TOKEN[spec.tone]}
            iconBg={soft(spec.tone)}
            value={formatCountDash(raw)}
            label={spec.label}
            hint={spec.key === "ativos" ? `${formatCountDash(summary?.lotsUpcoming ?? null)} veículos a leiloar` : spec.hint}
            tag={kpiTag}
            onClick={onClick}
            pressed={spec.filters ? model.filter?.key === spec.key : false}
            ariaLabel={`${spec.label}: ${formatCountDash(raw)} — ${spec.filters ? "filtrar a lista" : "mostrar todos os leilões ativos"}`}
          />
        );
      })}
    </div>
  );
}

function kpiTagFor(spec: KpiSpec, summary: LeiloesViewModel["summary"], withTrend: boolean): KpiStatTag | undefined {
  if (spec.key === "prep") return tag("lote em preparação", "warning");
  if (spec.key === "prox") return tag(`${formatCountDash(summary?.next7 ?? null)} em 7 dias`, "pending");
  if (spec.key === "semClasse") return tag("conferir", "escalated");
  if (withTrend && spec.key === "ativos") return tag(`+${formatCountDash(summary?.createdLast30 ?? null)} em 30 dias`, "info");
  if (withTrend && spec.key === "pub") return tag(`+${formatCountDash(summary?.publishedLast7 ?? null)} em 7 dias`, "info");
  return undefined;
}

// =============================== Barra de abas + contagem ===============================

const TABS: readonly { readonly key: LeiloesTab; readonly label: string }[] = [
  { key: "ativos", label: "Leilões ativos" },
  { key: "cancelados", label: "Cancelados" },
  { key: "veiculos", label: "Veículos no funil" },
  { key: "liberados", label: "Liberados por leilão" },
  { key: "retirados", label: "Retirados" },
];

export function LeiloesToolbar({ model }: { readonly model: LeiloesViewModel }) {
  // Sem permissão, nenhum número aparece (a contagem some junto com a lista).
  const noAccess = model.status === "forbidden" || (model.tab === "liberados" && model.released.status === "forbidden") || (model.tab === "retirados" && model.pickups.status === "forbidden");
  const count =
    noAccess
      ? ""
      : model.tab === "veiculos"
      ? `${model.funnelStage ? formatCountDash(model.funnelProcessesTotal) : formatCountDash(model.funnel.total)} veículos`
      : model.tab === "liberados"
        ? model.released.loading ? "…" : `${model.released.status === "ready" ? model.released.total : "—"} veículos`
        : model.tab === "retirados"
        ? model.pickups.loading ? "…" : model.pickups.status === "ready" ? `${model.pickups.total} ${model.pickups.total === 1 ? "veículo" : "veículos"}` : "— veículos"
        : model.tab === "cancelados"
        ? `${formatCountDash(model.summary?.cancelled ?? null)} leilões`
        : `${model.filter ? `${model.eventsTotal} de ${formatCountDash(model.summary?.active ?? null)}` : formatCountDash(model.summary?.active ?? null)} leilões`;
  const tabCount = (key: LeiloesTab): string => {
    if (key === "ativos") return formatCountDash(model.summary?.active ?? null);
    if (key === "cancelados") return formatCountDash(model.summary?.cancelled ?? null);
    if (key === "liberados") return formatCountDash(model.funnel.stages.find((stage) => stage.status === "AUCTION_CLOSED")?.count ?? null);
    // Os retirados só são contados com a aba aberta: antes disso, nenhum número.
    if (key === "retirados") return model.pickups.counts.all === null ? "" : String(model.pickups.counts.all);
    return formatCountDash(model.funnel.total);
  };
  // Sem as chaves da rota, a aba some; quem chega pelo endereço vê "Acesso não permitido".
  const tabs = TABS.filter((item) => item.key !== "retirados" || model.pickups.canRead);
  return (
    <div className="pat-table__topbar">
      <div className="pat-os-tabs" role="group" aria-label="O que mostrar">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            className={item.key === model.tab ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
            aria-pressed={item.key === model.tab}
            onClick={() => model.onTab(item.key)}
          >
            {item.label} <span style={{ opacity: 0.88, marginLeft: 2, fontVariantNumeric: "tabular-nums" }}>{tabCount(item.key)}</span>
          </button>
        ))}
      </div>
      {model.tab === "ativos" && !noAccess ? (
        <select
          className="pat-btn"
          aria-label="Situação do leilão"
          value={model.filter?.filters.situation ?? ""}
          onChange={(event) => {
            const situation = AUCTION_LIST_SITUATIONS.find(({ value }) => value === event.currentTarget.value);
            if (!situation) {
              model.onClearFilter();
              return;
            }
            model.onFilter({ key: situation.key, label: situation.label, filters: { situation: situation.value } });
          }}
        >
          <option value="">Todas as situações</option>
          {AUCTION_LIST_SITUATIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      ) : null}
      <span className="pat-table__count">{model.loading ? "…" : count}</span>
    </div>
  );
}

const AUCTION_LIST_SITUATIONS = [
  { value: "draft", key: "prep", label: "Em preparação" },
  { value: "published", key: "pub", label: "Lote preparado" },
  { value: "passed", key: "data-passou", label: "Data já passou" },
] as const;

// =============================== Chip do filtro ativo ===============================

export function LeiloesFilterChip({ model }: { readonly model: LeiloesViewModel }) {
  if (!model.filter) return null;
  return (
    <div className="pat-filtro-chip-bar">
      <span className="pat-filtro-chip" data-filtro-ativo="">
        Filtro: {model.filter.label}
        <button type="button" aria-label="Limpar filtro" title="Limpar filtro" onClick={model.onClearFilter}>
          <X size={11} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

// =============================== Colunas + detalhe da lista de leilões ===============================

export function eventColumns(model: LeiloesViewModel): DenseColumn<AuctionEventListItem>[] {
  const today = model.today;
  return [
    {
      key: "alerta",
      header: "",
      width: 30,
      render: (item) => {
        const alerts = eventAlerts(item, today, lotAlreadySent(model, item));
        if (alerts.length === 0) return null;
        return (
          <span style={{ color: TOKEN.warning }} title={alerts.join(" · ")} aria-label={`Atenção: ${alerts.join("; ")}`}>
            <AlertTriangle size={15} aria-hidden="true" />
          </span>
        );
      },
    },
    { key: "nome", header: "Nome", sortable: true, sortValue: (item) => item.name, render: (item) => <span className="leiloes-event-name">{item.name}</span> },
    {
      key: "auctionOn",
      header: "Data do leilão",
      width: "var(--leiloes-col-data, 170px)",
      sortable: true,
      tabular: true,
      sortValue: (item) => item.auctionOn,
      render: (item) => {
        const rel = relativeDate(item, today);
        return (
          <span>
            <span>{formatDateBr(item.auctionOn)}</span>
            {rel ? <span className="leiloes-data-relativa">{rel}</span> : null}
          </span>
        );
      },
    },
    { key: "classificacao", header: "Classificação", width: "var(--leiloes-col-classe, 124px)", render: (item) => <ClassificationChip item={item} /> },
    { key: "situacao", header: "Situação", width: "var(--leiloes-col-situacao, 176px)", render: (item) => <SituationChip item={item} today={today} /> },
    { key: "filial", header: "Filial", width: "var(--leiloes-col-filial, 108px)", render: (item) => item.branchName ?? <span style={{ color: NEUTRAL_FG }}>—</span> },
    { key: "veiculos", header: "Veículos", width: "var(--leiloes-col-total, 72px)", align: "right", tabular: true, render: (item) => formatCountDash(item.lotCount) },
  ];
}

export function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}:</span> <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

function classificationLabelFor(classification: AuctionClassification | null, legacy: string | null): string {
  if (classification === "CONSERVED") return "Conservado";
  if (classification === "SCRAP") return "Sucata";
  if (classification === "UNRECOVERABLE") return "Inservível";
  return legacy ? "Aguardando correspondência" : "Não definida";
}

export function EventDetail({ model, item }: { readonly model: LeiloesViewModel; readonly item: AuctionEventListItem }) {
  const detail = model.detail && model.detail.eventId === item.id ? model.detail : null;
  const situation = computeAuctionSituation(item.status, item.auctionOn, model.today);
  const alerts = eventAlerts(item, model.today, lotAlreadySent(model, item));
  // Os retirados não entram no lote; antes do detalhe chegar vale a contagem da lista.
  // Com o lote lido só em parte, contar as linhas daria menos: vale a contagem da lista.
  const vehicleCount = detail && !detail.loading && detail.lots.length > 0 && detail.lots.length >= detail.lotsTotal ? detail.lots.filter(isActiveEventLot).length : item.lotCount;
  return (
    <div className="pat-ab-detail-content leiloes-event-detail">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <div className="dcol-tit">
            <Gavel size={14} aria-hidden="true" /> Leilão
          </div>
          <Field label="Nome">{item.name}</Field>
          <Field label="Classificação">{classificationLabelFor(item.classification, item.legacyClassificationLabel)}</Field>
          <Field label="Situação">{auctionEventSituationLabel(situation)}{item.status === "PUBLISHED" && item.publishedAt ? ` em ${formatDateTimeBr(item.publishedAt)}` : ""}</Field>
          <Field label="Filial">{item.branchName ?? "—"}</Field>
          {alerts.length > 0 ? (
            <Field label="Atenção">
              <span style={{ color: TOKEN.warning }}>{alerts.join(" · ")}</span>
            </Field>
          ) : null}
        </div>
        <div className="pat-ab-detail-col leiloes-event-dates">
          <div className="dcol-tit">
            <Clock size={14} aria-hidden="true" /> Datas
          </div>
          <Field label="Data do leilão">{formatDateBr(item.auctionOn)}</Field>
          <Field label="Data do edital">{item.edictOn ? formatDateBr(item.edictOn) : "Sem edital ainda"}</Field>
          <Field label="Cadastrado em">{formatDateTimeBr(item.createdAt)}</Field>
          <Field label="Última alteração">{formatDateTimeBr(item.updatedAt)} (versão {item.version})</Field>
        </div>
        <div className="pat-ab-detail-col leiloes-event-history">
          <div className="dcol-tit">
            <History size={14} aria-hidden="true" /> Histórico de alterações
          </div>
          <EventHistory detail={detail} onRetry={model.onRetryLots} />
        </div>
      </div>
      <EventLotTable key={item.id} eventId={item.id} access={item.status === "CANCELLED" ? undefined : model.lotAccess} detail={detail} lotCount={item.lotCount} onMore={model.onMoreLots} onRetry={model.onRetryLots} />
      {item.status !== "CANCELLED" && model.lotAccess && detail && !detail.loading && detail.lotsError !== "forbidden" ? <EventResultBatch eventId={item.id} access={model.lotAccess} lots={detail.lots} /> : null}
      {item.status !== "CANCELLED" && model.lotAccess ? <EventResultImport eventId={item.id} access={model.lotAccess} /> : null}
      <EnvioLeiloeiro model={model} item={item} vehicleCount={vehicleCount} />
      <EventActions model={model} item={item} situation={situation} />
    </div>
  );
}

function EventHistory({ detail, onRetry }: { readonly detail: LeiloesViewModel["detail"]; readonly onRetry: () => void }) {
  if (!detail || detail.loading) return <p className="rnota">Carregando o histórico…</p>;
  if (detail.historyFailed) return (
    <div role="alert" className="leiloes-envio__erro">
      <span>Não foi possível carregar o histórico.</span>
      <button type="button" className="pat-btn" onClick={onRetry}>Tentar de novo</button>
    </div>
  );
  if (detail.changes.length === 0) return <p className="rnota">Sem alterações registradas.</p>;
  return (
    <ul className="hist">
      {detail.changes.slice(0, 3).map((change) => (
        <li key={change.id}>
          <span className="v">v{change.version}</span>
          <span>
            <b>{change.version > 1 ? "Dados corrigidos" : "Leilão cadastrado"}</b>
            {change.reason ? ` · Motivo: "${change.reason}"` : ""}
            <small>{formatDateTimeBr(change.createdAt)} · por um usuário da organização</small>
          </span>
        </li>
      ))}
    </ul>
  );
}

type EventLotTableProps = { readonly detail: LeiloesViewModel["detail"]; readonly lotCount: number | null; readonly onMore: () => void; readonly onRetry: () => void };

function isActiveEventLot(lot: AuctionLotRow): boolean {
  return lot.status === "PLANNED" && !lot.withdrawnAt;
}

function eventLotWithdrawalLabel(lot: AuctionLotRow): string | undefined {
  if (!lot.withdrawnAt) return undefined;
  const reason = lot.withdrawReason === "owner_settled_before_auction" ? ": débitos quitados" : "";
  return `Retirado do leilão${reason} em ${formatDateBr(lot.withdrawnAt)}`;
}

const eventLotColumns: readonly DenseColumn<AuctionLotRow>[] = [
  { key: "placa", header: "Placa", width: 90, render: (lot) => lot.plate ?? "—" },
  { key: "veiculo", header: "Veículo", render: (lot) => lot.vehicleLabel ?? "—" },
  { key: "classe", header: "Classe", render: (lot) => lot.processRestricted ? "—" : lot.classificationLabel ?? "—" },
  { key: "situacao", header: "Situação", render: (lot) => {
    if (lot.processRestricted) return <span><Lock size={12} aria-hidden="true" /> Veículo de outro pátio</span>;
    if (lot.closeReason === "DESERTED") return <Chip tone="warning">De volta ao pátio</Chip>;
    const withdrawal = eventLotWithdrawalLabel(lot);
    if (withdrawal) return (
      <>
        <span className="leiloes-retirada-completa">{withdrawal}</span>
        <span className="leiloes-retirada-curta">{lot.withdrawReason === "owner_settled_before_auction" ? "Débitos quitados" : "Retirado"}</span>
      </>
    );
    if (!isActiveEventLot(lot)) return <Chip tone="default">Cancelado</Chip>;
    return <Chip tone={lot.restrictionAlerts.length > 0 ? "warning" : "info"}>{lot.restrictionAlerts.length > 0 ? "Com alerta" : "No lote"}</Chip>;
  } },
];

function EventLotTable({ eventId, access, detail, lotCount, onMore, onRetry }: EventLotTableProps & { readonly eventId: string; readonly access?: EventLotAccess }) {
  const [openLotId, setOpenLotId] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const canAct = Boolean(access && (access.canRecordResult || access.canWithdraw));
  const sectionTitle = "Veículos do leilão";
  if (!detail || detail.loading) {
    return (
      <section className="leiloes-lote" aria-label={sectionTitle} aria-busy="true">
        <div className="leiloes-lote__top">{sectionTitle}</div>
        <p className="rnota"><span className="pat-skel" style={{ width: 160, height: 12 }} /></p>
      </section>
    );
  }
  if (detail.lotsError) {
    return (
      <section className="leiloes-lote" aria-label={sectionTitle}>
        <div className="leiloes-lote__top">{sectionTitle}</div>
        {detail.lotsError === "forbidden" ? (
          <p className="rnota">Acesso não permitido. O seu perfil não vê os veículos deste leilão.</p>
        ) : (
          <div role="alert" className="leiloes-envio__erro">
            <span>Não foi possível carregar os veículos do leilão.</span>
            <button type="button" className="pat-btn" onClick={onRetry}>Tentar de novo</button>
          </div>
        )}
      </section>
    );
  }
  const activeCount = detail.lots.filter(isActiveEventLot).length;
  const desertedCount = detail.lots.filter((lot) => lot.closeReason === "DESERTED").length;
  const withdrawnCount = detail.lots.filter((lot) => Boolean(lot.withdrawnAt)).length;
  const partial = detail.lots.length < detail.lotsTotal;
  return (
    <section className="leiloes-lote" aria-label={sectionTitle}>
      <div className="leiloes-lote__top">
        {sectionTitle}{" "}
        {partial ? (
          <span>{lotCount === null ? "" : `${lotCount} no lote · `}{detail.lots.length} de {detail.lotsTotal} na lista</span>
        ) : (
          <span>{activeCount} no lote{desertedCount > 0 ? ` · ${desertedCount} de volta ao pátio` : ""}{withdrawnCount > 0 ? ` · ${withdrawnCount} retirado${withdrawnCount === 1 ? "" : "s"}` : ""}</span>
        )}
      </div>
      {done ? <div role="status"><Alert title="Feito">{done}</Alert></div> : null}
      {detail.lotsTotal === 0 ? (
        <p className="rnota">Nenhum veículo foi incluído neste leilão.</p>
      ) : (
        <DenseTable
          rows={detail.lots}
          keyForRow={(lot) => lot.id}
          columns={eventLotColumns}
          sort={null}
          onSort={() => undefined}
          isRowExpandable={(lot) => !lot.processRestricted}
          expandedKey={openLotId}
          onRowClick={(lot) => { setDone(null); setOpenLotId(openLotId === lot.id ? null : lot.id); }}
          cellTitle={(lot, key) => {
            if (key === "veiculo") return lot.vehicleLabel ?? undefined;
            if (key === "situacao") return eventLotWithdrawalLabel(lot);
          }}
          renderDetail={(lot) => (
            <div className="pat-ab-detail-content">
              <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                <div className="pat-ab-detail-col">
                  <Field label="Tipo">{lot.vehicleTypeName ?? "—"}</Field>
                  <Field label="Entrada no pátio">{formatDateBr(lot.enteredAt)}</Field>
                </div>
                <div className="pat-ab-detail-col">
                  {lot.closedAt ? <Field label="Resultado em">{formatDateBr(lot.closedAt)}</Field> : null}
                  {lot.withdrawnAt ? <Field label="Retirado em">{formatDateBr(lot.withdrawnAt)}</Field> : null}
                  {lot.withdrawReason === "owner_settled_before_auction" ? <Field label="Motivo">Débitos quitados</Field> : null}
                  <Field label="Alertas">{lot.restrictionAlerts.join(" · ") || "Nada registrado"}</Field>
                </div>
              </div>
              {access && isActiveEventLot(lot) ? <EnviadoPorFora context={access.context} eventId={eventId} lotId={lot.id} /> : null}
              {canAct && access && isActiveEventLot(lot) ? (
                <EventLotActions eventId={eventId} lot={lot} access={access} onDone={(message) => { setOpenLotId(null); setDone(message); }} />
              ) : null}
            </div>
          )}
        />
      )}
      {partial ? (
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn" disabled={detail.loadingMore} onClick={onMore}>
            {detail.loadingMore ? "Carregando…" : detail.moreFailed ? "Tentar de novo" : "Carregar mais"}
          </button>
          {detail.moreFailed ? <span className="acao-dica" role="alert">Não foi possível carregar mais veículos.</span> : null}
        </div>
      ) : null}
    </section>
  );
}

function EventActions({ model, item, situation }: { readonly model: LeiloesViewModel; readonly item: AuctionEventListItem; readonly situation: ReturnType<typeof computeAuctionSituation> }) {
  if (item.status === "CANCELLED") {
    return (
      <div className="pat-ab-detail-actions">
        <EnvioAcoes model={model} item={item} />
        <span className="acao-dica">Leilão cancelado{item.cancelledAt ? ` em ${formatDateTimeBr(item.cancelledAt)}` : ""}.{item.cancelledReason ? ` Motivo: ${item.cancelledReason}.` : ""} O histórico e os veículos ficam guardados.</span>
      </div>
    );
  }
  if (!model.access.manage) {
    return (
      <div className="pat-ab-detail-actions">
        <EnvioAcoes model={model} item={item} />
        <span className="acao-dica">As ações do leilão ficam com quem tem a alçada de gestão de leilões.</span>
      </div>
    );
  }
  return (
    <div className="pat-ab-detail-actions">
      <EnvioAcoes model={model} item={item} />
      {/* O servidor só aceita incluir em leilão em preparação e com a data por vir. */}
      {item.status === "DRAFT" && item.auctionOn >= model.today ? (
        <button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onIncluir(item)}>
          <Plus size={14} aria-hidden="true" /> Incluir veículos
        </button>
      ) : null}
      <button type="button" className="pat-btn" onClick={() => model.onCorrigir(item)}>
        <PencilLine size={14} aria-hidden="true" /> {item.status === "PUBLISHED" ? "Corrigir dados (pede motivo)" : "Corrigir dados"}
      </button>
      {situation !== "passed" ? (
        <button type="button" className="pat-btn pat-btn--perigo" onClick={() => model.onCancelar(item)}>
          <X size={14} aria-hidden="true" /> Cancelar leilão
        </button>
      ) : null}
      <span className="acao-dica">Cancelar pede motivo e não é possível depois de uma venda efetiva.</span>
    </div>
  );
}

// =============================== Tabela de leilões (linha que abre o detalhe) ===============================

export function EventsTable({ model, rows }: { readonly model: LeiloesViewModel; readonly rows: readonly AuctionEventListItem[] }) {
  const table = useRef<HTMLDivElement>(null);
  const selectedAuctionId = model.selectedAuctionId;
  const reveal = Boolean(selectedAuctionId && selectedAuctionId === model.openId && rows.some((row) => row.id === selectedAuctionId));
  useEffect(() => {
    if (!reveal) return;
    table.current?.querySelector("tr.pat-ab-row[aria-expanded='true']")?.scrollIntoView?.({ block: "start" });
  }, [reveal, selectedAuctionId]);
  return (
    <div className="leiloes-event-table" ref={table}>
      <DenseTable
        rows={rows}
        keyForRow={(item) => item.id}
        columns={eventColumns(model)}
        sort={null}
        onSort={() => undefined}
        onRowClick={(item) => model.onToggleRow(item.id)}
        expandedKey={model.openId}
        detailColumnWidth="var(--leiloes-col-detalhe, 40px)"
        renderDetail={(item) => <EventDetail model={model} item={item} />}
        cellTitle={(item, key) => (key === "nome" ? item.name : undefined)}
      />
    </div>
  );
}

// =============================== Aba "Veículos no funil" ===============================

export function FunnelStageBar({ model }: { readonly model: LeiloesViewModel }) {
  const items: ProportionBarItem[] = AUCTION_FUNNEL_STAGES.map((stage) => {
    const count = model.funnel.stages.find((entry) => entry.status === stage.status)?.count ?? null;
    return {
      key: stage.status,
      label: stage.label,
      value: count,
      displayValue: formatCountDash(count),
      color: TOKEN[STAGE_TONE[stage.status] ?? "info"],
      ariaLabel: `${stage.label}: ${formatCountDash(count)} — filtrar o funil`,
    };
  });
  return <ProportionBars items={items} ariaLabel="Veículos por etapa do funil" pressedKey={model.funnelStage} onSelect={(stage) => model.onFunnelStage(model.funnelStage === stage ? null : stage)} />;
}

export function AptosBlock({ model }: { readonly model: LeiloesViewModel }) {
  const total = model.funnel.eligibleWithoutLot.total;
  return (
    <button type="button" className="leiloes-aptos" aria-pressed={model.aptosActive} onClick={model.onAptos}>
      <span className="leiloes-aptos__n">{formatCountDash(total)}</span>
      <span className="leiloes-aptos__l">Aptos sem leilão</span>
      <span className="leiloes-aptos__h">veículos elegíveis que ainda não entraram num leilão</span>
    </button>
  );
}

function funnelProcessColumns(): DenseColumn<AuctionFunnelProcessRow>[] {
  return [
    { key: "placa", header: "PLACA", width: 100, render: (row) => <strong className="pat-mono">{row.plate ?? "—"}</strong> },
    { key: "veiculo", header: "VEÍCULO", render: (row) => <span title={row.vehicleLabel}>{row.vehicleLabel}{row.vehicleTypeName ? <span style={{ color: NEUTRAL_FG }}> · {row.vehicleTypeName}</span> : null}</span> },
    { key: "situacao", header: "SITUAÇÃO", width: 168, render: (row) => <Chip tone={STAGE_TONE[row.status] ?? "warning"}>{row.statusLabel}</Chip> },
    { key: "leilao", header: "LEILÃO", render: (row) => (row.auctionEventName ? <span title={row.auctionEventName}>{row.auctionEventName}</span> : <span style={{ color: NEUTRAL_FG }}>Sem leilão</span>) },
    { key: "entrada", header: "ENTRADA", width: 108, tabular: true, render: (row) => <span className="pat-mono">{formatDateBr(row.enteredAt)}</span> },
    { key: "dias", header: "DIAS", width: 64, align: "right", tabular: true, render: (row) => <strong>{formatCountDash(row.daysInYard)}</strong> },
  ];
}

export function FunnelProcessTable({ model }: { readonly model: LeiloesViewModel }) {
  return (
    <DenseTable
      rows={model.funnelProcesses}
      keyForRow={(row) => row.id}
      columns={funnelProcessColumns()}
      sort={null}
      onSort={() => undefined}
      onRowClick={(row) => model.onToggleRow(row.id)}
      expandedKey={model.openId}
      renderDetail={(row) => (
        <div className="pat-ab-detail-content">
          <div className="pat-ab-detail-grid">
            <div className="pat-ab-detail-col">
              <div className="dcol-tit">
                <Car size={14} aria-hidden="true" /> Veículo
              </div>
              <Field label="Placa">{row.plate ?? "—"}</Field>
              <Field label="Veículo">{row.vehicleLabel}{row.vehicleTypeName ? ` · ${row.vehicleTypeName}` : ""}</Field>
              <Field label="Autoridade">{row.originAuthority || "—"}</Field>
            </div>
            <div className="pat-ab-detail-col">
              <div className="dcol-tit">
                <Gavel size={14} aria-hidden="true" /> Leilão
              </div>
              <Field label="Situação do processo">{row.statusLabel}</Field>
              <Field label="Leilão">{row.auctionEventName ?? "Ainda em nenhum leilão"}</Field>
            </div>
            <div className="pat-ab-detail-col">
              <div className="dcol-tit">
                <Warehouse size={14} aria-hidden="true" /> Custódia
              </div>
              <Field label="Entrada">{formatDateBr(row.enteredAt)}</Field>
              <Field label="Dias no pátio">{formatCountDash(row.daysInYard)}</Field>
            </div>
          </div>
          <div className="pat-ab-detail-actions">
            <span className="acao-dica">As ações do leilão de cada processo continuam no dossiê do processo.</span>
          </div>
        </div>
      )}
    />
  );
}

export function FunnelTab({ model }: { readonly model: LeiloesViewModel }) {
  return (
    <div className="leiloes-funil">
      <div className="leiloes-funil__topo">
        <FunnelStageBar model={model} />
        <AptosBlock model={model} />
      </div>
      {model.funnelStage || model.aptosActive ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip" data-filtro-ativo="">
            Filtro: {model.aptosActive ? "Aptos sem leilão" : stageLabel(model.funnelStage)}
            <button type="button" aria-label="Limpar filtro" title="Limpar filtro" onClick={() => model.onFunnelStage(null)}>
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        </div>
      ) : null}
      {model.funnelProcesses.length > 0 ? (
        <FunnelProcessTable model={model} />
      ) : (
        <StatePanel tone="empty" embedded title="Nenhum processo em leilão" detail="Nenhum veículo nesta etapa do funil. Um processo torna-se elegível a leilão no dossiê, em custódia ativa." />
      )}
    </div>
  );
}

function stageLabel(stage: string | null): string {
  return AUCTION_FUNNEL_STAGES.find((entry) => entry.status === stage)?.label ?? "Etapa";
}

// =============================== Aba "Liberados por leilão" (06L) ===============================
// Veículos de leilão consumado (AUCTION_CLOSED), a lista que o servidor entrega paginada. Linha de uma altura, sem
// botão, que abre o detalhe embaixo com "Abrir dossiê" (D-PADRAO-BLOCOS-CLICAVEIS). Sem proprietário (dado pessoal
// fica no dossiê) e sem "Saída": a data de saída só existe depois da entrega ao arrematante (M06-05).

// Abaixo desta largura (cartão da aparência C ao lado do painel), Lacre e Lote/leilão saem da linha: seguem no detalhe.
const RELEASED_NARROW_PX = 560;

function releasedColumns(narrow: boolean): DenseColumn<AuctionReleasedRow>[] {
  const all: DenseColumn<AuctionReleasedRow>[] = [
    { key: "placa", header: "PLACA", width: 92, render: (row) => <strong className="pat-mono">{row.plate ?? "—"}</strong> },
    { key: "lacre", header: "LACRE", width: 96, render: (row) => <span className="pat-mono" title={row.sealNumber ?? undefined}>{row.sealNumber ?? "—"}</span> },
    { key: "veiculo", header: "VEÍCULO", render: (row) => <span title={row.vehicleLabel}>{row.vehicleLabel}</span> },
    { key: "lote", header: "LOTE/LEILÃO", render: (row) => (row.auctionEventName ? <span title={row.auctionEventName}>{row.auctionEventName}</span> : <span style={{ color: NEUTRAL_FG }}>—</span>) },
    { key: "entrada", header: "ENTRADA", width: 92, tabular: true, render: (row) => <span className="pat-mono">{formatDateBr(row.enteredAt)}</span> },
    { key: "dias", header: "DIAS", width: 76, align: "right", tabular: true, render: (row) => <strong title={String(row.daysInYard ?? "")}>{formatCountDash(row.daysInYard)}</strong> },
  ];
  return narrow ? all.filter((column) => column.key !== "lacre" && column.key !== "lote") : all;
}

export function ReleasedProcessTable({ model, narrow }: { readonly model: LeiloesViewModel; readonly narrow: boolean }) {
  const { released } = model;
  const totalPages = Math.max(1, Math.ceil(released.total / released.pageSize));
  const pageStart = (released.page - 1) * released.pageSize + 1;
  const pageEnd = Math.min(released.total, pageStart + released.rows.length - 1);
  return (
    <>
      <DenseTable
        rows={released.rows}
        keyForRow={(row) => row.id}
        columns={releasedColumns(narrow)}
        sort={null}
        onSort={() => undefined}
        onRowClick={(row) => model.onToggleRow(row.id)}
        expandedKey={model.openId}
        renderDetail={(row) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
              <div className="pat-ab-detail-col">
                <div className="dcol-tit">
                  <Car size={14} aria-hidden="true" /> Veículo
                </div>
                <Field label="Placa">{row.plate ?? "—"}</Field>
                <Field label="Lacre">{row.sealNumber ?? "—"}</Field>
                <Field label="Veículo">{row.vehicleLabel}</Field>
                <Field label="Autoridade solicitante">{row.originAuthority || "—"}</Field>
              </div>
              <div className="pat-ab-detail-col">
                <div className="dcol-tit">
                  <Gavel size={14} aria-hidden="true" /> Leilão
                </div>
                <Field label="Situação do processo">{row.statusLabel || "—"}</Field>
                <Field label="Lote/leilão">{row.auctionEventName ?? "—"}</Field>
              </div>
              <div className="pat-ab-detail-col">
                <div className="dcol-tit">
                  <Warehouse size={14} aria-hidden="true" /> Custódia
                </div>
                <Field label="Entrada">{formatDateBr(row.enteredAt)}</Field>
                <Field label="Dias no pátio">{formatCountDash(row.daysInYard)}</Field>
                <Field label="Setor · UOP">{row.sectorUop ?? "—"}</Field>
              </div>
            </div>
            <div className="pat-ab-detail-actions">
              <Link to={`/patios/processos/${encodeURIComponent(row.id)}`} className="pat-btn pat-btn--primary">
                Abrir dossiê
              </Link>
              <span className="acao-dica">As ações do processo ficam no dossiê.</span>
            </div>
          </div>
        )}
      />
      <div style={{ padding: "0 16px 12px" }}>
        <DenseListPagination
        page={released.page}
        pageSize={released.pageSize}
        pageSizeOptions={[released.pageSize]}
        total={released.total}
        totalPages={totalPages}
        pageStart={pageStart}
        pageEnd={pageEnd}
        onPageChange={released.onPage}
        onPageSizeChange={() => undefined}
        />
      </div>
    </>
  );
}

export function ReleasedTab({ model }: { readonly model: LeiloesViewModel }) {
  const { released } = model;
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) setNarrow(width < RELEASED_NARROW_PX);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  let body: ReactNode;
  if (released.status === "forbidden") {
    body = <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O seu perfil não tem permissão para ver os veículos liberados por leilão. Peça acesso ao administrador da organização." />;
  } else if (released.loading && released.rows.length === 0) {
    body = <LeiloesSkeleton label="Carregando os veículos liberados por leilão…" />;
  } else if (released.status === "error") {
    body = (
      <StatePanel
        tone="error"
        embedded
        title="Não foi possível carregar os veículos liberados"
        detail="Verifique a conexão e tente novamente. Se o problema continuar, avise o suporte da organização."
        actions={<button type="button" className="pat-btn pat-btn--primary" onClick={() => released.onRetry()}>Tentar novamente</button>}
      />
    );
  } else if (released.rows.length === 0) {
    body = <StatePanel tone="empty" embedded title="Nenhum veículo liberado por leilão" detail="Os veículos de leilões já concluídos aparecem aqui, do mais recente ao mais antigo." />;
  } else {
    body = <ReleasedProcessTable model={model} narrow={narrow} />;
  }
  return (
    <div data-aba="liberados" ref={ref}>
      {released.stale ? <StaleDataBanner lastUpdatedAt={released.lastUpdatedAt} onRetry={() => released.onRetry()} /> : null}
      {body}
    </div>
  );
}

// =============================== Estados §7 ===============================

export function LeiloesStateBanner({ model }: { readonly model: LeiloesViewModel }) {
  if (model.stale) return <StaleDataBanner lastUpdatedAt={model.lastUpdatedAt} onRetry={() => model.onRetry()} />;
  return null;
}

export function LeiloesSkeleton({ label = "Carregando os leilões…" }: { readonly label?: string }) {
  return (
    <div className="pat-table" aria-busy="true">
      <div className="pat-table__topbar">
        <span className="pat-skel" style={{ width: 320, height: 30 }} />
        <span className="pat-skel" style={{ width: 120, height: 14 }} />
      </div>
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <div key={index} className="leiloes-sk-linha">
          <span className="pat-skel" style={{ flex: 1, height: 12 }} />
          <span className="pat-skel" style={{ width: 120, height: 12 }} />
          <span className="pat-skel" style={{ width: 100, height: 18, borderRadius: 99 }} />
        </div>
      ))}
      <span className="ps-sr" role="status">{label}</span>
    </div>
  );
}

/** O corpo da lista: carregando, acesso negado, erro, vazio ou a tabela — um estado por vez (§7). */
export function LeiloesListBody({ model }: { readonly model: LeiloesViewModel }) {
  if (model.status === "forbidden") {
    return <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O seu perfil não tem permissão para ver os leilões. Peça acesso ao administrador da organização." />;
  }
  if (model.tab === "liberados") return <ReleasedTab model={model} />;
  if (model.tab === "retirados") return <RetiradosPanel model={model} />;
  if (model.loading && model.events.length === 0 && model.tab !== "veiculos") return <LeiloesSkeleton />;
  if (model.status === "error") {
    return (
      <StatePanel
        tone="error"
        embedded
        title="Não foi possível carregar os leilões"
        detail="Verifique a conexão e tente novamente. Se o problema continuar, avise o suporte da organização."
        actions={<button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onRetry()}>Tentar novamente</button>}
      />
    );
  }
  if (model.tab === "veiculos") return <FunnelTab model={model} />;
  const rows = model.events;
  if (rows.length === 0) {
    if (model.tab === "cancelados") return <StatePanel tone="empty" embedded title="Nenhum leilão cancelado" detail="Os leilões cancelados ficam aqui, com o motivo e o histórico." />;
    if (model.filter) return <StatePanel tone="empty" embedded title="Nenhum leilão com este filtro" detail="Limpe o filtro para ver a lista inteira." />;
    return (
      <StatePanel
        tone="empty"
        embedded
        title="Nenhum leilão cadastrado"
        detail="Cadastre o primeiro leilão com o nome, a data e a classificação. Depois, inclua os veículos aptos na data do leilão."
        actions={model.access.manage ? <button type="button" className="pat-btn pat-btn--primary" onClick={model.onNovo}><Plus size={14} aria-hidden="true" /> Novo leilão</button> : undefined}
      />
    );
  }
  return (
    <>
      <LeiloesFilterChip model={model} />
      <EventsTable model={model} rows={rows} />
      <p className="leiloes-legenda">
        <AlertTriangle size={12} aria-hidden="true" /> falta algo para preparar o lote (classe ou veículos); o motivo aparece ao abrir o leilão
      </p>
    </>
  );
}

/** A lista completa (barra de abas + corpo) — A e B compartilham. */
export function LeiloesListCard({ model }: { readonly model: LeiloesViewModel }) {
  return (
    <div className="pat-table">
      <LeiloesToolbar model={model} />
      <LeiloesListBody model={model} />
    </div>
  );
}

// =============================== Peças analíticas (aparência B) ===============================

export function monthsColumnItems(model: LeiloesViewModel): ColumnBarsItem[] {
  return (model.summary?.byMonth ?? []).map((entry) => ({
    key: `mes-${entry.month}`,
    label: monthShort(entry.month),
    ariaLabel: `${monthShort(entry.month)}: ${entry.events} leilões e ${entry.lots} veículos — filtrar a lista`,
    value: entry.lots,
    bars: [{ tone: "inflow", value: entry.lots }],
  }));
}

export function monthRange(month: string): { from: string; to: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return { from: `${m[1]}-${m[2]}-01`, to: `${m[1]}-${m[2]}-${String(last).padStart(2, "0")}` };
}

export function monthShort(month: string): string {
  const names = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  return `${names[Number(m[2]) - 1] ?? month}/${m[1].slice(2)}`;
}

const CLASSIFICATION_TONE: Readonly<Record<AuctionClassification, ToneKey>> = { CONSERVED: "success", SCRAP: "warning", UNRECOVERABLE: "audit" };

export function classesSegments(model: LeiloesViewModel): CategoryDonutSegment[] {
  return (model.summary?.byClassification ?? []).map((entry) => ({
    key: entry.classification ?? "none",
    label: entry.classification ? classificationLabelFor(entry.classification, null) : "Sem classificação",
    count: entry.events,
    color: entry.classification ? TOKEN[CLASSIFICATION_TONE[entry.classification]] : TOKEN.pending,
  }));
}
