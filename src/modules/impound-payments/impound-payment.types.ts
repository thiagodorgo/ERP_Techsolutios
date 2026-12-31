import type { ChargeLookup } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { ReservePayoutPlanInput } from "../payouts/payout-allocation.repository.js";
import type { CreateLedgerInput, ImpoundPaymentLedgerSnapshot } from "./impound-payment-ledger.service.js";

// B-PATIO-REC-01 (plano v3 §4, emenda 1 §3.1/§6.2.2/§8.2.5) — domínio da intenção de pagamento on-line da taxa de pátio.
// Sem rede: nada aqui chama provedor. O dinheiro mora nas COLUNAS (§4.1), não no estado: o estado diz o que a intenção
// é; `paid = applied + held + refunded` diz onde cada centavo está. Enums em inglês validados na app E no banco (CHECK).

export type ImpoundPaymentActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// §4.2 — os 8 estados locais. Não há `paid`, `needs_review`, `refunded` nem `charged_back` como estado (L8b).
export const INTENT_STATUSES = [
  "pending",
  "cancel_requested",
  "cancelled",
  "expired",
  "settled",
  "funds_held",
  "disputed",
  "reversed",
] as const;
export type IntentStatus = (typeof INTENT_STATUSES)[number];

// §4.2 — LINK ABERTO: os únicos estados em que o pagador tem um link que pode pagar. É o conjunto da UNIQUE parcial
// do banco (`impound_payment_intents_live_link_key`, M-REC-1). O repositório em memória usa ESTA constante para imitar
// a UNIQUE, e o T-DOM-26 confere que ela é igual à lista do `WHERE` do índice no `migration.sql` (emenda F-1).
export const LIVE_LINK_STATUSES = ["pending", "cancel_requested"] as const;

// §4.2/§4.8 — INTENÇÃO VIVA: regra da APLICAÇÃO, sob a trava do processo (§5.2 (e)). O processo não ganha cobrança nova
// enquanto alguma intenção dele estiver num destes estados. NÃO é a UNIQUE do banco (P-REC-27).
export const LIVE_INTENT_STATUSES = ["pending", "cancel_requested", "funds_held", "disputed"] as const;
export const HELD_FUNDS_STATUSES = ["funds_held", "disputed"] as const;

// §4.1 — motivo de toda parte RETIDA (`held_amount > 0 ⇔ held_reason`).
export const HELD_REASONS = [
  "amount_short",
  "overpayment",
  "duplicate_payment",
  "paid_after_cancel",
  "paid_after_expire",
  "paid_after_manual_settlement",
  "paid_after_reversal",
  "reversal_remainder",
  "refund_requested",
  "refund_unclassified",
  "chargeback_disputed",
  "yard_account_unavailable",
  "period_closed",
  "settlement_blocked",
] as const;
export type HeldReason = (typeof HELD_REASONS)[number];

// §4.1 — em `settled`, o retido (se houver) só pode ser excedente ou pagamento em dobro.
export const SETTLED_HELD_REASONS = ["overpayment", "duplicate_payment"] as const;

// §4.4 M1 (coluna CR) — por que o sistema pediu o cancelamento. O motivo decide o `held_reason` se o pagamento chegar
// na corrida (cancel/due_changed/sibling_funds_held/connection_retired → paid_after_cancel; expire → paid_after_expire;
// manual_settlement → paid_after_manual_settlement).
export const CANCEL_REASONS = ["cancel", "expire", "manual_settlement", "due_changed", "sibling_funds_held", "connection_retired"] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

// P-REC-1 — meios obrigatórios da conexão legada. O Stripe tem requisitos próprios e recusa débito.
export const PAYMENT_METHODS = ["pix", "credit_card", "debit_card"] as const;
export const ACCEPTED_PAYMENT_METHODS = [...PAYMENT_METHODS, "boleto"] as const;
export type PaymentMethod = (typeof ACCEPTED_PAYMENT_METHODS)[number];

export function ledgerMethod(method: string, methods: readonly string[]) {
  if (method !== "card") return method;
  const cards = methods.filter(value => value === "credit_card" || value === "debit_card");
  return cards.length === 1 ? cards[0] : undefined;
}

// P-REC-3 — só a TAXA DE PÁTIO é cobrável on-line: os encargos exigíveis do ledger do charging (remoção, diária e
// avulso). Multa e taxa do órgão "por lá" (REGISTRO-PENDENTE.md:86): nenhuma linha nem intenção as representa. O
// ADJUSTMENT não é encargo, é correção (entra no líquido da linha que aponta).
export const PAYABLE_CHARGE_KINDS = ["REMOVAL", "DAILY", "ADDITIONAL"] as const;
export type PayableChargeKind = (typeof PAYABLE_CHARGE_KINDS)[number];

// P-REC-22b (emenda §3.1, §6.2.3) — a conta de uma cobrança é a conexão PRÓPRIA da organização OU a conexão do GRUPO
// de que ela é membro. **Não há variante para a conta da plataforma**: o pátio nunca cobra nela, em modo nenhum.
export type IntentAccount =
  | { readonly scope: "organization"; readonly connectionId: string }
  | { readonly scope: "group"; readonly groupId: string; readonly groupConnectionId: string };
export type IntentAccountScope = IntentAccount["scope"];

// Os motivos de recusa da resolução da conta (emenda §2.2). O REC-01 só define a porta; o REC-04 injeta o resolvedor real.
export const PAYMENT_RESOLVER_REASONS = [
  "yard_required",
  "yard_provider_not_active",
  "provider_not_configured",
  "adapter_unavailable",
  "payment_mode_unset",
  "payment_group_unset",
  "group_connection_not_active",
  "connection_not_active",
  "provider_not_validated",
  "credential_unreadable",
  "payment_methods_insufficient",
] as const;
export type PaymentResolverReason = (typeof PAYMENT_RESOLVER_REASONS)[number];

// K1 (emenda §12; achado C2-2 da junta do #488) — a porta devolve a conta COM O DONO dela, e o serviço confere o dono contra a
// organização do ator antes de gravar qualquer coisa:
// - `organization`: `ownerTenantId` tem de ser o `tenantId` do ator, senão 422 `payment_connection_not_owned`;
// - `group`: o `tenantId` do ator tem de estar em `memberTenantIds`. TODO de contrato (REC-04): no REC-01 não existe tabela de
//   grupo nem pertença a conferir, e o escopo de grupo é RECUSADO com 422 `group_scope_unavailable`; o REC-04 troca a recusa pela
//   checagem real de pertença (M-REC-14).
export type ResolvedAccount =
  | { readonly scope: "organization"; readonly connectionId: string; readonly ownerTenantId: string }
  | {
      readonly scope: "group";
      readonly groupId: string;
      readonly groupConnectionId: string;
      readonly memberTenantIds: readonly string[];
    };

export type PaymentProviderSource = "yard" | "organization_default";

export type PaymentConnectionResolution =
  | { readonly ok: true; readonly account: ResolvedAccount; readonly provider: string; readonly source?: PaymentProviderSource; readonly methods: readonly PaymentMethod[] }
  | { readonly ok: false; readonly reason: PaymentResolverReason };

// Porta da conexão (REC-04 injeta a real). PADRÃO FAIL-CLOSED: recusa com `payment_mode_unset` (LO-5/Q8b: sem modo, só
// baixa manual). Não é "noop": o padrão RECUSA.
export interface PaymentConnectionPort {
  resolve(tenantId: string, yardId?: string): Promise<PaymentConnectionResolution>;
  resolveInTransaction?(
    tx: import("@prisma/client").Prisma.TransactionClient,
    tenantId: string,
    yardId?: string,
  ): Promise<PaymentConnectionResolution>;
}

// Portão do canal (REC-02a injeta o real). PADRÃO FAIL-CLOSED: desligado → 422 `channel_disabled`, nada chama fora.
export interface OnlinePaymentChannelGate {
  isEnabled(tenantId: string): Promise<boolean>;
}

// §4.1 — a intenção. Dinheiro em CENTAVOS INTEIROS na app (no banco, Decimal(12,2), conversão exata).
export type ImpoundPaymentIntent = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly status: IntentStatus;
  readonly cancelReason?: CancelReason;
  readonly currency: string;
  readonly amountCents: number;
  readonly paidCents: number;
  readonly appliedCents: number;
  readonly heldCents: number;
  readonly heldReason?: HeldReason;
  readonly refundedCents: number;
  readonly methods: readonly PaymentMethod[];
  readonly payerName: string;
  readonly payerDocument: string;
  readonly provider: string;
  readonly providerSource?: PaymentProviderSource;
  readonly account: IntentAccount;
  readonly externalChargeId?: string;
  readonly payUrl?: string;
  readonly pixCopyPaste?: string;
  readonly boletoLine?: string;
  readonly boletoUrl?: string;
  readonly expiresAt: Date;
  readonly settledChargeIds: readonly string[];
  readonly settledAt?: Date;
  readonly reversedAt?: Date;
  readonly createdBy?: string;
  readonly publicPrincipalId?: string;
  readonly updatedBy?: string;
  readonly clientActionId?: string;
  readonly requestDigest?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// v3 §5.5 — a referência GLOBAL (só ids e datas: nem valor, nem PII, nem estado de dinheiro).
export const WATCH_LEVELS = ["open", "hot", "warm", "cold", "none"] as const;
export type WatchLevel = (typeof WATCH_LEVELS)[number];

export type ImpoundPaymentRef = {
  readonly intentId: string;
  readonly tenantId: string;
  readonly provider: string;
  readonly providerSource?: PaymentProviderSource;
  readonly account: IntentAccount;
  readonly externalChargeId?: string;
  readonly watch: WatchLevel;
  readonly nextCheckAt?: Date;
  readonly watchUntil?: Date;
  readonly refundRequestedAt?: Date;
};

// A linha de fila que o canal (REC-02a) despacha. Só ids e a referência tipada `patio:<id>`; corpo sem segredo e SEM
// `split` (R-KEEP-5).
export type PatioOutboxLine = {
  readonly kind: "patio_charge_create";
  readonly tenantId: string;
  readonly intentId: string;
  readonly reference: string;
  // B-LEG-M03-05 (05b-1-R2, emenda 05b-R2-2112) — os retratos do livro que nascem no MESMO `tx` da intenção. Lista vazia =
  // nenhum livro (2 ou 3 meios, PERGUNTA-DONO-05b-1 aberta; ou sem porta de entradas): o caminho durável recusa como hoje.
  readonly ledgers: readonly ImpoundPaymentLedgerSnapshot[];
};

// B-LEG-M03-05 (05b-1-R2, R2.4 item 1) — as entradas do livro de UM meio: regra de repasse do pátio, margem e tarifa. Vêm
// do SERVIDOR (nunca do corpo do pedido). PADRÃO FAIL-CLOSED: `REFUSING_LEDGER_INPUTS_PORT` recusa com
// `ledger_inputs_unset`; margem desconhecida nunca vira zero.
export type ImpoundLedgerInputsRequest = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly processId: string;
  readonly serviceDueCents: number;
  readonly method: PaymentMethod;
  readonly at: Date;
};

export type ImpoundLedgerInputs = Omit<CreateLedgerInput, "tenantId" | "intentId" | "operation" | "createdBy">;

export type ImpoundPayoutReservation = Pick<ReservePayoutPlanInput, "yardActive" | "rule" | "plan">;

export type ImpoundLedgerInputsResolution =
  | { readonly ok: true; readonly value: ImpoundLedgerInputs; readonly payout?: ImpoundPayoutReservation }
  | { readonly ok: false; readonly reason: string };

export interface ImpoundLedgerInputsPort {
  resolve(input: ImpoundLedgerInputsRequest): Promise<ImpoundLedgerInputsResolution>;
}

export type PublicPaymentSession = Readonly<{ tenantId: string; processId: string }>;
export type PublicPaymentMethod = Extract<PaymentMethod, "pix" | "credit_card">;
export type PublicPaymentAction = Readonly<{ method: PublicPaymentMethod; clientActionId: string }>;
export type PublicPaymentPayer = Readonly<{ id: string; name: string; document: string }>;

export type NewIntentInput = {
  readonly id?: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly methods: readonly PaymentMethod[];
  readonly payerName: string;
  readonly payerDocument: string;
  readonly provider: string;
  readonly providerSource?: PaymentProviderSource;
  readonly account: IntentAccount;
  readonly expiresAt: Date;
  readonly requestDigest?: string;
  readonly occurredAt: Date;
} & (
  | { readonly actorId?: string; readonly publicPrincipalId?: never; readonly clientActionId?: string }
  | { readonly actorId?: never; readonly publicPrincipalId: string; readonly clientActionId: string }
);

// §5.1 — o devido CAPADO ao teto (dono = charging). `undefined` = processo inexistente para a organização.
export type SettleableDue = {
  readonly dueCents: number;
  readonly overAccruedUnreconciled: boolean;
  readonly currency: string;
  // Só na simulação: o instante cotado, para ler as taxas vigentes naquele dia.
  readonly projectedAt?: Date;
};

// B-LEG-M03-07 A-02 — cotação de outro dia: a data pedida e o relógio de quem pede.
export type DueProjection = { readonly asOf: string; readonly now: Date };

// §5.2 (c) — o estado do processo e do dossiê de liberação, lido SOB a trava do processo.
export type ProcessReleaseState = {
  readonly processStatus: string;
  readonly activeReleaseKind?: "STANDARD" | "FOR_REPAIR";
  // B-LEG-M03-05 (05b-1-R2) — o pátio do processo, lido SOB a trava (o livro grava `yard_id`). Ausente = sem pátio.
  readonly yardId?: string;
};

// B-LEG-M03-06a — fatia 06a: o envelope CONFIÁVEL que o ingresso global de taxa de pátio entrega ao consumidor, DEPOIS da
// reconsulta server-side (R-WH-4) e da resolução do vínculo interno. Não carrega segredo, header, corpo bruto nem tenant
// vindo de payload: vem do nosso índice (`resolveImpoundPaymentReference`) + do resultado da reconsulta do provedor.
export type TrustedImpoundPayment = Pick<ChargeLookup,
  "refundedCents" | "refunds" | "disputed" | "disputeId" | "disputedCents" | "disputedAt" | "disputeResult" | "disputeMovements"
> & {
  readonly tenantId: string;
  readonly intentId: string;
  readonly provider: string;
  readonly externalEventId: string;
  readonly externalResourceId: string;
  readonly receivedAt: Date;
  readonly providerPaidAt?: Date;
  readonly chargeStatus?: ChargeLookup["status"];
  readonly stripeCharge?: {
    readonly intentId: string;
    readonly chargeId?: string;
    readonly sessionId?: string;
    readonly method?: string;
    readonly ledgerReference?: string;
    readonly feeMovementId?: string;
    /** Bruto acumulado que o aviso de captura prova na data providerPaidAt, quando paidCents traz o bruto atual do ajuste. */
    readonly capturedOnEventCents?: number;
    readonly previousCapturedCents?: number;
    readonly adjustmentPending: boolean;
  };
  /** `undefined` = a reconsulta não confirmou pagamento (nunca vira zero, R4/E1). */
  readonly paidCents?: number;
  /** `undefined` = a tarifa do provedor ainda não veio (nunca vira zero, R4/E1). */
  readonly providerFeeCents?: number;
};

// O resultado do consumidor de pátio. `pending_reconciliation` mantém o recibo global `received` retomável, sem efeito
// financeiro; `applied`/`ignored`/`rejected` encerram o evento no orquestrador global.
export type ImpoundReconcileOutcome = "pending_reconciliation" | "applied" | "ignored" | "rejected";

// O vínculo interno único (organização + intenção) resolvido pela referência `patio:<intentId>`.
export type ResolvedImpoundPayment = {
  readonly intentId: string;
  readonly tenantId: string;
};

// R3.4 — a porta canônica do consumidor, declarada do lado consumidor pela 06a e provada com dublê. A implementação
// concreta (ledger/aplicador) é da 05b-1/05b-3. Nada aqui recebe segredo, header, raw body ou tenant externo.
export interface ImpoundSettlementPort {
  reconcileTrustedImpoundPayment(input: TrustedImpoundPayment): Promise<ImpoundReconcileOutcome>;
  reconcileTrustedImpoundPaymentAdjustment?(input: TrustedImpoundPayment): Promise<ImpoundReconcileOutcome>;
  reprojectTrustedImpoundPayment?(input: TrustedImpoundPayment): Promise<void>;
}

export class ImpoundPaymentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ImpoundPaymentError";
  }
}

export class IntentAccountError extends ImpoundPaymentError {
  constructor() {
    super(422, "ONLINE_PAYMENT_UNAVAILABLE", "account_not_allowed", "The resolved account is not allowed for a yard fee charge.");
    this.name = "IntentAccountError";
  }
}

export type OnlineServiceBalances = Readonly<{
  paidCents: number;
  appliedCents: number;
  heldCents: number;
  refundedCents: number;
  heldReason?: HeldReason | undefined;
}>;

export type OnlinePaymentReceiptContribution = OnlineServiceBalances & Readonly<{
  grossCents: number;
  isDuplicate: boolean;
}>;

export type OnlinePaymentMoneyEvent = Readonly<{
  id: string;
  tenantId: string;
  receiptId: string;
  kind: "capture" | "refund" | "dispute_debit" | "dispute_credit";
  providerFactKey: string;
  providerMovementId?: string;
  grossCents: number;
  occurredAt: Date;
  disputeDebitEventId?: string;
}> & (
  | Readonly<{ state: "observed"; accountId?: string }>
  | Readonly<{ state: "effective"; serviceCents: 0; accountId: string; effectiveAt: Date }>
  | Readonly<{
      state: "posted";
      serviceCents: number;
      accountId: string;
      entryId: string;
      postingDate: string;
      effectiveAt: Date;
    }>
);
