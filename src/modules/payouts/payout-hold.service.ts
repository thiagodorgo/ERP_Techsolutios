import type { ReadLegacyPayoutPosition } from "./payout-legacy-confirmation.port.js";
import { HUNDRED_PERCENT_SCALED, percentageToScaled } from "./payout-shares.js";
import type {
  LegacyChargePosition,
  PayoutObligationReceipt,
  PayoutObligationRecipientCredit,
  PayoutObligationScope,
} from "./payout-obligation.types.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { appendPayoutOutboxEventTx } from "./payout-outbox-prisma.repository.js";
import { PrismaPayoutHoldRepository, type PayoutHoldRow } from "./payout-hold-prisma.repository.js";
import { PayoutError, type PayoutActor } from "./payout.types.js";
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

// -----------------------------------------------------------------------------------------------
// B-LEG-M05-03 F2 — liberação do repasse retido (G2/G4). A trava FOR UPDATE + a UNIQUE parcial
// (tenant_id, hold_id) de payout_hold_releases garantem que soltar duas vezes não paga duas
// vezes; o gatilho de ciclo de vida do hold garante que a soma de solto + estornado nunca
// passa do retido. A linha de payout_outbox_events nasce PENDING na MESMA transação do dinheiro.
// -----------------------------------------------------------------------------------------------

export type PayoutHoldReleaseResult =
  | { status: "REQUESTED"; releaseId: string; outboxEventId: string; releasedCents: bigint; remainingCents: bigint }
  | { status: "REPLAY"; releaseId: string; releasedCents: bigint };

/**
 * G3: regra ATIVA e conta confirmada são lidas NO BANCO, na MESMA transação do release —
 * nunca do corpo do pedido (âncora M35 do plano). Devolve o snapshot a gravar na release.
 */
async function payout_hold_release_rule_check(
  repo: PrismaPayoutHoldRepository,
  tenantId: string,
  hold: PayoutHoldRow,
) {
  if (!hold.ruleId || !hold.dueRecipientId) {
    throw new PayoutError(409, "hold_rule_unconfirmed", "Hold requires an active rule and a confirmed account.");
  }
  const snapshot = await repo.readConfirmedReleaseRule(tenantId, hold.ruleId, hold.dueRecipientId);
  if (!snapshot) {
    throw new PayoutError(409, "hold_rule_unconfirmed", "Hold requires an active rule and a confirmed account.");
  }
  return snapshot;
}

/**
 * Registra a solicitação e seu evento pendente na transação do chamador.
 * O saldo permanece retido até o crédito comprovado. Replay reutiliza o mesmo pedido.
 */
export async function releasePayoutHoldTx(
  tx: Prisma.TransactionClient,
  input: {
    readonly tenantId: string;
    readonly holdId: string;
    readonly target: string;
    readonly idempotencyKey: string;
    readonly reason: string;
    readonly occurredAt: Date;
  },
): Promise<PayoutHoldReleaseResult> {
  const repo = new PrismaPayoutHoldRepository(tx);
  const hold = await repo.lockHold(input.tenantId, input.holdId);
  if (!hold) throw new PayoutError(404, "not_found", "Payout hold was not found.");
  if (hold.status === "CANCELLED") throw new PayoutError(409, "hold_not_releasable", "O saldo retido foi cancelado.");
  const existing = await repo.findRelease(input.tenantId, input.holdId, input.idempotencyKey);
  if (existing) return { status: "REPLAY", releaseId: existing.id, releasedCents: existing.releasedCents };
  if (hold.status !== "DUE" || hold.remainingCents <= 0n) {
    throw new PayoutError(409, "hold_not_releasable", "Hold is already released or cancelled.");
  }
  const ruleSnapshot = await payout_hold_release_rule_check(repo, input.tenantId, hold);
  const releasedCents = hold.remainingCents;
  const percentage = ruleSnapshot.rule.percentage ?? ruleSnapshot.rule.yardPercentage;
  if (percentage === null) {
    throw new PayoutError(409, "hold_rule_unconfirmed", "O percentual do acerto precisa estar confirmado.");
  }
  const yardCents = (releasedCents * percentageToScaled(percentage) + HUNDRED_PERCENT_SCALED / 2n) / HUNDRED_PERCENT_SCALED;
  const managerResidualCents = releasedCents - yardCents;
  const outboxEventId = await appendPayoutOutboxEventTx(tx, {
    tenantId: input.tenantId,
    aggregateType: "hold_release",
    aggregateId: hold.id,
    eventType: "hold_release",
    target: input.target,
    idempotencyKey: input.idempotencyKey,
    occurredAt: input.occurredAt,
    payload: { holdId: hold.id, chargeId: hold.chargeId, releasedCents: releasedCents.toString(), reason: input.reason },
  });
  const release = await repo.createRelease({
    tenantId: input.tenantId, holdId: input.holdId, outboxEventId, ruleSnapshot, releasedCents, yardCents, managerResidualCents,
  });
  return { status: "REQUESTED", releaseId: release.id, outboxEventId, releasedCents, remainingCents: hold.remainingCents };
}

type ReachResolver = (input: { readonly tenantId: string; readonly actorUserId: string }) => Promise<EffectiveUserAccessScope>;

export class PayoutHoldService {
  constructor(
    private readonly client: PrismaClient,
    private readonly reachOf: ReachResolver = resolveActorReach,
    private readonly clock: () => Date = () => new Date(),
    private readonly readLegacyPosition?: ReadLegacyPayoutPosition,
  ) {}

  async release(actor: PayoutActor, holdId: string, input: { target: string; idempotencyKey: string; reason: string }) {
    const scope = await this.reachOf({ tenantId: actor.tenantId, actorUserId: actor.userId });
    return withTenantRls(this.client, actor.tenantId, async (tx) => {
      const repo = new PrismaPayoutHoldRepository(tx);
      const hold = await repo.lockHold(actor.tenantId, holdId);
      if (!hold) throw new PayoutError(404, "not_found", "Payout hold was not found.");
      // Escopo de organização/pátio: hold de pátio irmão responde 404, sem revelar existência.
      if (!scope.organizationWide && ![...scope.yardIds].includes(hold.yardId)) {
        throw new PayoutError(404, "not_found", "Payout hold was not found.");
      }
      if (hold.status === "CANCELLED") throw new PayoutError(409, "hold_not_releasable", "O saldo retido foi cancelado.");
      const idempotencyKey = `hold-release:${holdId}:${input.idempotencyKey}`;
      const existing = await repo.findRelease(actor.tenantId, holdId, idempotencyKey);
      if (existing) return { status: "REPLAY", releaseId: existing.id, releasedCents: existing.releasedCents } as const;

      const source = await repo.readReleaseSource(hold);
      const position = source && this.readLegacyPosition
        ? await this.readLegacyPosition(tx, { tenantId: actor.tenantId, yardId: hold.yardId, obligationKey: source.obligation_key })
        : undefined;
      const releasable = source && (this.readLegacyPosition
        ? newPayoutDisposition(source.obligation_key, position) === "RELEASABLE"
        : source.payout === "RELEASABLE");
      if (!releasable || !source) {
        throw new PayoutError(409, "hold_legacy_unconfirmed", "A posição do pagamento antigo ainda precisa ser confirmada.");
      }
      const provider = source.provider;
      if (provider !== input.target) {
        throw new PayoutError(422, "invalid_request", "O provedor informado diverge do pagamento.");
      }
      return releasePayoutHoldTx(tx, {
        tenantId: actor.tenantId, holdId, target: provider,
        idempotencyKey, reason: input.reason, occurredAt: this.clock(),
      });
    });
  }
}
