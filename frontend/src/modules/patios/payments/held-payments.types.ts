import type { ImpoundPaymentApiContext } from "./impound-payments.types";

export type HeldPaymentsApiContext = ImpoundPaymentApiContext & { readonly tenantId?: string };

export const HELD_MOVEMENT_KINDS = ["capture", "refund", "dispute_debit", "dispute_credit"] as const;
export type HeldMovementKind = (typeof HELD_MOVEMENT_KINDS)[number];

export type HeldMovement = {
  readonly id: string;
  readonly kind: HeldMovementKind | null;
  /** Quando o dinheiro se moveu de verdade. */
  readonly occurredAt: string;
  /** Dia do lançamento no Financeiro. `null` = ainda não lançado. */
  readonly postingDate: string | null;
  readonly serviceCents: number | null;
};

export type HeldPayment = {
  readonly id: string;
  readonly processId: string;
  readonly plate: string | null;
  readonly heldCents: number;
  readonly reason: string | null;
  readonly paidAt: string | null;
  readonly movements: readonly HeldMovement[];
  /** Algum lançamento deste pagamento ainda não terminou no servidor. */
  readonly pending: boolean;
};

export type HeldPaymentPage = { readonly items: readonly HeldPayment[]; readonly total: number };

/** O que dá para fazer com o valor, pelo motivo. `unknown` = motivo que a tela não conhece: nenhum botão. */
export type HeldPaymentGroup = "applicable" | "short" | "return" | "unknown";

export type ApplyHeldBody = { readonly client_action_id: string; readonly note?: string };

/** O envio que ficou sem resposta, guardado nesta aba do navegador para ser repetido igual. */
export type PendingHeldApply = { readonly body: ApplyHeldBody; readonly due: string };

export type AppliedHeld = {
  readonly settlementId: string;
  readonly amount: string;
  readonly currency: string;
  readonly postingDate: string | null;
};
