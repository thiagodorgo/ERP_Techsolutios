export const IMPOUND_PAYMENT_STATUSES = [
  "pending",
  "cancel_requested",
  "cancelled",
  "expired",
  "settled",
  "funds_held",
  "disputed",
  "reversed",
] as const;

export type KnownImpoundPaymentStatus = (typeof IMPOUND_PAYMENT_STATUSES)[number];
export type ImpoundPaymentStatus = KnownImpoundPaymentStatus | "unknown";

export type ImpoundPayment = {
  readonly id: string;
  readonly status: ImpoundPaymentStatus;
  readonly cancelReason: string | null;
  readonly currency: string;
  readonly amountCents: number;
  readonly amountLabel: string;
  readonly paidCents: number;
  readonly appliedCents: number;
  readonly heldCents: number;
  readonly heldReason: string | null;
  readonly refundedCents: number;
  readonly methods: readonly string[];
  readonly payerName: string;
  readonly payerDocument: string;
  readonly accountScope: "group" | "organization" | null;
  readonly payUrl: string | null;
  readonly pixCopyPaste: string | null;
  readonly expiresAt: string;
  readonly settledAt: string | null;
  readonly reversedAt: string | null;
  readonly createdAt: string;
};

export type ImpoundPaymentApiContext = {
  readonly token?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type CreateImpoundPaymentInput = {
  readonly payerName: string;
  readonly payerDocument: string;
  readonly method: "pix" | "credit_card";
  readonly clientActionId: string;
};

export type ReissueImpoundPaymentInput = CreateImpoundPaymentInput & {
  readonly intentId: ImpoundPayment["id"];
};

export type ImpoundPaymentRequeryResult = {
  readonly status: "confirmed" | "pending_reconciliation";
};

export type ImpoundPaymentReadError = {
  readonly title: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly denied: boolean;
};
