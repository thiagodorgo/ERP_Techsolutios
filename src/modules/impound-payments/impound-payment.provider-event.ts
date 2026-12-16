// B-LEG-M03-06a — o consumidor PADRÃO, FALHA-FECHADA, que a fatia 06a entrega plugado na fila durável. Zero efeito
// financeiro por desenho: `apply` é a aplicação concreta (05b-1/05b-3, o ledger + aplicador do pátio), e sem ela o evento
// fica `pending_reconciliation` (recibo `received` retomável). Só aplica valores CONFIRMADOS pela reconsulta e com tarifa do
// provedor CONHECIDA — ausência nunca vira zero (R4/E1). Re-valida a ORGANIZAÇÃO do envelope contra o índice interno antes de
// qualquer efeito (R4/T-R2-07, defesa em profundidade além do orquestrador).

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
};

export function createImpoundSettlementAdapter(deps: ImpoundSettlementAdapterDeps): ImpoundSettlementPort {
  return {
    async reconcileTrustedImpoundPayment(input: TrustedImpoundPayment): Promise<ImpoundReconcileOutcome> {
      // R4/E1 — sem valor pago confirmado pela reconsulta, nada a aplicar; sem tarifa do provedor, idem: nunca zero.
      if (input.paidCents === undefined) return "pending_reconciliation";
      if (input.providerFeeCents === undefined) return "pending_reconciliation";
      // Re-resolve o vínculo interno pela referência canônica e re-valida a ORGANIZAÇÃO do envelope contra o índice (T-R2-07).
      const resolved = await deps.resolveReference(`patio:${input.intentId}`);
      if (!resolved || resolved.tenantId !== input.tenantId) return "rejected";
      // Sem o aplicador concreto (05b ainda ausente), fica retomável em vez de descartar o evento.
      if (!deps.apply) return "pending_reconciliation";
      return deps.apply(input, { idempotencyKey: `${input.provider}:${input.externalEventId}` });
    },
  };
}