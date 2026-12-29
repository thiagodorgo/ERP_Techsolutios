import { useRef, useState, type FormEvent } from "react";

import { Alert, Button } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { createImpoundPayment, reissueImpoundPayment, requeryImpoundPayment } from "./impound-payments.service";
import type { CreateImpoundPaymentInput, ImpoundPayment, ImpoundPaymentApiContext } from "./impound-payments.types";

// M03-05c — gerar, consultar e reemitir a cobrança on-line do processo. O VALOR nunca é digitado nem enviado: o servidor
// calcula o devido. A forma (Pix ou crédito) é escolhida antes de gerar. A chave de idempotência vale até o servidor
// responder, para que repetir depois de uma queda de rede não crie outra cobrança.

const REFUSALS: Readonly<Record<string, string>> = {
  channel_disabled: "O pagamento on-line não está ligado para esta organização.",
  release_not_started: "A liberação deste processo ainda não foi iniciada.",
  reconciliation_pending: "As diárias do processo precisam ser conferidas antes de cobrar on-line.",
  nothing_due: "Não há valor a cobrar neste processo.",
  payment_already_pending: "Já existe uma cobrança em andamento para este processo.",
  held_funds_pending: "Há um valor retido neste processo. Resolva-o antes de cobrar de novo.",
  cancellation_unconfirmed: "O cancelamento da cobrança anterior não foi confirmado. Ela continua valendo.",
  client_action_id_reused: "Este pedido já foi usado. Confira a situação e gere outra vez.",
  yard_account_missing: "A conta financeira do pátio não está apta a receber pagamento on-line.",
  payment_methods_insufficient: "A conta de recebimento não oferece esta forma de pagamento.",
  payment_connection_not_owned: "A organização não tem conta própria para receber on-line.",
  group_scope_unavailable: "Conta compartilhada do grupo ainda não está disponível.",
  requery_unavailable: "A consulta ao provedor não está disponível agora.",
  settlement_unavailable: "A baixa on-line não está disponível agora.",
  process_not_found: "Este processo não está disponível.",
};

export function onlinePaymentRefusal(error: unknown): string {
  if (error instanceof ApiError) {
    const known = error.reason ? REFUSALS[error.reason] : undefined;
    if (known) return known;
    if (error.status === 403) return "Você não tem permissão para esta ação.";
    if (error.status === 400 || error.status === 422) return "Confira o nome e o documento do pagador.";
  }
  return "Não foi possível concluir agora. Atualize a situação antes de tentar de novo.";
}

/** Situações em que não há link aberto nem valor retido: cabe gerar uma cobrança nova. */
export function canIssueNewCharge(payment: ImpoundPayment | null): boolean {
  return payment === null || payment.status === "cancelled" || payment.status === "expired" || payment.status === "reversed";
}

export function OnlinePaymentActions({
  context,
  processId,
  payment,
  history,
  canCreate,
  canRequery,
  onChanged,
}: {
  readonly context: ImpoundPaymentApiContext;
  readonly processId: string;
  readonly payment: ImpoundPayment | null;
  readonly history: readonly ImpoundPayment[];
  readonly canCreate: boolean;
  readonly canRequery: boolean;
  readonly onChanged: () => void | Promise<void>;
}) {
  const [payerName, setPayerName] = useState("");
  const [payerDocument, setPayerDocument] = useState("");
  const [method, setMethod] = useState<CreateImpoundPaymentInput["method"] | null>(null);
  const [reissuing, setReissuing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    readonly tone: "danger" | "info";
    readonly text: string;
    readonly confirmedPaymentId?: string;
  } | null>(null);
  const actionId = useRef<string | null>(null);

  const reissue = reissuing && payment?.status === "pending";
  const showForm = canCreate && (canIssueNewCharge(payment) || reissue);
  const ready = payerName.trim().length > 0 && payerDocument.trim().length > 0 && method !== null;
  // O POST consulta a cobrança viva ou, na falta dela, a última do histórico.
  const latest = history.at(-1);
  const requeryPayment = payment ?? (latest && !canIssueNewCharge(latest) && latest.status !== "unknown" ? latest : null);
  const showRequery = canRequery && requeryPayment !== null;
  const confirmedId = message?.confirmedPaymentId;
  const confirmedPayment = confirmedId
    ? (payment?.id === confirmedId ? payment : history.find((entry) => entry.id === confirmedId))
    : undefined;
  const messageText = confirmedPayment?.status === "settled" && confirmedPayment.appliedCents > 0
    ? "Pagamento confirmado e aplicado."
    : message?.text;

  // Outro pedido, outra chave.
  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    actionId.current = null;
    set(value);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy || !method) return;
    actionId.current ??= crypto.randomUUID();
    const input = { payerName: payerName.trim(), payerDocument: payerDocument.trim(), method, clientActionId: actionId.current };
    setBusy(true);
    setMessage(null);
    try {
      if (reissue && payment) await reissueImpoundPayment(context, processId, { ...input, intentId: payment.id });
      else await createImpoundPayment(context, processId, input);
      actionId.current = null;
      setReissuing(false);
      setMessage({ tone: "info", text: reissue ? "Cobrança anterior cancelada e nova cobrança gerada." : "Cobrança gerada." });
      await onChanged();
    } catch (error) {
      if (error instanceof ApiError) {
        actionId.current = null;
        if (error.status === 409) await onChanged();
      }
      setMessage({ tone: "danger", text: onlinePaymentRefusal(error) });
    } finally {
      setBusy(false);
    }
  };

  const requery = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { status } = await requeryImpoundPayment(context, processId);
      setMessage(
        status === "confirmed"
          ? { tone: "info", text: "Pagamento confirmado pelo provedor.", confirmedPaymentId: requeryPayment?.id }
          : { tone: "info", text: "Pagamento em conferência." },
      );
      await onChanged();
    } catch (error) {
      setMessage({ tone: "danger", text: onlinePaymentRefusal(error) });
    } finally {
      setBusy(false);
    }
  };

  const canReissue = canCreate && payment?.status === "pending";
  if (!showForm && !canReissue && !showRequery && !message) return null;

  return (
    <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
      {message ? <Alert title={message.tone === "danger" ? "Não concluído" : "Situação da cobrança"} tone={message.tone}>{messageText}</Alert> : null}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {showRequery ? (
          <Button type="button" variant="secondary" size="sm" style={{ minHeight: 44 }} disabled={busy} onClick={() => void requery()}>
            Consultar o pagamento no provedor
          </Button>
        ) : null}
        {canReissue ? (
          <Button type="button" variant="ghost" size="sm" style={{ minHeight: 44 }} disabled={busy} aria-expanded={reissuing} onClick={() => setReissuing((open) => !open)}>
            {reissuing ? "Manter a cobrança atual" : "Trocar por uma nova cobrança"}
          </Button>
        ) : null}
      </div>
      {showForm ? (
        <form onSubmit={(event) => void submit(event)} data-testid="online-payment-form">
          <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
            <div role="radiogroup" aria-label="Forma de pagamento" style={{ display: "flex", gap: 16 }}>
              {([["pix", "Pix"], ["credit_card", "Cartão de crédito"]] as const).map(([value, label]) => (
                <label key={value} style={{ minHeight: 44, display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <input type="radio" name={`forma-${processId}`} checked={method === value} onChange={() => edit(setMethod)(value)} />
                  {label}
                </label>
              ))}
            </div>
            <label className="online-payment-field">
              <span>Nome do pagador</span>
              <input className="ui-input" value={payerName} maxLength={120} autoComplete="off" onChange={(event) => edit(setPayerName)(event.target.value)} />
            </label>
            <label className="online-payment-field">
              <span>CPF ou CNPJ do pagador</span>
              <input className="ui-input" value={payerDocument} maxLength={20} inputMode="numeric" autoComplete="off" onChange={(event) => edit(setPayerDocument)(event.target.value)} />
            </label>
            <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>O valor é calculado pelo sistema a partir dos débitos do processo.</span>
            <Button type="submit" style={{ minHeight: 44 }} disabled={!ready || busy}>
              {busy ? "Enviando…" : reissue ? "Cancelar a anterior e gerar a nova" : "Gerar cobrança"}
            </Button>
          </fieldset>
        </form>
      ) : null}
    </div>
  );
}
