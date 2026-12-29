// B-LEG-M05-04b — o que `GET /legacy-archive/payouts` devolve (ver `legacy-payout-history.types.ts` do servidor). Valores em
// centavos como o sistema antigo gravou: a tela só os escreve, nunca soma nem recalcula.

export type LegacyPayoutRole = "yard" | "manager" | "unknown";

export type LegacyPayoutPart = {
  readonly role: LegacyPayoutRole;
  readonly status: string | null;
  readonly amountCents: number | null;
  readonly balanceCents: number | null;
  readonly feeCents: number | null;
  readonly taxCents: number | null;
  readonly municipalTaxCents: number | null;
  readonly issuedAt: string | null;
  readonly dueAt: string | null;
  readonly paidAt: string | null;
};

export type LegacyPayoutGroup = {
  readonly id: string;
  readonly processId: string | null;
  readonly legacyChargeLabel: string;
  readonly date: string | null;
  readonly status: string | null;
  readonly amountCents: number | null;
  readonly taxCents: number | null;
  readonly municipalTaxCents: number | null;
  readonly parts: readonly LegacyPayoutPart[];
  readonly incomplete: boolean;
  readonly warning: string;
};

export type LegacyPayoutFilters = { readonly processId?: string; readonly from?: string; readonly to?: string; readonly status?: string };
export type LegacyPayoutPage = { readonly groups: readonly LegacyPayoutGroup[]; readonly total: number; readonly nextCursor: string | null };
export type LegacyPayoutStatusView = "loading" | "ready" | "empty" | "error" | "forbidden";
