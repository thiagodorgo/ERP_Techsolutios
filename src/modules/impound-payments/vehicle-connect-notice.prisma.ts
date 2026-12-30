import type { Prisma, PrismaClient } from "@prisma/client";

import { applyOnlinePayment } from "./impound-payment.online-apply.js";
import { findConfirmedVehicleDirectAttempt } from "./vehicle-direct-charge.prisma.js";
import { mapIntent } from "./impound-payment-prisma.repository.js";
import type { SettlementUnitRunner } from "../charging/charge.types.js";
import { withTenantRls } from "../../database/rls.js";
import type { VehicleConnectEnvironment } from "./vehicle-connect.service.js";
import type { VehicleDirectAttempt } from "./vehicle-direct-charge.service.js";
import {
  reconcileVehicleApplicationFee,
  matchesVehicleFeeIdentity,
  hasAvailableVehicleFeeBalance,
  type ProviderApplicationFee,
  type PendingVehicleNotice,
  type NoticeScope,
  type VehicleConnectInbox,
  type VehicleNoticeReprocessor,
  type VehicleNoticeRecovery,
  type VerifiedNotice,
} from "./vehicle-connect-notice.service.js";

async function insertNotice(tx: Prisma.TransactionClient, notice: VerifiedNotice) {
  await tx.$executeRaw`
    INSERT INTO vehicle_connect_notice_inbox (tenant_id, environment, account_id, event_id, object_id, event_kind, destination)
    VALUES (${notice.scope.tenantId}::uuid, ${notice.environment}, ${notice.accountId}, ${notice.id},
      ${notice.objectId}, ${notice.kind}, ${notice.destination})
    ON CONFLICT (tenant_id, environment, account_id, event_id) DO NOTHING
  `;
}

type EnumerateAuthorizedTenants = (environment: VehicleConnectEnvironment) => Promise<readonly string[]>;

export function createVehicleConnectInbox(db: PrismaClient, enumerateAuthorizedTenants: EnumerateAuthorizedTenants): VehicleConnectInbox {
  return {
    async resolveHistoricalScope(input) {
      const ids = await enumerateAuthorizedTenants(input.environment);
      for (const tenantId of new Set(ids)) {
        const [account] = await withTenantRls(db, tenantId, (tx) => tx.$queryRaw<{ account_id: string }[]>`
          SELECT account_id FROM vehicle_connect_accounts
          WHERE tenant_id = ${tenantId}::uuid AND environment = ${input.environment} AND account_id = ${input.accountId}
        `);
        if (account) return { ...input, tenantId };
      }
      return null;
    },

    async accept(notice) {
      await withTenantRls(db, notice.scope.tenantId, async (tx) => {
        await insertNotice(tx, notice);
      });
    },
  };
}

// Entrada: consulta autenticada de taxa e saldo já feita no provedor da conta
// histórica. O chamador fornece o saldo líquido da mesma unidade financeira.
export async function recordVehicleMarginFeeEvidence(
  tx: Prisma.TransactionClient,
  payment: {
    attempt: VehicleDirectAttempt;
    chargeId: string;
    netMarginCents: number;
    fee: ProviderApplicationFee | null;
    observedAt: Date;
  },
) {
  const { attempt, chargeId, netMarginCents, fee } = payment;
  const status = reconcileVehicleApplicationFee(attempt, chargeId, netMarginCents, fee);
  if (!fee || !matchesVehicleFeeIdentity(attempt, chargeId, fee)) return status;
  const [prior] = await tx.$queryRaw<{ feeId: string; chargeId: string }[]>`
    SELECT provider_fee_id AS "feeId", provider_charge_id AS "chargeId" FROM vehicle_margin_fee_evidence
    WHERE tenant_id = ${attempt.tenantId}::uuid AND attempt_id = ${attempt.id}::uuid
    ORDER BY observed_at LIMIT 1
  `;
  if (prior && (prior.feeId !== fee.feeId || prior.chargeId !== chargeId)) return { state: "review", receivedCents: 0 } as const;
  const balanceTransactionId = fee.balanceTransactionId ?? "";
  const available = hasAvailableVehicleFeeBalance(fee);
  await tx.$executeRaw`
    INSERT INTO vehicle_margin_fee_evidence (tenant_id, attempt_id, provider_charge_id, provider_fee_id,
      balance_transaction_id, observed_cents, refunded_cents, available, observed_at)
    VALUES (${attempt.tenantId}::uuid, ${attempt.id}::uuid, ${chargeId}, ${fee.feeId},
      ${balanceTransactionId}, ${fee.amountCents}::bigint, ${fee.refundedCents}::bigint, ${available}, ${payment.observedAt})
    ON CONFLICT (tenant_id, attempt_id, provider_fee_id, refunded_cents, available, balance_transaction_id) DO NOTHING
  `;
  return status;
}

export function createVehicleNoticeReprocessor(
  db: PrismaClient, runner: Pick<SettlementUnitRunner, "run">, now: () => Date = () => new Date(),
): VehicleNoticeReprocessor & { listPending(scope: NoticeScope, after: PendingVehicleNotice | null): Promise<PendingVehicleNotice[]> } {
  return {
    listPending: (scope, after) => withTenantRls(db, scope.tenantId, tx => tx.$queryRaw<PendingVehicleNotice[]>`
      SELECT event_id AS id, received_at AS "receivedAt"
      FROM vehicle_connect_notice_inbox
      WHERE tenant_id = ${scope.tenantId}::uuid AND environment = ${scope.environment} AND account_id = ${scope.accountId}
        AND state = 'pending'
        AND (${after?.receivedAt ?? null}::timestamptz IS NULL OR (received_at, event_id) >
          (${after?.receivedAt ?? null}::timestamptz, ${after?.id ?? null}::text))
      ORDER BY received_at, event_id LIMIT 100
    `),
    find: (scope, eventId) => withTenantRls(db, scope.tenantId, async tx => {
      const [notice] = await tx.$queryRaw<{
        id: string; objectId: string; kind: string; destination: "connected" | "platform";
      }[]>`
        SELECT event_id AS id, object_id AS "objectId", event_kind AS kind, destination
        FROM vehicle_connect_notice_inbox
        WHERE tenant_id = ${scope.tenantId}::uuid AND environment = ${scope.environment} AND account_id = ${scope.accountId}
          AND event_id = ${eventId} AND state <> 'processed'
      `;
      return notice ? { ...notice, scope, environment: scope.environment, accountId: scope.accountId } : null;
    }),
    finish: (scope, eventId, outcome) => withTenantRls(db, scope.tenantId, async tx => {
      await tx.$executeRaw`
        UPDATE vehicle_connect_notice_inbox SET state = ${outcome}
        WHERE tenant_id = ${scope.tenantId}::uuid AND environment = ${scope.environment} AND account_id = ${scope.accountId}
          AND event_id = ${eventId} AND state <> 'processed'
      `;
    }),
    findAttempt: (scope, attemptId) => withTenantRls(db, scope.tenantId, tx => findConfirmedVehicleDirectAttempt(tx, scope, attemptId)),
    async apply(attempt, charge, adjustment) {
      const row = await withTenantRls(db, attempt.tenantId, tx => tx.impoundPaymentIntent.findFirst({
        where: { tenant_id: attempt.tenantId, id: attempt.intentId },
      }));
      if (!row) return "review";
      const method = attempt.method === "credit" || attempt.method === "debit" ? attempt.method + "_card" : attempt.method;
      if (adjustment && (adjustment.facts.tenantId !== attempt.tenantId || adjustment.facts.intentId !== attempt.intentId ||
          adjustment.facts.provider !== "stripe" || adjustment.facts.stripeCharge?.chargeId !== charge.chargeId ||
          adjustment.facts.stripeCharge.intentId !== charge.intentId)) return "review";
      const result = await applyOnlinePayment(runner, {
        tenantId: attempt.tenantId, intentId: attempt.intentId, reference: "patio:" + attempt.intentId,
        method, account: mapIntent(row).account, provider: "stripe", providerIntentId: charge.intentId,
        chargeId: charge.chargeId, grossCents: charge.amountCents, registeredAt: now(),
        directAttempt: { id: attempt.id, environment: attempt.environment, accountId: attempt.accountId },
        ...(adjustment ? { adjustment: adjustment.facts, vehicleReversals: adjustment.margin } : {}),
        captures: [{ providerFactKey: "charge:" + charge.chargeId, grossCents: charge.amountCents, occurredAt: charge.paidAt }],
      });
      if (result.outcome === "pending_reconciliation") return "pending";
      return result.outcome === "applied" ? "applied" : "review";
    },
    reconcile: (attempt, charge, fee) => withTenantRls<"pending" | "processed" | "review">(db, attempt.tenantId, async tx => {
      const [receipt] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM impound_payment_receipts
        WHERE tenant_id = ${attempt.tenantId}::uuid AND intent_id = ${attempt.intentId}::uuid
          AND external_charge_id = ${charge.chargeId} AND provider = 'stripe'
        FOR UPDATE
      `;
      if (!receipt) return "pending";
      const [totals] = await tx.$queryRaw<{ cents: bigint }[]>`
        SELECT COALESCE(sum(margin_cents), 0)::bigint AS cents
        FROM vehicle_margin_ledger_entries
        WHERE tenant_id = ${attempt.tenantId}::uuid AND canonical_payment_ref = ${"vehicle-receipt:" + receipt.id}
      `;
      const [dispute] = await tx.$queryRaw<{ awaiting: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM vehicle_margin_return_requests q
          WHERE q.tenant_id = ${attempt.tenantId}::uuid AND q.receipt_id = ${receipt.id}::uuid
            AND q.dispatch_state = 'awaiting_evidence'
        ) OR EXISTS (
          SELECT 1 FROM vehicle_margin_dispute_events held
          JOIN vehicle_margin_ledger_entries origin
            ON origin.tenant_id = held.tenant_id AND origin.id = held.origin_entry_id
          WHERE held.tenant_id = ${attempt.tenantId}::uuid AND origin.payment_receipt_id = ${receipt.id}::uuid
            AND held.phase = 'loss_pending'
            AND NOT EXISTS (
              SELECT 1 FROM vehicle_margin_dispute_events terminal
              WHERE terminal.tenant_id = held.tenant_id AND terminal.origin_entry_id = held.origin_entry_id
                AND terminal.provider_dispute_id = held.provider_dispute_id AND terminal.phase IN ('won', 'lost')
            )
        ) AS awaiting
      `;
      if (!fee) {
        const [known] = await tx.$queryRaw<{ net: bigint }[]>`
          SELECT observed_cents - refunded_cents AS net FROM vehicle_margin_fee_evidence
          WHERE tenant_id = ${attempt.tenantId}::uuid AND attempt_id = ${attempt.id}::uuid
            AND provider_charge_id = ${charge.chargeId} AND observed_cents = ${attempt.marginCents}::bigint AND available
          ORDER BY refunded_cents DESC, observed_at DESC LIMIT 1
        `;
        return !dispute?.awaiting && known?.net === totals!.cents ? "processed" : "pending";
      }
      const status = await recordVehicleMarginFeeEvidence(tx, {
        attempt, chargeId: charge.chargeId, netMarginCents: Number(totals!.cents), fee, observedAt: now(),
      });
      if (dispute?.awaiting && fee.amountCents === attempt.marginCents &&
          matchesVehicleFeeIdentity(attempt, charge.chargeId, fee)) return "pending";
      return status.state === "received" ? "processed" : status.state;
    }),
  };
}

export function createVehicleNoticeRecovery(db: PrismaClient): VehicleNoticeRecovery {
  return {
    readCursor: (scope) => withTenantRls(db, scope.tenantId, async tx => {
      const [row] = await tx.$queryRaw<{ cursor_ref: string }[]>`
        SELECT cursor_ref FROM vehicle_connect_notice_cursors
        WHERE tenant_id = ${scope.tenantId}::uuid AND environment = ${scope.environment} AND account_id = ${scope.accountId}
      `;
      return row?.cursor_ref ?? null;
    }),
    savePage: (scope, previous, next, notices) => withTenantRls(db, scope.tenantId, async tx => {
      const count = previous === null ? await tx.$executeRaw`
        INSERT INTO vehicle_connect_notice_cursors (tenant_id, environment, account_id, cursor_ref)
        VALUES (${scope.tenantId}::uuid, ${scope.environment}, ${scope.accountId}, ${next})
        ON CONFLICT DO NOTHING
      ` : await tx.$executeRaw`
        UPDATE vehicle_connect_notice_cursors SET cursor_ref = ${next}
        WHERE tenant_id = ${scope.tenantId}::uuid AND environment = ${scope.environment} AND account_id = ${scope.accountId}
          AND cursor_ref = ${previous}
      `;
      if (!count) return false;
      for (const notice of notices) await insertNotice(tx, notice);
      return true;
    }),
  };
}
