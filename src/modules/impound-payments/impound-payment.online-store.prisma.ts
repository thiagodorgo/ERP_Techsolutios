import type { Prisma } from "@prisma/client";

import { PrismaFinancialPeriodCloseRepository } from "../financial-titles/financial-title-prisma.repository.js";
import { lockCanonicalObligation } from "../payouts/payout-obligation-lock.js";
import { centsToMoney } from "../charging/charge.validators.js";
import { mapAccount, mapIntent } from "./impound-payment-prisma.repository.js";
import { recordVehicleMarginReversalInTx } from "./vehicle-margin-adjustment.prisma.js";
import { recordVehicleMarginInTx } from "./vehicle-margin-ledger.prisma.js";
import { findConfirmedVehicleDirectAttempt } from "./vehicle-direct-charge.prisma.js";
import { mapMoneyEvent } from "./impound-payment.online-money.prisma.js";
import { recordConfirmedImpoundPayoutCredits, type RecordImpoundPayoutCredits } from "./impound-payment.provider-event.js";
import {
  OnlineChargeBindingConflict, type StripeActLookup, type OnlinePaymentIdentity, type OnlinePaymentReading, type OnlinePaymentReceipt, type OnlinePaymentTrail, type OnlinePaymentUnitStore,
} from "./impound-payment.online-apply.js";
import { ledgerMethod, type HeldReason, type ImpoundPaymentIntent } from "./impound-payment.types.js";

export class PrismaOnlinePaymentStore implements OnlinePaymentUnitStore {
  constructor(private readonly tx: Prisma.TransactionClient, private readonly tenantId: string) {}

  lockPayoutObligation(obligationKey: string) {
    return lockCanonicalObligation(this.tx, this.tenantId, obligationKey);
  }

  recordPayoutCredits: RecordImpoundPayoutCredits = (notice, binding, facts, mode) => {
    if (binding.tenantId !== this.tenantId) throw new Error("Payout confirmation outside settlement unit.");
    return recordConfirmedImpoundPayoutCredits(
      this.tx, notice, binding, facts.payment, facts.legacyChargePosition, facts.legacyConfirmation, mode,
    );
  };

  async projectStripeFee(input: import("../subscription-billing/providers/provider-reconciliation.repository.js").FeeProjection, now: Date) {
    if (input.tenantId !== this.tenantId) throw new Error("Fee projection outside settlement unit.");
    const { projectFeeInTx } = await import("../subscription-billing/providers/provider-reconciliation.prisma.js");
    await projectFeeInTx(this.tx, input, now);
  }

  async isPeriodOpen(month: string): Promise<boolean> {
    return !await new PrismaFinancialPeriodCloseRepository(this.tx).isPeriodClosed(this.tenantId, month);
  }

  async read(input: OnlinePaymentIdentity | StripeActLookup, lock: boolean): Promise<OnlinePaymentReading | undefined> {
    const tx = this.tx;
    const tenantId = this.tenantId;
    const where = { tenant_id: tenantId, id: input.intentId };
    if (lock) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM impound_payment_intents
        WHERE tenant_id = ${tenantId}::uuid AND id = ${input.intentId}::uuid FOR UPDATE
      `;
      if (!rows.length) return;
      await tx.$queryRaw`
        SELECT intent_id FROM impound_payment_refs
        WHERE tenant_id = ${tenantId}::uuid AND intent_id = ${input.intentId}::uuid FOR UPDATE
      `;
      await tx.$queryRaw`
        SELECT id FROM impound_payment_receipts
        WHERE tenant_id = ${tenantId}::uuid AND intent_id = ${input.intentId}::uuid
          AND provider = ${input.provider}
          AND (${"receiptId" in input ? input.receiptId : null}::uuid = id
            OR ${"chargeId" in input ? input.chargeId : null} = external_charge_id) FOR UPDATE
      `;
    }
    const row = await tx.impoundPaymentIntent.findFirst({ where });
    if (!row) return;
    const refRow = await tx.impoundPaymentRef.findFirst({ where: { tenant_id: tenantId, intent_id: input.intentId } });
    const receipts = await tx.impoundPaymentReceipt.findMany({
      where: { tenant_id: tenantId, intent_id: input.intentId },
      orderBy: { id: "asc" },
    });
    const receipt = receipts.find(item => item.provider === input.provider && ("receiptId" in input ? item.id === input.receiptId : item.external_charge_id === input.chargeId));
    const events = receipt ? await tx.impoundPaymentMoneyEvent.findMany({
      where: { tenant_id: tenantId, receipt_id: receipt.id },
      orderBy: { id: "asc" },
    }) : [];
    const method = ledgerMethod(input.method, row.methods);
    if (!method) return;
    if ("directAttempt" in input && input.directAttempt) {
      const { id, ...scope } = input.directAttempt;
      const source = await findConfirmedVehicleDirectAttempt(tx, { tenantId, ...scope }, id, lock);
      const direct = source?.attempt;
      const directMethod = direct?.method === "credit" || direct?.method === "debit" ? direct.method + "_card" : direct?.method;
      if (!source || !direct || direct.intentId !== input.intentId || source.providerIntentId !== input.providerIntentId || directMethod !== method) return;
      const intent = mapIntent(row);
      return {
        intent,
        ref: { provider: "stripe", account: intent.account, externalChargeId: source.providerIntentId },
        ledger: { id: direct.id, amountCents: direct.amountCents, serviceDueCents: direct.serviceCents, yardId: direct.yardId, currency: "BRL" },
        receipts: receipts.map(mapReceipt),
        events: events.map(mapMoneyEvent),
      };
    }
    const ledgers = await tx.impoundPaymentLedger.findMany({
      where: {
        tenant_id: tenantId, intent_id: input.intentId, operation: "charge:" + method,
        provider: input.provider, ...(input.ledgerReference ? { external_reference: input.ledgerReference } : {}),
      },
      take: 2,
      select: {
        id: true, amount_cents: true, service_due_cents: true, yard_id: true, currency: true,
        provider_fee_cents: true, platform_margin_cents: true,
        provider_charge_id: true, external_reference: true,
        parts: { where: { tenant_id: tenantId }, orderBy: { kind: "asc" } },
      },
    });
    const ledger = ledgers.length === 1 ? ledgers[0] : null;
    return {
      intent: mapIntent(row),
      ref: refRow && { provider: refRow.provider, account: mapAccount(refRow), externalChargeId: refRow.external_charge_id },
      ledger: ledger && {
        id: ledger.id, amountCents: ledger.amount_cents, serviceDueCents: ledger.service_due_cents,
        yardId: ledger.yard_id, currency: ledger.currency,
        providerFeeCents: ledger.provider_fee_cents, platformMarginCents: ledger.platform_margin_cents,
        providerChargeId: ledger.provider_charge_id, externalReference: ledger.external_reference,
        parts: ledger.parts.map(part => ({
          kind: part.kind as import("./impound-payment-ledger.service.js").LedgerPart["kind"],
          amountCents: part.amount_cents, recipientRef: part.recipient_ref,
        })),
      },
      receipts: receipts.map(mapReceipt),
      events: events.map(mapMoneyEvent),
    };
  }

  async saveReceipt(receipt: OnlinePaymentReceipt, isNew: boolean): Promise<void> {
    const balances = {
      gross_cents: BigInt(receipt.grossCents), service_cents: BigInt(receipt.paidCents),
      applied_service_cents: BigInt(receipt.appliedCents), held_service_cents: BigInt(receipt.heldCents),
      refunded_service_cents: BigInt(receipt.refundedCents), held_reason: receipt.heldReason ?? null,
      pending_code: receipt.pendingCode,
      refunded_observed_cents: BigInt(receipt.refundedObservedCents ?? 0),
      refunded_cents: BigInt(receipt.refundedGrossCents ?? 0),
      dispute_id: receipt.disputeId ?? null, disputed_at: receipt.disputedAt ?? null,
      dispute_result: receipt.disputeResult ?? null,
    };
    if (isNew) {
      try {
        await this.tx.impoundPaymentReceipt.create({ data: {
          ...balances, id: receipt.id, tenant_id: this.tenantId, intent_id: receipt.intentId,
          provider: receipt.provider, external_charge_id: receipt.chargeId, provider_payment_intent_id: receipt.providerIntentId,
          provider_paid_at: receipt.providerPaidAt, is_duplicate: receipt.isDuplicate,
        } });
      } catch (error) {
        const prismaError = error as { code?: string; meta?: { target?: string | string[] } };
        const target = prismaError?.meta?.target;
        if (prismaError?.code === "P2002" &&
          (target === "impound_payment_receipts_charge_key" ||
            Array.isArray(target) && target.length === 2 && target.includes("provider") && target.includes("external_charge_id"))) {
          throw new OnlineChargeBindingConflict("The provider charge is already linked.");
        }
        throw error;
      }
      return;
    }
    await this.tx.impoundPaymentReceipt.update({
      where: { tenant_id_id: { tenant_id: this.tenantId, id: receipt.id } }, data: balances,
    });
  }

  async recordVehicleMargin(input: Parameters<typeof recordVehicleMarginInTx>[1]): Promise<void> {
    if (input.tenantId !== this.tenantId) throw new Error("Vehicle margin outside settlement unit.");
    await recordVehicleMarginInTx(this.tx, input);
  }

  async recordVehicleReversal(input: Parameters<typeof recordVehicleMarginReversalInTx>[1]): Promise<string> {
    if (input.tenantId !== this.tenantId) throw new Error("Vehicle margin reversal outside settlement unit.");
    return recordVehicleMarginReversalInTx(this.tx, input);
  }

  async readActNumber(receiptId: string): Promise<number> {
    const receipt = await this.tx.impoundPaymentReceipt.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: this.tenantId, id: receiptId } },
      select: { next_act_n: true },
    });
    return receipt.next_act_n;
  }

  async incrementAct(receiptId: string, actNumber: number): Promise<void> {
    const advanced = await this.tx.impoundPaymentReceipt.updateMany({
      where: { tenant_id: this.tenantId, id: receiptId, next_act_n: actNumber },
      data: { next_act_n: { increment: 1 } },
    });
    if (advanced.count !== 1) throw new Error("The online settlement reservation no longer matches the receipt.");
  }

  async saveIntent(intent: ImpoundPaymentIntent, originalProviderId: string): Promise<void> {
    const { tenantId } = this;
    await this.tx.impoundPaymentIntent.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: intent.id } },
      data: {
        status: intent.status, paid_amount: centsToMoney(intent.paidCents), applied_amount: centsToMoney(intent.appliedCents),
        held_amount: centsToMoney(intent.heldCents), refunded_amount: centsToMoney(intent.refundedCents),
        held_reason: intent.heldReason ?? null, external_charge_id: intent.externalChargeId ?? null,
        settled_charge_ids: [...intent.settledChargeIds], settled_at: intent.settledAt ?? null,
        reversed_at: intent.reversedAt ?? null,
        updated_by: intent.updatedBy ?? null, updated_at: intent.updatedAt,
      },
    });
    await this.tx.impoundPaymentRef.updateMany({
      where: { tenant_id: tenantId, intent_id: intent.id, OR: [{ external_charge_id: null }, { external_charge_id: "" }] },
      data: { external_charge_id: originalProviderId },
    });
  }

  async appendTrail(trail: OnlinePaymentTrail): Promise<void> {
    await this.tx.auditLog.create({ data: {
      tenant_id: this.tenantId, actor_user_id: trail.actorUserId ?? null,
      action: trail.action, entity: "impound_payment_intent", entity_id: trail.intentId,
      metadata: { appliedCents: trail.appliedCents, heldCents: trail.heldCents, reason: trail.reason ?? null, origin: trail.portalConfirmation ? "owner_portal" : "online", ...trail.confirmation, ...trail.portalConfirmation },
    } });
  }
}

function mapReceipt(row: Prisma.ImpoundPaymentReceiptGetPayload<Record<never, never>>): OnlinePaymentReceipt {
  return {
    id: row.id, intentId: row.intent_id, provider: row.provider, chargeId: row.external_charge_id,
    providerIntentId: row.provider_payment_intent_id, providerPaidAt: row.provider_paid_at,
    paidCents: Number(row.service_cents), grossCents: Number(row.gross_cents),
    appliedCents: Number(row.applied_service_cents), heldCents: Number(row.held_service_cents),
    refundedCents: Number(row.refunded_service_cents), heldReason: (row.held_reason ?? undefined) as HeldReason | undefined,
    isDuplicate: row.is_duplicate, pendingCode: row.pending_code, nextActNumber: row.next_act_n,
    originAccountId: row.origin_account_id,
    refundedObservedCents: Number(row.refunded_observed_cents), refundedGrossCents: Number(row.refunded_cents),
    ...(row.dispute_id && row.disputed_at ? { disputeId: row.dispute_id, disputedAt: row.disputed_at } : {}),
    ...(row.dispute_result ? { disputeResult: row.dispute_result as "won" | "lost" } : {}),
    providerAdjustmentPending: row.refunded_observed_cents > row.refunded_cents || !!row.dispute_id && !row.dispute_result,
  };
}
