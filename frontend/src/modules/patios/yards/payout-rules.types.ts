// B-LEG-M05-10 (F3) — repasse do pátio: o que a tela conhece de `src/modules/payouts/payout.dto.ts`.
// A conta de repasse nunca vem do servidor; só se ela já foi conferida.

export type PayoutRecipientStatus = "PENDING_ACCOUNT" | "ACTIVE" | "INACTIVE";

export type PayoutRecipient = {
  readonly id: string;
  readonly displayName: string;
  readonly status: PayoutRecipientStatus;
  readonly accountConfirmed: boolean;
  readonly effectiveFrom: string | null;
};

/** Regra de um recebedor só, ou dividida entre os sócios (o servidor não devolve as partes). */
export type PayoutRuleShare =
  | { readonly kind: "single"; readonly recipientId: string; readonly percentage: string }
  | { readonly kind: "shared" };

export type PayoutRule = {
  readonly id: string;
  readonly share: PayoutRuleShare;
  readonly version: number | null;
  readonly effectiveFrom: string | null;
};

/** Regra trazida do sistema antigo, sem vigência: só vale depois de confirmada. */
export type PendingPayoutRule = PayoutRule & {
  /** Vale para um item da tabela de preço, e não para o pátio inteiro. */
  readonly forItem: boolean;
  /** Já há regra em vigor no mesmo alcance: esta ficou para trás e nunca mais entra em vigor. */
  readonly obsolete: boolean;
};

export type PayoutRecipientCreatePayload = {
  readonly displayName: string;
  readonly paymentAccountRef: string;
  readonly effectiveFrom: string;
};

export type PayoutAccountConfirmPayload = {
  readonly paymentAccountRef?: string;
  readonly effectiveFrom?: string;
};

export type PayoutRuleCreatePayload = {
  readonly scope: "YARD";
  readonly recipientId: string;
  /** Texto decimal com ponto, de 0 a 100 ("12.5"). Nunca `number`. */
  readonly percentage: string;
  readonly reason: string;
  readonly effectiveFrom: string;
};

export type PayoutAccess = { readonly canReadRules: boolean; readonly canManageRules: boolean };
