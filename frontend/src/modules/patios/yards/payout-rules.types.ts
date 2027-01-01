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

export type PayoutRulePart = { readonly recipientId: string; readonly recipientName: string; readonly percentage: string };

/** Regra de um recebedor só, ou dividida entre os recebedores do pátio, com a parte de cada um. */
export type PayoutRuleShare =
  | { readonly kind: "single"; readonly recipientId: string; readonly percentage: string }
  | { readonly kind: "shared"; readonly parts: readonly PayoutRulePart[] };

export type PayoutRuleExample = {
  readonly paymentMethod: "pix";
  readonly serviceDue: string;
  readonly gatewayFee: string;
  readonly invoiceTax: string;
  readonly municipalTax: string;
  readonly distributableBase: string;
  readonly platformMargin: string;
  readonly gross: string;
  readonly yardPercentage: string;
  readonly yardAmount: string;
};

export type PayoutRule = {
  readonly id: string;
  readonly share: PayoutRuleShare;
  /** Percentual da base devido ao pátio, distinto da divisão entre os recebedores. */
  readonly yardPercentage?: string | null;
  readonly example?: PayoutRuleExample | null;
  readonly version: number | null;
  readonly effectiveFrom: string | null;
};

export type PayoutPendingReason = "awaiting_confirmation" | "active_rule_exists";

/** Regra trazida do sistema antigo, sem vigência: só vale depois de confirmada. */
export type PendingPayoutRule = PayoutRule & {
  /** Vale para um item da tabela de preço, e não para o pátio inteiro. */
  readonly forItem: boolean;
  /** O item e o tipo de veículo da tabela a que a regra se aplica; `null` = o servidor não informou. */
  readonly itemName: string | null;
  /** Já há regra em vigor no mesmo alcance: esta ficou para trás e nunca mais entra em vigor. */
  readonly obsolete: boolean;
  /** O servidor diz se o rascunho ainda pode ser confirmado; sem um "sim" claro, não se oferece o botão. */
  readonly confirmable: boolean;
  readonly pendingReason: PayoutPendingReason | null;
};

/** Uma versão que valeu, ou ainda vale, no pátio ou num item dele. */
export type PayoutRuleVersion = {
  readonly id: string;
  readonly version: number;
  readonly inForce: boolean;
  readonly forItem: boolean;
  readonly itemName: string | null;
  readonly itemScope: { readonly yardPriceSheetId: string; readonly priceSheetItemId: string } | null;
  readonly yardPercentage: string | null;
  readonly parts: readonly PayoutRulePart[];
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly reason: string;
  readonly confirmedAt: string | null;
  readonly confirmedBy: string | null;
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
