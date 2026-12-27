// O consumidor confere o vínculo no índice antes de entregar dinheiro confirmado à unidade da baixa.

import type {
  ImpoundReconcileOutcome,
  ImpoundSettlementPort,
  ResolvedImpoundPayment,
  TrustedImpoundPayment,
} from "./impound-payment.types.js";

/** A aplicação concreta (05b): o que grava no ledger e aplica financeiramente ao pátio. A chave de idempotência vem pronta. */
export type ImpoundSettlementApply = (
  input: TrustedImpoundPayment,
  opts: { readonly idempotencyKey: string },
) => Promise<ImpoundReconcileOutcome>;

export type ImpoundSettlementAdapterDeps = {
  /** Resolve `patio:<intentId>` de volta ao vínculo interno dono → intenção (o mesmo resolvedor do orquestrador). */
  readonly resolveReference: (ref: string) => Promise<ResolvedImpoundPayment | null>;
  /** A aplicação concreta (05b). Ausente = nada a aplicar: `pending_reconciliation` retomável. */
  readonly apply?: ImpoundSettlementApply;
  readonly applyAdjustment?: ImpoundSettlementApply;
  readonly reproject?: (input: TrustedImpoundPayment) => Promise<void>;
};

export function createImpoundSettlementAdapter(deps: ImpoundSettlementAdapterDeps): ImpoundSettlementPort {
  async function apply(input: TrustedImpoundPayment, consumer?: ImpoundSettlementApply): Promise<ImpoundReconcileOutcome> {
    if (!hasPositivePayment(input)) return "pending_reconciliation";
    // Revalida intenção e organização no índice do pátio antes de entregar o fato.
    const resolved = await deps.resolveReference(`patio:${input.intentId}`);
    if (resolved?.intentId !== input.intentId || resolved.tenantId !== input.tenantId) return "rejected";
    if (!consumer) return "pending_reconciliation";
    return consumer(input, { idempotencyKey: `${input.provider}:${input.externalEventId}` });
  }

  return {
    reconcileTrustedImpoundPayment: input => apply(input, deps.apply),
    reconcileTrustedImpoundPaymentAdjustment: input => apply(input, deps.applyAdjustment),
    ...(deps.reproject ? {
      async reprojectTrustedImpoundPayment(input: TrustedImpoundPayment) {
        if (!hasPositivePayment(input)) return;
        const resolved = await deps.resolveReference(`patio:${input.intentId}`);
        if (resolved?.intentId === input.intentId && resolved.tenantId === input.tenantId) {
          await deps.reproject?.(input);
        }
      },
    } : {}),
  };
}

function hasPositivePayment({ paidCents }: TrustedImpoundPayment): boolean {
  return paidCents !== undefined && Number.isSafeInteger(paidCents) && paidCents > 0;
}