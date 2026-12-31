// B-ASS-08 · F2 — tipos de `billing_webhook_events` (plano §3.2). Tabela GLOBAL da plataforma: ao receber, a
// organização ainda é desconhecida. NUNCA guarda o corpo do webhook — só o digest SHA-256 (R-WH-7).

export const WEBHOOK_EVENT_STATUSES = ["received", "processed", "ignored", "rejected", "stale"] as const;
export type WebhookEventStatus = (typeof WEBHOOK_EVENT_STATUSES)[number];
export type WebhookEventProvenance = "webhook" | "stripe_api";

const checkoutSessionId = /^cs_[A-Za-z0-9_-]+$/;
const paymentIntentId = /^pi_[A-Za-z0-9_-]+$/;
const adjustmentKind = /^charge\.(?:refunded|dispute\.(?:created|closed|updated|funds_withdrawn|funds_reinstated))$/;
const adjustmentResource = /^(?:pi|ch)_[A-Za-z0-9_-]+$/;

/** Devolução ou contestação do Stripe: o aviso assinado não diz a cobrança do pátio, e o job a descobre. */
export function isUnboundStripeAdjustment(kind: string | undefined, reference: string | undefined, resource: string | undefined): boolean {
  return reference === undefined && kind !== undefined && adjustmentKind.test(kind) &&
    resource !== undefined && adjustmentResource.test(resource);
}

/** O webhook e a consulta podem nomear o mesmo evt_ pela sessão ou pela intenção. */
export function stripeRecoveryReplayMatches(
  stored: Pick<BillingWebhookEvent, "externalReference" | "externalResourceId">,
  reference: string | undefined,
  resource: string | undefined,
): boolean {
  const first = stored.externalResourceId;
  return reference !== undefined && resource !== undefined && first !== null &&
    stored.externalReference === reference && (
      first === resource ||
      (checkoutSessionId.test(first) && paymentIntentId.test(resource)) ||
      (paymentIntentId.test(first) && checkoutSessionId.test(resource))
    );
}

export type BillingWebhookEvent = {
  readonly id: string;
  readonly provider: string;
  /** UNIQUE (provider, externalEventId). */
  readonly externalEventId: string;
  readonly receivedAt: Date;
  /** SHA-256 hex do corpo do webhook ou da evidência mínima normalizada da consulta. */
  readonly bodyDigest: string;
  readonly provenance: WebhookEventProvenance;
  readonly signatureOk: boolean;
  /** id da cobrança/nota no provedor, extraído do corpo (reconsultado depois, S11). */
  readonly externalResourceId: string | null;
  /** nosso `statement_id`, se vier no corpo — nunca decide nada sozinho (R-WH-4/5). */
  readonly externalReference: string | null;
  readonly status: WebhookEventStatus;
  readonly jobAttempts: number;
  readonly resolvedTenantId: string | null;
  readonly resolvedStatementId: string | null;
  readonly error: string | null;
};

export type NewWebhookEvent = {
  readonly provider: string;
  readonly externalEventId: string;
  readonly bodyDigest: string;
  readonly externalResourceId: string | null;
  readonly externalReference: string | null;
} & (
  | { readonly provenance?: "webhook"; readonly signatureOk: boolean }
  | { readonly provenance: "stripe_api"; readonly signatureOk: false }
);
