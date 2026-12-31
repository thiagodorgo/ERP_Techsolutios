import { STATE_PANEL_LABELS } from "../../../components/patterns/statePanelLabels";
import { Check, Clipboard, ExternalLink, RefreshCw, Search } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import { StatePanel, StatusPill } from "../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { formatDateTime } from "../processes/processes.adapter";
import { impoundPaymentHeldReasonLabel, impoundPaymentStatusLabel } from "./impound-payments.adapter";
import { formatCents } from "./impound-payments.format";
import { OnlinePaymentActions } from "./OnlinePaymentActions";
import type { ImpoundPayment, ImpoundPaymentReadError, ImpoundPaymentStatus } from "./impound-payments.types";
import { useImpoundPayment, type PaymentRequery } from "./useImpoundPayment";

export const NO_CHARGE_NOTICE = "Nenhuma cobrança on-line foi encontrada para este processo.";
export const PENDING_NO_CODE_NOTICE = "Cobrança registrada. O código PIX ainda não está disponível.";

// Situações em que o dinheiro pode ter chegado sem o sistema saber: só nelas vale perguntar ao banco.
const CONSULTABLE: readonly ImpoundPaymentStatus[] = ["pending", "cancel_requested", "cancelled", "expired", "unknown"];
export const REQUERY_NOTICE = {
  confirmed: { title: "Pagamento confirmado", tone: "info", message: "O pagamento foi confirmado. Confira abaixo se ele já foi aplicado." },
  pending_reconciliation: { title: "Pagamento ainda pendente", tone: "info", message: "O banco ainda não confirmou o pagamento. Consulte de novo em alguns minutos." },
  unavailable: { title: "Consulta indisponível", tone: "warning", message: "Não foi possível consultar o pagamento agora. Nada foi alterado." },
  access_denied: { title: STATE_PANEL_LABELS.forbidden, tone: "warning", message: "Seu perfil não pode consultar este pagamento." },
  unknown_response: { title: "Consulta sem resposta", tone: "warning", message: "A resposta da consulta não chegou." },
} as const;
const value: CSSProperties = { color: "var(--text-strong)", fontSize: 14, fontWeight: 700, margin: 0, overflowWrap: "anywhere" };

function statusTone(status: ImpoundPaymentStatus): "default" | "success" | "warning" | "danger" | "info" | "pending" {
  if (status === "settled") return "success";
  if (status === "funds_held" || status === "cancel_requested") return "warning";
  if (status === "disputed" || status === "unknown") return "danger";
  if (status === "pending") return "pending";
  if (status === "cancelled" || status === "expired" || status === "reversed") return "default";
  return "info";
}

function PaymentDetails({ payment }: { readonly payment: ImpoundPayment }) {
  const heldReason = impoundPaymentHeldReasonLabel(payment.heldReason);
  const tone = statusTone(payment.status);
  const statusColor = tone === "default" ? "var(--text-secondary)" : "var(--color-status-" + tone + ")";
  const pendingWithoutCode = payment.status === "pending" && !payment.pixCopyPaste && !payment.payUrl;
  return (
    <div data-payment-status={payment.status}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <StatusPill
          label={impoundPaymentStatusLabel(payment.status)}
          bg={"color-mix(in srgb, " + statusColor + " 12%, var(--surface-panel))"}
          fg={statusColor}
        />
        {payment.status === "pending" && payment.expiresAt ? <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>Válida até {formatDateTime(payment.expiresAt)}</span> : null}
      </div>

      {pendingWithoutCode ? (
        <Alert title="Código PIX indisponível" tone="warning">
          {PENDING_NO_CODE_NOTICE}
        </Alert>
      ) : null}

      <dl className="ondas-onlinepaymentpanel-1" >
        <div className="ondas-onlinepaymentpanel-2" >
          <dt className="ondas-onlinepaymentpanel-3" >Valor da cobrança</dt>
          <dd data-testid="pix-valor" className="ondas-onlinepaymentpanel-4" >{payment.amountLabel}</dd>
        </div>
        <div className="ondas-onlinepaymentpanel-2" >
          <dt className="ondas-onlinepaymentpanel-3" >Pago</dt>
          <dd data-testid="pix-pago" className="ondas-onlinepaymentpanel-4" >{formatCents(payment.paidCents)}</dd>
        </div>
        <div className="ondas-onlinepaymentpanel-2" >
          <dt className="ondas-onlinepaymentpanel-3" >Aplicado</dt>
          <dd className="ondas-onlinepaymentpanel-4" >{formatCents(payment.appliedCents)}</dd>
        </div>
        <div className="ondas-onlinepaymentpanel-2" >
          <dt className="ondas-onlinepaymentpanel-3" >Retido</dt>
          <dd className="ondas-onlinepaymentpanel-4" >{formatCents(payment.heldCents)}</dd>
          {heldReason ? <small style={{ color: "var(--color-status-warning)" }}>{heldReason}</small> : null}
        </div>
        <div className="ondas-onlinepaymentpanel-2" >
          <dt className="ondas-onlinepaymentpanel-3" >Devolvido</dt>
          <dd className="ondas-onlinepaymentpanel-4" >{formatCents(payment.refundedCents)}</dd>
        </div>
        <div className="ondas-onlinepaymentpanel-2" >
          <dt className="ondas-onlinepaymentpanel-3" >Pagador</dt>
          <dd className="ondas-onlinepaymentpanel-4" >{payment.payerName || "Não informado"}</dd>
          {payment.payerDocument ? <small style={{ color: "var(--text-secondary)" }}>{payment.payerDocument}</small> : null}
        </div>
      </dl>
      <p className="ondas-onlinepaymentpanel-3" >Formas de pagamento: {payment.methods.length > 0 ? payment.methods.join(" · ") : "Não informadas"}</p>

      {payment.pixCopyPaste ? <PixCode value={payment.pixCopyPaste} /> : null}
      {payment.payUrl ? (
        <a href={payment.payUrl} target="_blank" rel="noreferrer" className="ui-button ui-button--secondary ui-button--md" style={{ textDecoration: "none", minHeight: 44 }}>
          <ExternalLink size={16} aria-hidden /> Abrir página de pagamento
        </a>
      ) : null}
    </div>
  );
}

function PixCode({ value: pixCode }: { readonly value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy(): Promise<void> {
    if (!globalThis.navigator?.clipboard) return;
    await globalThis.navigator.clipboard.writeText(pixCode);
    setCopied(true);
  }
  return (
    <div className="ondas-onlinepaymentpanel-5" >
      <div className="ondas-onlinepaymentpanel-6" >
        <span>PIX copia e cola</span>
        <Button type="button" variant="secondary" size="sm" style={{ minHeight: 44 }} onClick={() => void copy()} aria-label="Copiar código PIX">
          {copied ? <Check size={15} aria-hidden /> : <Clipboard size={15} aria-hidden />} {copied ? "Copiado" : "Copiar"}
        </Button>
      </div>
      <code style={{ overflowWrap: "anywhere", color: "var(--text-strong)" }}>{pixCode}</code>
    </div>
  );
}

export function OnlinePaymentView({
  payment,
  history,
  loading,
  loaded,
  readAt,
  error,
  reload,
  actions = null,
  requery,
  onConsult,
}: {
  readonly requery?: PaymentRequery;
  readonly onConsult?: () => void;
  readonly payment: ImpoundPayment | null;
  readonly history: readonly ImpoundPayment[];
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly readAt?: string | null;
  readonly error: ImpoundPaymentReadError | null;
  readonly reload: () => void | Promise<void>;
  readonly actions?: ReactNode;
}) {
  const showNoChargeNotice = !loading && error === null && payment === null;
  // Só a cobrança consultada responde: uma quitada antiga do histórico não vira "aplicado".
  const consulted = [payment, ...history].find((entry) => entry && entry.id === requery?.paymentId);
  const applied = requery?.outcome === "confirmed" && consulted?.status === "settled" && consulted.appliedCents > 0;
  return (
    <Card
      title="Pagamento on-line"
      action={
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {onConsult && payment && CONSULTABLE.includes(payment.status) ? (
            <Button type="button" size="sm" style={{ minHeight: 44 }} onClick={onConsult} disabled={requery?.busy || loading}>
              <Search size={15} aria-hidden /> {requery?.busy ? "Consultando…" : "Consultar pagamento"}
            </Button>
          ) : null}
          <Button type="button" variant="secondary" size="sm" style={{ minHeight: 44 }} onClick={() => void reload()} disabled={loading} aria-label="Atualizar situação do pagamento on-line">
            <RefreshCw size={15} aria-hidden /> {loading && loaded ? "Atualizando…" : "Atualizar situação"}
          </Button>
        </div>
      }
    >
      {loading && !loaded ? <Skeleton lines={4} /> : null}
      {error ? (
        <StatePanel embedded title={error.title} tone={error.denied ? "forbidden" : "error"} detail={<>
          {error.message}{" "}
          {error.retryable && !payment ? (
            <Button type="button" size="sm" variant="secondary" style={{ minHeight: 44 }} onClick={() => void reload()}>
              Tentar de novo
            </Button>
          ) : null}
        </>} />
      ) : null}
      {requery?.outcome ? (
        <Alert title={REQUERY_NOTICE[requery.outcome].title} tone={REQUERY_NOTICE[requery.outcome].tone}>
          {applied ? "Pagamento confirmado e aplicado." : REQUERY_NOTICE[requery.outcome].message}
          {requery.outcome === "unknown_response" && consulted && readAt ? (
            <> A cobrança aparece como {impoundPaymentStatusLabel(consulted.status).toLocaleLowerCase("pt-BR")} na última leitura do sistema, em <time dateTime={readAt}>{formatDateTime(readAt)}</time>.</>
          ) : null}
        </Alert>
      ) : null}
      {showNoChargeNotice ? (
        <Alert title={history.length > 0 ? "Cobranças no histórico" : "Sem cobrança on-line"} tone="info">
          {history.length > 0 ? "As cobranças anteriores estão no histórico deste processo." : NO_CHARGE_NOTICE}
        </Alert>
      ) : null}
      {payment ? <PaymentDetails payment={payment} /> : null}
      {actions}
      {history.length > 0 ? (
        <details style={{ marginTop: 12 }}>
          <summary style={{ cursor: "pointer", fontWeight: 700 }}>Histórico ({history.length})</summary>
          <ul style={{ margin: "10px 0 0", paddingLeft: 20 }}>
            {history.map((entry) => (
              <li key={entry.id || `${entry.status}-${entry.createdAt}`} style={{ marginBottom: 6 }}>
                {impoundPaymentStatusLabel(entry.status)} · {entry.amountLabel} · {entry.createdAt ? formatDateTime(entry.createdAt) : "data indisponível"}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}

export function OnlinePaymentPanel({ processId, onConfirmed }: { readonly processId: string; readonly onConfirmed?: () => void }) {
  const view = useImpoundPayment(processId, true);
  const { can } = usePermissions();
  const screen = can("screen:impound_online_payment");
  const canConsult = screen && can("impound_payments:requery") && view.requery.outcome !== "access_denied";
  const consultInHeader = canConsult && view.payment !== null && CONSULTABLE.includes(view.payment.status);
  async function consultAndRefresh(): Promise<void> {
    if (await view.consult()) onConfirmed?.();
  }
  // Só com a leitura boa em mãos: sem saber se há cobrança, não se oferece gerar outra.
  const actions = view.loaded && !view.error ? (
    <OnlinePaymentActions
      key={`${view.tenantId}:${processId}`}
      context={view.context}
      processId={processId}
      payment={view.payment}
      history={view.history}
      canCreate={screen && can("charging:online_payment")}
      canRequery={canConsult && !consultInHeader}
      onChanged={view.reload}
    />
  ) : null;
  return <OnlinePaymentView {...view} actions={actions} onConsult={consultInHeader ? () => void consultAndRefresh() : undefined} />;
}

export default OnlinePaymentPanel;
