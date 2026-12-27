import { AlertTriangle, Ban, Bell, Check, FileText, Inbox, Info, MapPin, Plus, Printer } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { StaleDataBanner, StatusPill } from "../../../../components/patterns";
import { Alert, Input, Select, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { ApiError } from "../../../../services/api/client";
import {
  CHANNEL_OPTIONS,
  daysSince,
  formatInstantDate,
  isOpenDispatch,
  issueTimestamp,
  RESULT_OPTIONS,
  STATUS_TONES,
  todayBusinessDay,
  waitingTone,
} from "../notifications.adapter";
import { createDispatch, fetchProcessNotifications, fetchRecipientOptions, fetchToNotify, returnDispatch, voidDispatch } from "../notifications.service";
import type {
  DeliverySummary,
  DispatchResult,
  LoadStatus,
  NotificationChannel,
  NotificationDispatch,
  NotificationsApiContext,
  ProcessNotificationItem,
  RecipientOption,
} from "../notifications.types";
import { useNotificationDispatches } from "../useNotificationDispatches";
import { CorrigirEnderecoModal } from "./CorrigirEnderecoModal";
import { CartaEnvioPrint } from "./NotificacaoProprietarioDocument";
import { NotificationActions } from "./NotificationActions";
import { RegisterPerformedNotificationButton } from "./RegisterPerformedNotificationModal";

// B-LEG-M08-05b — painel COMPARTILHADO dos envios com AR (T1 na lista e T2 no dossiê): o histórico dos envios (nenhum é
// apagado; anular guarda o motivo), o selo "endereço antigo" no envio feito antes da correção, e as ações Registrar
// retorno, Novo envio, Imprimir carta, Corrigir endereço e Anular envio. As ações de envio só aparecem com
// `impound:notify`; "Corrigir endereço" só com a permissão da rota estreita (`parties:update_address`). O servidor é
// quem decide: a tela só esconde. Toda escrita relê a lista pela rota canônica (nada é montado no cliente).

const NOTE_MAX = 500;
const AR_MAX = 40;
const OTHER = "outro";

function newActionId(): string {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function failure(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "O seu perfil não pode registrar envios.";
    if (error.status === 409 && error.reason === "dispatch_open") return "Já há um envio aguardando retorno para esta pessoa.";
    if (error.status === 409 && error.reason === "return_already_registered") return "O retorno deste envio já foi registrado. Atualize a lista.";
    if (error.status === 409 && error.reason === "dispatch_voided") return "Este envio foi anulado. Atualize a lista.";
    if (error.status === 409 && error.reason === "process_in_auction") return "O veículo já está em leilão: não cabe novo envio da notificação inicial.";
    if (error.status === 422 && error.reason === "return_before_sent") return "A data do retorno não pode ser antes do envio.";
    if (error.status === 422 && error.reason === "recipient_without_address") return "Esta pessoa não tem endereço no cadastro: no canal postal a carta não sai.";
    if (error.status === 400) return "Confira os campos e tente de novo.";
    return error.safeMessage;
  }
  return fallback;
}

// Selos de resultado com o StatusPill da biblioteca; cores só por token.
type ResultTone = "aguardando" | "entregue" | "devolvida" | "anulado";
const RESULT_TONE: Record<ResultTone, { readonly bg: string; readonly fg: string }> = {
  aguardando: { bg: "var(--color-neutral-50)", fg: "var(--color-status-info)" },
  entregue: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  devolvida: { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
  anulado: { bg: "var(--color-neutral-50)", fg: "var(--text-muted)" },
};
function ResultPill({ tone, label, title }: { readonly tone: ResultTone; readonly label: string; readonly title?: string }) {
  return (
    <span className="nt-res" title={title}>
      <StatusPill sm label={label} bg={RESULT_TONE[tone].bg} fg={RESULT_TONE[tone].fg} />
    </span>
  );
}

// ── células da lista (T1 e T2) ──────────────────────────────────────────────────────────────────────────────
/** "Aguardando · N dias" (âmbar a partir de 15, vermelho acima de 20) ou o resultado do último retorno. */
export function DeliveryCell({ delivery, issued, channel, now }: { readonly delivery: DeliverySummary; readonly issued: boolean; readonly channel: NotificationChannel | null; readonly now?: Date }) {
  if (!issued) return <span className="pat-cell-muted">—</span>;
  if (delivery.dispatchCount === 0) {
    if (!delivery.detailed && channel === "POSTAL")
      return <span className="pat-cell-muted" title="Emitida antes do registro de envios. A data de emissão vale como data de envio.">Sem envio registrado</span>;
    return <span className="pat-cell-muted">{channel === "EDICT" ? "Publicada em edital" : "Sem carta"}</span>;
  }
  if (delivery.openDispatches > 0) {
    const days = daysSince(delivery.lastSentAt, now);
    return (
      <span className="nt-ret">
        <ResultPill tone="aguardando" label="Aguardando" />
        <strong className={`nt-dias nt-dias--${waitingTone(days)}`}>{days === null ? "—" : `${days} ${days === 1 ? "dia" : "dias"}`}</strong>
      </span>
    );
  }
  return (
    <span className="nt-ret">
      <ResultPill tone={delivery.returnedUndelivered ? "devolvida" : "entregue"} label={delivery.lastResultLabel ?? "—"} />
      <small>{formatInstantDate(delivery.lastReturnedAt)}</small>
    </span>
  );
}

/** Motivos de atenção da linha (carta devolvida; AR sem retorno há mais de 20 dias). */
export function deliveryWarnings(delivery: DeliverySummary, now?: Date): string[] {
  const reasons: string[] = [];
  const days = delivery.openDispatches > 0 ? daysSince(delivery.lastSentAt, now) : null;
  if (days !== null && days > 20) reasons.push(`AR sem retorno há ${days} dias`);
  if (delivery.returnedUndelivered) reasons.push(`Carta devolvida: ${(delivery.lastResultLabel ?? "sem entrega").toLowerCase()}`);
  return reasons;
}

export function DeliveryAlert({ delivery, now }: { readonly delivery: DeliverySummary; readonly now?: Date }) {
  const reasons = deliveryWarnings(delivery, now);
  if (reasons.length === 0) return null;
  return (
    <span className="nt-alerta" title={reasons.join(" · ")} aria-label={`Atenção: ${reasons.join("; ")}`}>
      <AlertTriangle size={15} aria-hidden="true" />
    </span>
  );
}

// ── histórico ───────────────────────────────────────────────────────────────────────────────────────────────
function resultCell(dispatch: NotificationDispatch, now?: Date): ReactNode {
  if (dispatch.voidedAt) return <ResultPill tone="anulado" label="Anulado" title={dispatch.voidReason ?? undefined} />;
  if (!dispatch.returnedAt) {
    const days = daysSince(dispatch.sentAt, now);
    return (
      <span className="nt-ret">
        <ResultPill tone="aguardando" label="Aguardando" />
        <strong className={`nt-dias nt-dias--${waitingTone(days)}`}>{days === null ? "—" : `${days} ${days === 1 ? "dia" : "dias"}`}</strong>
      </span>
    );
  }
  return <ResultPill tone={dispatch.result === "DELIVERED" ? "entregue" : "devolvida"} label={dispatch.resultLabel ?? "—"} title={dispatch.resultNote ?? undefined} />;
}

function recipientText(dispatch: NotificationDispatch): string {
  return dispatch.recipient?.label ?? dispatch.recipient?.roleLabel ?? "sem destinatário";
}

function OldAddressSeal({ dispatch }: { readonly dispatch: NotificationDispatch }) {
  if (!dispatch.recipient?.hasAddress || dispatch.recipient.addressIsCurrent) return null;
  return (
    <span className="nt-selo" title="Endereço corrigido depois deste envio. A carta deste envio continua com o endereço usado nele.">
      endereço antigo
    </span>
  );
}

function DispatchTable({ items, now }: { readonly items: readonly NotificationDispatch[]; readonly now?: Date }) {
  return (
    <div className="nt-env">
      <div className="nt-env__t">
        <FileText size={14} aria-hidden="true" />
        Envios desta notificação
        <small>
          {items.length} {items.length === 1 ? "envio" : "envios"} · nenhum é apagado; anular guarda o motivo
        </small>
      </div>
      <table className="nt-env__tab">
        <colgroup>
          <col className="nt-env__c-n" />
          <col />
          <col className="nt-env__c-ar" />
          <col className="nt-env__c-data" />
          <col className="nt-env__c-data" />
          <col className="nt-env__c-res" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Nº</th>
            <th scope="col">DESTINATÁRIO</th>
            <th scope="col">Nº DO AR</th>
            <th scope="col">ENVIADO</th>
            <th scope="col">RETORNO</th>
            <th scope="col">RESULTADO</th>
          </tr>
        </thead>
        <tbody>
          {items.map((dispatch) => (
            <tr key={dispatch.id} data-envio={dispatch.sequence}>
              <td>
                <strong>{dispatch.sequence}</strong>
              </td>
              <td title={recipientText(dispatch)}>
                {recipientText(dispatch)} <OldAddressSeal dispatch={dispatch} />
              </td>
              <td>{dispatch.arNumber ? <span className="pat-mono">{dispatch.arNumber}</span> : <span className="pat-cell-muted">{dispatch.channelLabel}, sem AR</span>}</td>
              <td className="pat-mono">{formatInstantDate(dispatch.sentAt)}</td>
              <td className="pat-mono">{dispatch.returnedAt ? formatInstantDate(dispatch.returnedAt) : <span className="pat-cell-muted">—</span>}</td>
              <td>{resultCell(dispatch, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DispatchTimeline({ items, now }: { readonly items: readonly NotificationDispatch[]; readonly now?: Date }) {
  const steps: { readonly key: string; readonly tone: string; readonly title: string; readonly when: string; readonly detail: string }[] = [];
  for (const dispatch of [...items].reverse()) {
    steps.push({
      key: `${dispatch.id}:envio`,
      tone: "envio",
      title: `Envio nº ${dispatch.sequence}`,
      when: `${formatInstantDate(dispatch.sentAt)} · ${dispatch.channelLabel}`,
      detail: `${dispatch.arNumber ? `AR ${dispatch.arNumber}` : "sem AR"} · ${recipientText(dispatch)}`,
    });
    if (dispatch.voidedAt) steps.push({ key: `${dispatch.id}:anulado`, tone: "anulado", title: "Envio anulado", when: formatInstantDate(dispatch.voidedAt), detail: dispatch.voidReason ?? "" });
    else if (!dispatch.returnedAt) {
      const days = daysSince(dispatch.sentAt, now);
      steps.push({ key: `${dispatch.id}:aguardando`, tone: "aguardando", title: "Aguardando retorno", when: days === null ? "—" : `${days} dias desde o envio`, detail: "registre quando o AR voltar" });
    } else
      steps.push({
        key: `${dispatch.id}:retorno`,
        tone: dispatch.result === "DELIVERED" ? "entregue" : "devolvida",
        title: dispatch.resultLabel ?? "Retorno",
        when: `retorno em ${formatInstantDate(dispatch.returnedAt)}`,
        detail: dispatch.recipient?.hasAddress && !dispatch.recipient.addressIsCurrent ? "endereço corrigido depois" : (dispatch.resultNote ?? ""),
      });
  }
  return (
    <div className="nt-linha-tempo" role="list" aria-label="Linha do tempo dos envios">
      {steps.map((step) => (
        <div key={step.key} className="nt-lt" role="listitem">
          <span className="nt-lt__n">
            <i className={`nt-lt__ponto nt-lt__ponto--${step.tone}`} aria-hidden="true" />
            {step.title}
          </span>
          <strong>{step.when}</strong>
          <span>{step.detail}</span>
        </div>
      ))}
    </div>
  );
}

function NextStep({ items, now }: { readonly items: readonly NotificationDispatch[]; readonly now?: Date }) {
  const last = items.find((dispatch) => !dispatch.voidedAt);
  if (!last) return null;
  if (!last.returnedAt) {
    const days = daysSince(last.sentAt, now);
    if (days !== null && days > 20)
      return (
        <div className="nt-passo nt-passo--atencao">
          <AlertTriangle size={15} aria-hidden="true" />
          <div>
            <strong>AR sem retorno há {days} dias</strong>
            <span>Confira com os Correios. Se a carta não voltar, registre o retorno como "Outro" com a observação e siga para o edital complementar.</span>
          </div>
        </div>
      );
    const previous = items.find((dispatch) => dispatch.sequence < last.sequence && !dispatch.voidedAt);
    if (previous && previous.result && previous.result !== "DELIVERED")
      return (
        <div className="nt-passo">
          <Info size={15} aria-hidden="true" />
          <div>
            <strong>Envio nº {last.sequence} a caminho</strong>
            <span>O nº {previous.sequence} voltou ({(previous.resultLabel ?? "sem entrega").toLowerCase()}) e continua guardado com o endereço usado nele. Registre o retorno do nº {last.sequence} quando o AR voltar.</span>
          </div>
        </div>
      );
    return null;
  }
  if (last.result && last.result !== "DELIVERED")
    return (
      <div className="nt-passo nt-passo--atencao">
        <AlertTriangle size={15} aria-hidden="true" />
        <div>
          <strong>Carta devolvida ({(last.resultLabel ?? "sem entrega").toLowerCase()})</strong>
          <span>Corrija o endereço e faça um novo envio, ou siga para o edital complementar.</span>
        </div>
      </div>
    );
  return null;
}

type Form = "retorno" | "envio" | "anular" | null;
type Recipients = { readonly status: "idle" | "loading" | "error" } | { readonly status: "ready"; readonly options: readonly RecipientOption[] };

export type NotificationDispatchPanelProps = {
  readonly context: NotificationsApiContext;
  readonly processId: string;
  readonly notificationId: string;
  readonly canNotify: boolean;
  /** Resumo da linha (para a orientação do próximo passo e a notificação emitida antes do registro de envios). */
  readonly delivery?: DeliverySummary;
  /** "tabela" (A e C) ou "linha-do-tempo" (B). */
  readonly layout?: "tabela" | "linha-do-tempo";
  /** Propriedades à esquerda (o detalhe da lista); sem elas, o histórico ocupa a largura. */
  readonly properties?: ReactNode;
  readonly onChanged?: () => void;
  readonly now?: Date;
};

export function NotificationDispatchPanel({ context, processId, notificationId, canNotify, delivery, layout = "tabela", properties, onChanged, now }: NotificationDispatchPanelProps) {
  const { can } = usePermissions();
  const canCorrectAddress = can("parties:update_address");
  const { items, status, stale, refresh } = useNotificationDispatches(context, processId, notificationId);
  const today = todayBusinessDay();
  const [form, setForm] = useState<Form>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Recipients>({ status: "idle" });
  const [printFor, setPrintFor] = useState<string | null>(null);
  const [addressOpen, setAddressOpen] = useState(false);
  const [actionId, setActionId] = useState(newActionId);
  // retorno
  const [returnId, setReturnId] = useState("");
  const [returnedOn, setReturnedOn] = useState(today);
  const [result, setResult] = useState<DispatchResult>("DELIVERED");
  const [resultNote, setResultNote] = useState("");
  // novo envio
  const [channel, setChannel] = useState<NotificationChannel>("POSTAL");
  const [sentOn, setSentOn] = useState(today);
  const [recipientChoice, setRecipientChoice] = useState<string>(OTHER);
  const [recipientLabel, setRecipientLabel] = useState("");
  const [arNumber, setArNumber] = useState("");
  // anular
  const [voidId, setVoidId] = useState("");
  const [voidReason, setVoidReason] = useState("");

  const open = items.filter((item) => item.channel !== "PHONE_MESSAGE" && isOpenDispatch(item));
  const active = items.filter((dispatch) => !dispatch.voidedAt);
  const withRecipient = items.filter((dispatch) => dispatch.channel !== "PHONE_MESSAGE" && dispatch.recipient?.role);
  const options = recipients.status === "ready" ? recipients.options : [];
  const lastWithRole = active.find((dispatch) => dispatch.recipient?.role) ?? null;
  const addressTargets = lastWithRole ? options.filter((option) => option.role === lastWithRole.recipient?.role) : options.filter((option) => option.role === "OWNER");
  const addressTarget = addressTargets.length === 1 ? addressTargets[0]! : null;
  const chosen = options.find((option) => option.roleId === recipientChoice) ?? null;

  const loadRecipients = useCallback(() => {
    if (recipients.status !== "idle") return;
    setRecipients({ status: "loading" });
    fetchRecipientOptions(context, processId)
      .then((next) => {
        setRecipients({ status: "ready", options: next });
        const first = next.find((option) => option.role === "OWNER") ?? next[0];
        if (first) setRecipientChoice(first.roleId);
      })
      .catch(() => setRecipients({ status: "error" }));
  }, [context, processId, recipients.status]);

  useEffect(() => {
    if (form === "envio" || addressOpen) loadRecipients();
  }, [addressOpen, form, loadRecipients]);

  const toggle = (next: Form) => {
    setError(null);
    setActionId(newActionId());
    if (next === "retorno") setReturnId(open[0]?.id ?? "");
    if (next === "anular") setVoidId(active[0]?.id ?? "");
    setForm(form === next ? null : next);
  };

  const run = async (work: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setForm(null);
      setVoidReason("");
      setResultNote("");
      setArNumber("");
      await refresh();
      onChanged?.();
    } catch (caught) {
      setError(failure(caught, fallback));
    } finally {
      setBusy(false);
    }
  };

  const submitReturn = () =>
    run(
      () => returnDispatch(context, processId, notificationId, returnId, { returnedAt: issueTimestamp(returnedOn) ?? new Date().toISOString(), result, note: resultNote }),
      "Não foi possível registrar o retorno agora. Tente de novo.",
    );
  const submitDispatch = () =>
    run(
      () =>
        createDispatch(context, processId, notificationId, {
          channel,
          recipientRoleId: chosen?.roleId,
          recipientLabel: chosen ? undefined : recipientLabel,
          arNumber,
          clientActionId: actionId,
          sentAt: issueTimestamp(sentOn),
        }),
      "Não foi possível registrar o envio agora. Tente de novo.",
    );
  const submitVoid = () => run(() => voidDispatch(context, processId, notificationId, voidId, voidReason), "Não foi possível anular o envio agora. Tente de novo.");

  const returnReady = !busy && Boolean(returnId) && Boolean(returnedOn) && returnedOn <= today && (result !== "OTHER" || resultNote.trim().length > 0);
  const withoutAddress = channel === "POSTAL" && chosen !== null && !chosen.hasAddress;
  const dispatchReady = !busy && Boolean(sentOn) && sentOn <= today && !withoutAddress && (chosen !== null || recipientLabel.trim().length > 0);
  const voidReady = !busy && Boolean(voidId) && voidReason.trim().length > 0;

  let history: ReactNode;
  if (status === "loading") history = <Skeleton lines={3} />;
  else if (status === "forbidden") history = <div className="nt-aviso nt-aviso--atencao">O seu perfil não tem permissão para ver os envios desta notificação.</div>;
  else if (status === "error")
    history = (
      <div className="nt-aviso nt-aviso--erro" role="alert">
        Não foi possível carregar os envios desta notificação.{" "}
        <button type="button" className="pat-link" onClick={() => void refresh()}>
          Tentar novamente
        </button>
      </div>
    );
  else if (items.length === 0)
    history = (
      <div className="nt-aviso nt-aviso--info">
        <Info size={15} aria-hidden="true" />
        <span>
          {delivery && !delivery.detailed
            ? "Emitida antes do registro de envios. A data de emissão vale como 1º envio; o retorno pode ser registrado num novo envio."
            : "Nenhum envio registrado nesta notificação."}
        </span>
      </div>
    );
  else history = layout === "linha-do-tempo" ? <DispatchTimeline items={items} now={now} /> : <DispatchTable items={items} now={now} />;

  return (
    <div className="nt-painel" data-painel-envios={notificationId}>
      {stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={() => void refresh()} /> : null}
      {status === "ready" ? <NextStep items={items} now={now} /> : null}
      {properties ? (
        <div className="nt-det2">
          {properties}
          <div className="nt-det-dir">{history}</div>
        </div>
      ) : (
        history
      )}
      {status === "ready" && (canNotify || canCorrectAddress) ? (
        <div className="pat-ab-detail-actions">
          {canNotify && open.length > 0 ? (
            <button type="button" className={form === "retorno" ? "pat-btn pat-btn--engaged" : "pat-btn pat-btn--primary"} aria-expanded={form === "retorno"} onClick={() => toggle("retorno")}>
              <Inbox size={14} aria-hidden="true" />
              Registrar retorno
            </button>
          ) : null}
          {canNotify ? (
            <button
              type="button"
              className={form === "envio" ? "pat-btn pat-btn--engaged" : open.length > 0 ? "pat-btn" : "pat-btn pat-btn--primary"}
              aria-expanded={form === "envio"}
              disabled={open.length > 0}
              title={open.length > 0 ? "Já há um envio aguardando retorno: registre o retorno antes de um novo envio." : undefined}
              onClick={() => toggle("envio")}
            >
              <Plus size={14} aria-hidden="true" />
              Novo envio
            </button>
          ) : null}
          {canNotify && withRecipient.length > 0 ? (
            <button type="button" className="pat-btn" aria-haspopup="dialog" onClick={() => setPrintFor(withRecipient[0]!.id)}>
              <Printer size={14} aria-hidden="true" />
              Imprimir carta
            </button>
          ) : null}
          {canCorrectAddress ? (
            <button type="button" className="pat-btn" aria-haspopup="dialog" onClick={() => setAddressOpen(true)}>
              <MapPin size={14} aria-hidden="true" />
              Corrigir endereço
            </button>
          ) : null}
          {canNotify && active.length > 0 ? (
            <button type="button" className={form === "anular" ? "pat-btn pat-btn--engaged" : "pat-btn nt-btn--perigo"} aria-expanded={form === "anular"} onClick={() => toggle("anular")}>
              <Ban size={14} aria-hidden="true" />
              Anular envio
            </button>
          ) : null}
        </div>
      ) : null}
      {form === "retorno" ? (
        <div className="nt-form nt-form--linha">
          <Select label="Envio" value={returnId} onChange={(event) => setReturnId(event.target.value)}>
            {open.map((dispatch) => (
              <option key={dispatch.id} value={dispatch.id}>{`nº ${dispatch.sequence} · enviado em ${formatInstantDate(dispatch.sentAt)}`}</option>
            ))}
          </Select>
          <Input label="Data do retorno" type="date" value={returnedOn} max={today} helper="nunca antes do envio nem no futuro" onChange={(event) => setReturnedOn(event.target.value)} />
          <Select label="Resultado" value={result} onChange={(event) => setResult(event.target.value as DispatchResult)}>
            {RESULT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Input label="Observação" placeholder="obrigatória em Outro" maxLength={NOTE_MAX} value={resultNote} onChange={(event) => setResultNote(event.target.value)} />
          <div className="pat-ab-detail-actions nt-form__largo">
            <button type="button" className="pat-btn pat-btn--primary" disabled={!returnReady} aria-busy={busy || undefined} onClick={() => void submitReturn()}>
              <Check size={14} aria-hidden="true" />
              Confirmar retorno
            </button>
            <button type="button" className="pat-btn" disabled={busy} onClick={() => setForm(null)}>
              Cancelar
            </button>
            <span className="nt-dica">Retorno digitado errado se corrige anulando o envio e registrando outro.</span>
          </div>
        </div>
      ) : null}
      {form === "envio" ? (
        <div className="nt-form">
          <div className="ui-field nt-form__dest">
            <span id={`novo-dest-${notificationId}`}>Destinatário (pessoas do processo)</span>
            <div className="nt-dest" role="radiogroup" aria-labelledby={`novo-dest-${notificationId}`}>
              {recipients.status === "loading" ? <span className="nt-dica">Carregando as pessoas do processo…</span> : null}
              {recipients.status === "error" ? <span className="nt-dica">Não foi possível carregar as pessoas do processo; use outro destinatário.</span> : null}
              {options.map((option) => (
                <button key={option.roleId} type="button" role="radio" aria-checked={recipientChoice === option.roleId} className="nt-dest__op" onClick={() => setRecipientChoice(option.roleId)}>
                  <span className="nt-dest__r" aria-hidden="true" />
                  {option.label}
                  <span className={option.hasAddress ? "nt-selo nt-selo--ok" : "nt-selo"}>{option.hasAddress ? "com endereço" : "sem endereço"}</span>
                </button>
              ))}
              <button type="button" role="radio" aria-checked={recipientChoice === OTHER} className="nt-dest__op" onClick={() => setRecipientChoice(OTHER)}>
                <span className="nt-dest__r" aria-hidden="true" />
                Outro destinatário (rótulo curto)
              </button>
            </div>
            {recipientChoice === OTHER ? (
              <Input label="Rótulo do destinatário" helper="Sem endereço nem documento." maxLength={120} value={recipientLabel} onChange={(event) => setRecipientLabel(event.target.value)} />
            ) : null}
            {withoutAddress ? <span className="nt-dica nt-dica--atencao">Esta pessoa está sem endereço no cadastro: no canal postal a carta não sai.</span> : null}
          </div>
          <div className="nt-form__col">
            <Select label="Canal" value={channel} onChange={(event) => setChannel(event.target.value as NotificationChannel)}>
              {CHANNEL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <Input label="Data do envio" type="date" value={sentOn} max={today} onChange={(event) => setSentOn(event.target.value)} />
          </div>
          <div className="nt-form__col">
            {channel === "PHONE_MESSAGE" ? (
              <span className="nt-dica">Contato manual: registra data e autor, sem número de AR nem retorno postal.</span>
            ) : (
              <Input label="Número do AR" helper="letras e números; espaços saem sozinhos" placeholder="como está no comprovante" maxLength={AR_MAX} value={arNumber} onChange={(event) => setArNumber(event.target.value)} />
            )}
          </div>
          <div className="pat-ab-detail-actions nt-form__largo">
            <button type="button" className="pat-btn pat-btn--primary" disabled={!dispatchReady} aria-busy={busy || undefined} onClick={() => void submitDispatch()}>
              <Check size={14} aria-hidden="true" />
              Confirmar envio
            </button>
            <button type="button" className="pat-btn" disabled={busy} onClick={() => setForm(null)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : null}
      {form === "anular" ? (
        <div className="nt-form nt-form--linha">
          <Select label="Envio" value={voidId} onChange={(event) => setVoidId(event.target.value)}>
            {active.map((dispatch) => (
              <option key={dispatch.id} value={dispatch.id}>{`nº ${dispatch.sequence} · enviado em ${formatInstantDate(dispatch.sentAt)}`}</option>
            ))}
          </Select>
          <label className="ui-field nt-form__largo">
            <span>Motivo da anulação</span>
            <textarea className="ui-input" rows={2} maxLength={NOTE_MAX} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} required />
          </label>
          <div className="pat-ab-detail-actions nt-form__largo">
            <button type="button" className="pat-btn pat-btn--primary" disabled={!voidReady} aria-busy={busy || undefined} onClick={() => void submitVoid()}>
              <Check size={14} aria-hidden="true" />
              Confirmar anulação
            </button>
            <button type="button" className="pat-btn" disabled={busy} onClick={() => setForm(null)}>
              Cancelar
            </button>
            <span className="nt-dica">O envio anulado continua na lista, com o motivo.</span>
          </div>
        </div>
      ) : null}
      {error ? (
        <div role="alert">
          <Alert title="Não registrado" tone="danger">
            {error}
          </Alert>
        </div>
      ) : null}
      {addressOpen && recipients.status === "loading" ? <span className="nt-dica">Carregando as pessoas do processo…</span> : null}
      {addressOpen && recipients.status === "error" ? (
        <div role="alert">
          <Alert title="Não foi possível abrir o endereço" tone="danger">
            Não foi possível carregar as pessoas do processo. Tente de novo.
          </Alert>
        </div>
      ) : null}
      {addressOpen && recipients.status === "ready" && !addressTarget ? (
        <div className="nt-aviso nt-aviso--atencao" role="status">
          Não há uma pessoa do processo para corrigir o endereço por aqui. Corrija pelo cadastro de pessoas.{" "}
          <button type="button" className="pat-link" onClick={() => setAddressOpen(false)}>
            Fechar
          </button>
        </div>
      ) : null}
      {addressOpen && addressTarget ? (
        <CorrigirEnderecoModal
          context={context}
          partyId={addressTarget.partyId}
          partyLabel={addressTarget.label}
          currentAddressLine={addressTarget.addressLine}
          currentSince={addressTarget.addressSince}
          open
          onClose={() => {
            setAddressOpen(false);
            // o endereço pode ter mudado: a próxima abertura relê as pessoas do processo
            setRecipients({ status: "idle" });
          }}
          onSaved={() => {
            void refresh();
            onChanged?.();
          }}
        />
      ) : null}
      {printFor ? (
        <CartaEnvioPrint key={printFor} context={context} processId={processId} notificationId={notificationId} dispatches={withRecipient} initialDispatchId={printFor} onClose={() => setPrintFor(null)} />
      ) : null}
    </div>
  );
}

// ── T2 — a seção "Notificações e AR" no dossiê do processo ─────────────────────────────────────────────────
function NotificationDetail({
  item,
  context,
  canNotify,
  onChanged,
}: {
  readonly item: ProcessNotificationItem;
  readonly context: NotificationsApiContext;
  readonly canNotify: boolean;
  readonly onChanged: () => void;
}) {
  if (item.status === "DUE") {
    return (
      <div className="pat-ab-detail-content">
        <p className="pat-ab-detail-note">A notificar até {formatInstantDate(item.dueAt)}.</p>
        {canNotify ? <NotificationActions context={context} processId={item.processId} notificationId={item.id} kind={item.kind} onDone={onChanged} /> : null}
      </div>
    );
  }
  if (item.status !== "ISSUED") {
    return (
      <div className="pat-ab-detail-content">
        <div className="nt-aviso nt-aviso--info">
          <Info size={15} aria-hidden="true" />
          <span>{item.status === "WAIVED" ? `Notificação dispensada. Fundamento: ${item.reason ?? "não informado"}` : `Notificação com falha. ${item.reason ?? ""}`}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="pat-ab-detail-content">
      <NotificationDispatchPanel context={context} processId={item.processId} notificationId={item.id} canNotify={canNotify} delivery={item.delivery} onChanged={onChanged} />
    </div>
  );
}

export function NotificationsDossierSection({ processId, vehiclePlate, context }: { readonly processId: string; readonly vehiclePlate?: string | null; readonly context: NotificationsApiContext }) {
  const { can } = usePermissions();
  const [items, setItems] = useState<ProcessNotificationItem[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [stale, setStale] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [unmaterializedOwner, setUnmaterializedOwner] = useState(false);
  const loadedOnce = useRef(false);

  const load = useCallback(async () => {
    try {
      const [notifications, queue] = await Promise.all([
        fetchProcessNotifications(context, processId),
        vehiclePlate
          ? fetchToNotify(context, new URLSearchParams({ plate: vehiclePlate, page: "1", pageSize: "100" }).toString())
          : Promise.resolve(null),
      ]);
      setItems(notifications);
      setUnmaterializedOwner(Boolean(queue?.items.some((item) => item.processId === processId && item.kind === "OWNER_INITIAL" && !item.notificationId)));
      setStatus("ready");
      setStale(false);
      loadedOnce.current = true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) setStatus("forbidden");
      else if (loadedOnce.current) setStale(true);
      else setStatus("error");
    }
  }, [context, processId, vehiclePlate]);

  useEffect(() => {
    void load();
  }, [load]);

  const waiting = items.filter((item) => item.delivery.openDispatches > 0).length;
  const summary = status === "ready" ? `${items.length} ${items.length === 1 ? "notificação" : "notificações"} · ${waiting} ${waiting === 1 ? "carta aguardando" : "cartas aguardando"} retorno` : null;

  const columns: readonly DenseColumn<ProcessNotificationItem>[] = [
    { key: "tipo", header: "NOTIFICAÇÃO", render: (item) => item.kindLabel },
    { key: "prazo", header: "PRAZO", width: 104, tabular: true, render: (item) => formatInstantDate(item.dueAt) },
    { key: "situacao", header: "SITUAÇÃO", width: 104, render: (item) => <StatusPill sm label={item.statusLabel} bg={STATUS_TONES[item.status].bg} fg={STATUS_TONES[item.status].fg} /> },
    { key: "envios", header: "ENVIOS", width: 78, tabular: true, render: (item) => item.delivery.dispatchCount },
    {
      key: "retorno",
      header: "ÚLTIMO RETORNO",
      width: 196,
      render: (item) => (item.status === "DUE" ? <span className="pat-cell-muted">a notificar até {formatInstantDate(item.dueAt)}</span> : <DeliveryCell delivery={item.delivery} issued={item.status === "ISSUED"} channel={item.channel} />),
    },
  ];

  let body: ReactNode;
  if (status === "loading") body = <Skeleton lines={3} />;
  else if (status === "forbidden") body = <div className="nt-aviso nt-aviso--atencao">O seu perfil não tem permissão para ver as notificações deste processo. Fale com o administrador da organização.</div>;
  else if (status === "error")
    body = (
      <div className="nt-aviso nt-aviso--erro" role="alert">
        Não foi possível carregar as notificações deste processo.{" "}
        <button type="button" className="pat-link" onClick={() => void load()}>
          Tentar novamente
        </button>
      </div>
    );
  else if (items.length === 0)
    body = (
      <div className="nt-aviso nt-aviso--info">
        <Info size={15} aria-hidden="true" />
        <span>Nenhuma notificação neste processo. O prazo aparece aqui quando o perfil normativo do pátio exige notificar o proprietário.</span>
      </div>
    );
  else
    body = (
      <div className="pat-table nt-secao__tabela">
        <DenseTable
          columns={columns}
          rows={items}
          keyForRow={(item) => item.id}
          sort={null}
          onSort={() => undefined}
          onRowClick={(item) => setOpenKey((current) => (current === item.id ? null : item.id))}
          expandedKey={openKey}
          renderDetail={(item) => <NotificationDetail item={item} context={context} canNotify={can("impound:notify")} onChanged={() => void load()} />}
          cellTitle={(item, key) => (key === "tipo" ? item.kindLabel : undefined)}
        />
      </div>
    );

  return (
    <section className="ui-card nt-secao" aria-labelledby={`nt-secao-${processId}`} data-secao="notificacoes-ar">
      <header className="ui-card__header">
        <h2 id={`nt-secao-${processId}`}>
          <Bell size={16} aria-hidden="true" /> Notificações e AR
        </h2>
        {summary ? <span className="nt-secao__resumo">{summary}</span> : null}
      </header>
      {stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={() => void load()} /> : null}
      {body}
      {status === "ready" && can("impound:notify") && unmaterializedOwner ? (
        <RegisterPerformedNotificationButton context={context} processId={processId} onDone={() => void load()} />
      ) : null}
    </section>
  );
}
