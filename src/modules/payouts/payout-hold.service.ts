import type {
  LegacyChargePosition,
  PayoutObligationReceipt,
  PayoutObligationRecipientCredit,
  PayoutObligationScope,
} from "./payout-obligation.types.js";
import { newPayoutDisposition } from "./payout-settlement.service.js";

/**
 * Fatos da porta de liberação do repasse retido: o escopo do hold devido ao pátio e os
 * fatos que o escritor da F1 já resolveu e persistiu sob a trava canônica da obrigação
 * (recibo PRIMARY/DUPLICATE_HELD e posição da cobrança antiga). Ausência de fato ou de
 * prova retém; nada aqui reconsulta fonte externa.
 */
export interface PayoutHoldLegacyGateFacts {
  /** Organização + pátio + obrigação canônica do hold. */
  hold: PayoutObligationScope;
  /** Recibo persistido pela F1 para a obrigação. Ausência retém. */
  receipt?: PayoutObligationReceipt;
  /** Posição da cobrança antiga resolvida pelo escritor. Ausência de prova retém. */
  legacyChargePosition?: LegacyChargePosition;
  /** Recibo persistido do pagamento antigo vinculado ao extrato da posição. */
  legacyReceipt?: PayoutObligationReceipt;
}

/**
 * Decisão da porta da cobrança antiga sobre o repasse retido (PP-R3-01 = A).
 * `LEGACY_CHARGE_NO_LONGER_HOLDS` diz APENAS que a cobrança antiga deixou de segurar a
 * liberação: NÃO autoriza pagar. Regra ACTIVE, conta confirmada, `remaining_amount > 0`
 * e trava `FOR UPDATE` do hold continuam com o gravador (plano §2 "Hold").
 */
export type PayoutHoldLegacyChargeGateDecision =
  | { status: "LEGACY_CHARGE_NO_LONGER_HOLDS" }
  | {
      status: "HELD_BY_LEGACY_CHARGE";
      reason:
        | "ABSENT_FACT"
        | "DUPLICATE_HELD"
        | "FOREIGN_SCOPE"
        | "UNPROVEN_POSITION";
    }
  | {
      /** Retém e vai para conferência: posição final com crédito comprovado ao parceiro. */
      status: "HELD_FOR_CONFERENCE";
      reason: "FINAL_WITH_PARTNER_CREDIT";
      evidenceRef: string;
      recipientCredits: readonly PayoutObligationRecipientCredit[];
    };

/**
 * Recorta a decisão de elegibilidade da liberação do repasse retido. Função pura:
 * devolve a decisão tipada ao futuro gravador; não aciona payout, não grava, não
 * muda estado persistido nem cancela retenção por duplicidade.
 */
export function decidePayoutHoldLegacyGate(
  facts: PayoutHoldLegacyGateFacts,
): PayoutHoldLegacyChargeGateDecision {
  const { hold, receipt, legacyChargePosition } = facts;
  // Sem confirmação comprovada persistida, a decisão segue retida.
  if (!receipt) return { status: "HELD_BY_LEGACY_CHARGE", reason: "ABSENT_FACT" };
  // Caso retido por duplicidade nunca libera; a devolução corre pelo caso próprio.
  if (receipt.kind === "DUPLICATE_HELD") {
    return { status: "HELD_BY_LEGACY_CHARGE", reason: "DUPLICATE_HELD" };
  }
  // Fato de outra organização, outro pátio ou outra obrigação não prova nada deste hold.
  if (
    receipt.tenantId !== hold.tenantId ||
    receipt.yardId !== hold.yardId ||
    receipt.obligationKey !== hold.obligationKey
  ) {
    return { status: "HELD_BY_LEGACY_CHARGE", reason: "FOREIGN_SCOPE" };
  }
  // Posição final com crédito ao parceiro retém e vai para conferência, preservando a
  // prova e as referências por recebedor do fato persistido.
  if (
    legacyChargePosition?.state === "FINAL_WITH_PARTNER_CREDIT" &&
    legacyChargePosition.obligationKey === hold.obligationKey &&
    hasReference(legacyChargePosition.evidenceRef)
  ) {
    const { legacyReceipt } = facts;
    if (
      legacyReceipt?.channel !== "LEGACY" ||
      legacyReceipt.tenantId !== hold.tenantId ||
      legacyReceipt.yardId !== hold.yardId ||
      legacyReceipt.obligationKey !== hold.obligationKey ||
      legacyReceipt.evidenceRef !== legacyChargePosition.evidenceRef ||
      !hasReference(legacyReceipt.paymentRef) ||
      !legacyReceipt.recipientCredits.length ||
      !legacyReceipt.recipientCredits.every((credit) =>
        hasReference(credit.recipientRef) &&
        hasReference(credit.creditRef) &&
        Number.isSafeInteger(credit.creditedCents) &&
        credit.creditedCents > 0
      )
    ) {
      return { status: "HELD_BY_LEGACY_CHARGE", reason: "UNPROVEN_POSITION" };
    }
    return {
      status: "HELD_FOR_CONFERENCE",
      reason: "FINAL_WITH_PARTNER_CREDIT",
      evidenceRef: legacyReceipt.evidenceRef,
      recipientCredits: legacyReceipt.recipientCredits.map((credit) => ({ ...credit })),
    };
  }
  // Uma regra só: a classificação da posição é a mesma que a F1 persistiu no recibo.
  return newPayoutDisposition(hold.obligationKey, legacyChargePosition) === "RELEASABLE"
    ? { status: "LEGACY_CHARGE_NO_LONGER_HOLDS" }
    : { status: "HELD_BY_LEGACY_CHARGE", reason: "UNPROVEN_POSITION" };
}

function hasReference(reference: unknown): reference is string {
  return typeof reference === "string" && reference.trim().length > 0;
}
