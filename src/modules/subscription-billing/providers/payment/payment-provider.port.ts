// B-ASS-06 · F1 — a PORTA comum de pagamento (plano §4.6). Tudo o que o serviço/outbox (B-ASS-08)
// conhece é esta interface; cada provedor implementa um adaptador. Nada aqui toca a rede.
//
// `createCharge` sempre recebe `externalReference = statement_id` (nosso UUID). Estados do provedor
// são mapeados para o NOSSO enum (G9) por tabela em cada adaptador.

export type PaymentMethod = "pix" | "credit_card" | "debit_card" | "boleto";

export type ChargeStatus =
  | "pending"
  | "paid"
  | "partially_paid"
  | "overdue"
  | "cancelled"
  | "refunded"
  | "partially_refunded"
  | "chargeback_disputed"
  | "charged_back"
  | "unknown";

export type CustomerProfile = {
  readonly idempotencyKey?: string;
  readonly name: string;
  /** cpfCnpj, como o provedor usa para localizar o cliente antes de criar. */
  readonly document: string;
  readonly email?: string;
  readonly phone?: string;
};

export type CreateChargeInput = {
  /** Vínculo interno do webhook, distinto da referência idempotente do livro. */
  readonly reconciliationReference?: string;
  /** A tentativa anterior pode ter criado a cobrança antes de gravar o retorno no ERP. */
  readonly recoverFromReference?: boolean;
  readonly customerId: string;
  readonly amountCents: number;
  /** Data de vencimento, `YYYY-MM-DD`. */
  readonly dueDate: string;
  readonly description?: string;
  /** `statement_id` (nosso UUID). */
  readonly externalReference: string;
  readonly method: PaymentMethod;
  readonly idempotencyKey?: string;
  /** Fim da validade da cobrança no ERP. O link do provedor não pode valer além dele. */
  readonly expiresAt?: Date;
};

export type ChargeResult = {
  readonly chargeId: string;
  readonly status: ChargeStatus;
  readonly payUrl?: string;
  readonly pixCopyPaste?: string;
  readonly boletoLine?: string;
  readonly boletoUrl?: string;
};

export type ProviderRefundFact = {
  readonly refundId: string;
  readonly movementId: string;
  readonly amountCents: number;
  readonly refundedAt: string;
};

export type ProviderDisputeMovement = {
  readonly movementId: string;
  readonly kind: "debit" | "credit";
  readonly amountCents: number;
  readonly occurredAt: string;
};

export type ChargeLookup = {
  readonly status: ChargeStatus;
  readonly payUrl?: string;
  readonly pixCopyPaste?: string;
  readonly boletoLine?: string;
  readonly boletoUrl?: string;
  readonly dueDate?: string;
  readonly paidAt?: string;
  readonly paidCents?: number;
  /** Tarifa efetiva do provedor; ausente significa ainda não conhecida, nunca zero implícito. */
  readonly providerFeeCents?: number;
  /** D3/§12.2: `PAYMENT_AWAITING_CHARGEBACK_REVERSAL` → chargeback_disputed com disputa vencida pendente. */
  readonly disputeWonPending?: boolean;
  readonly refundedCents?: number;
  readonly refunds?: readonly ProviderRefundFact[];
  readonly disputed?: boolean;
  readonly disputeId?: string;
  readonly disputedCents?: number;
  readonly disputedAt?: string;
  readonly disputeResult?: "won" | "lost";
  readonly disputeMovements?: readonly ProviderDisputeMovement[];
  /** A resposta crua do provedor, para a máquina de estados do B-ASS-08. */
  readonly raw: Readonly<Record<string, unknown>>;
};

export type ExternalChargeCandidate = {
  readonly chargeId: string;
  readonly status: ChargeStatus;
  readonly amountCents: number;
  /** Instante ISO ou dia civil `YYYY-MM-DD`, conforme o provedor. */
  readonly createdAt: string;
};

export type RegisterWebhookInput = {
  readonly url: string;
  /** O segredo nosso (webhook_secret do cofre). */
  readonly secret: string;
  readonly events: readonly string[];
};

export type RegisterWebhookResult = { readonly externalId: string } | { readonly manual: true };

export type VerifyWebhookInput = {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly rawBody: string;
  readonly query: Readonly<Record<string, string | string[] | undefined>>;
};

export type VerifyWebhookResult = {
  readonly ok: boolean;
  readonly eventId?: string;
  readonly chargeId?: string;
  readonly externalReference?: string;
  readonly kind?: string;
};

export type ProviderDescription = {
  readonly provider: string;
  readonly supportedMethods: readonly PaymentMethod[];
  readonly pendingHomologation: readonly string[];
  readonly webhookRegistration: "api" | "manual";
};

/** O resultado do teste de conexão de um provedor. Nunca carrega corpo nem texto do provedor. */
export type ConnectionTestResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "credential_rejected" | "provider_unavailable" | "rate_limited" | "not_configured" };

export type PatioChargeLookupContext = {
  readonly externalReference: string;
  readonly externalEventId?: string;
};

export type PatioEventTarget = Readonly<{
  resourceId: string;
  externalReference: string;
  /** Para reparo B, o recibo fornece o pi_ e o ch_ históricos. */
  providerIntentId?: string;
  providerChargeId?: string;
}>;

export type PatioEventSearch = PatioEventTarget & Readonly<{
  from: Date;
  through: Date;
  cursor?: string;
}>;

export type PatioProviderEvent = Readonly<{
  eventId: string;
  kind: string;
  occurredAt: string;
  externalReference: string;
  chargeId: string;
  providerIntentId: string;
  providerChargeId: string;
}>;

export type PatioEventPage = Readonly<{
  /** Candidatos da página; releia cada evt_ antes de usar como prova. */
  events: readonly PatioProviderEvent[];
  /** Último evt_ da página Stripe, inclusive quando nenhum candidato pertence à cobrança. */
  nextCursor?: string;
}>;

/**
 * O vínculo de um aviso, provado pela releitura no provedor (só o job chama; o ingresso não usa rede).
 * `pending`: ainda sem prova, o recibo segue retomável. `foreign`: nenhuma cobrança do pátio. `mismatch`: a referência do
 * aviso não é a que o provedor guardou.
 */
export type PatioNoticeBinding =
  | { readonly kind: "bound"; readonly resourceId: string; readonly externalReference: string }
  | { readonly kind: "pending" | "foreign" | "mismatch" };

/** Observação de captura para reconsulta. A aplicação usa o evt_ original pelo recibo comum. */
export type PatioPaymentObservation =
  | { readonly status: "pending" }
  | { readonly status: "confirmed"; readonly event: PatioProviderEvent; readonly charge: ChargeLookup };

export interface PaymentProviderPort {
  ensureCustomer(profile: CustomerProfile): Promise<{ readonly customerId: string }>;
  createCharge(input: CreateChargeInput): Promise<ChargeResult>;
  getCharge(chargeId: string, patio?: PatioChargeLookupContext): Promise<ChargeLookup>;
  listChargesByExternalReference(ref: string): Promise<readonly ExternalChargeCandidate[]>;
  listPatioEvents?(input: PatioEventSearch): Promise<PatioEventPage>;
  readPatioEvent?(target: PatioEventTarget, eventId: string): Promise<PatioProviderEvent | null>;
  resolvePatioNotice?(eventId: string, externalReference?: string): Promise<PatioNoticeBinding>;
  observePatioPayment?(target: PatioEventTarget, eventId?: string): Promise<PatioPaymentObservation>;
  cancelCharge(chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }>;
  /** No Stripe, um valor explícito exige a mesma chave da operação original a cada nova tentativa. */
  refund(
    chargeId: string,
    amountCents?: number,
    options?: { readonly idempotencyKey: string },
  ): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }>;
  registerWebhook(input: RegisterWebhookInput): Promise<RegisterWebhookResult>;
  verifyWebhook(input: VerifyWebhookInput): Promise<VerifyWebhookResult>;
  testConnection(): Promise<ConnectionTestResult>;
  supportedMethods(): readonly PaymentMethod[];
  describe(): ProviderDescription;
}
