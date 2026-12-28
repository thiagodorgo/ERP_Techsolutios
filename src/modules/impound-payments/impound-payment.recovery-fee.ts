import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { SettlementUnitContext, SettlementUnitRunner } from "../charging/charge.types.js";
import { ProviderRateLimitedError, ProviderValidationError } from "../subscription-billing/providers/http/billing-errors.js";
import type { PaymentProviderPort, PatioEventTarget } from "../subscription-billing/providers/payment/payment-provider.port.js";
import { projectConfirmedStripe05bFee } from "../subscription-billing/providers/provider-reconciliation.service.js";
import { readStripe05bObligation } from "./impound-payment-payout-basis.js";
import {
  RECOVERY_FINAL_RETRIES, RECOVERY_PAGES_PER_CLAIM, RECOVERY_SCAN_COMPLETE, RECOVERY_SCAN_READ,
  RECOVERY_SCAN_START, RECOVERY_WINDOW_MS, type RecoveryClaim, type RecoveryRepository, type RecoveryScan,
} from "./impound-payment.recovery.js";
import type { TrustedImpoundPayment } from "./impound-payment.types.js";

export type PatioFeeClaim = Extract<RecoveryClaim, { kind: "B" }>;
type FeePort = Required<Pick<PaymentProviderPort, "getCharge" | "listPatioEvents" | "readPatioEvent">>;
const CAPTURE_EVENTS = new Set(["payment_intent.succeeded", "charge.succeeded", "charge.captured", "charge.updated"]);

function scopeFor(claim: PatioFeeClaim, unit: SettlementUnitContext) {
  return { tenantId: claim.tenantId, unit, yardIds: [claim.yardId] };
}

async function readObligation(claim: PatioFeeClaim, unit: SettlementUnitContext) {
  const obligation = await readStripe05bObligation(scopeFor(claim, unit), claim.settlementId);
  if (obligation?.intentId === claim.intentId && obligation.providerIntentId === claim.providerIntentId &&
      obligation.providerChargeId === claim.providerChargeId) return obligation;
}

export function readPatioRecoveryFee(db: PrismaClient, claim: PatioFeeClaim, ledgerId: string) {
  return withTenantRls(db, claim.tenantId, async tx => {
    const projection = await tx.billingProviderReconciliation.findFirst({
      where: {
        tenant_id: claim.tenantId, yard_id: claim.yardId, intent_id: claim.intentId, ledger_id: ledgerId, provider: "stripe",
        AND: [
          { fee_basis: { path: ["settlementId"], equals: claim.settlementId } },
          { fee_basis: { path: ["providerIntentId"], equals: claim.providerIntentId } },
          { fee_basis: { path: ["providerChargeId"], equals: claim.providerChargeId } },
        ],
      },
      select: { actual_provider_fee_cents: true },
    });
    return projection?.actual_provider_fee_cents ?? undefined;
  });
}

async function readCapture(port: FeePort, target: PatioEventTarget, claim: PatioFeeClaim, eventId: string, now: () => Date) {
  const event = await port.readPatioEvent(target, eventId);
  if (!event || event.eventId !== eventId || !CAPTURE_EVENTS.has(event.kind) ||
      event.chargeId !== claim.resourceId || event.externalReference !== claim.externalReference ||
      event.providerIntentId !== claim.providerIntentId || event.providerChargeId !== claim.providerChargeId) return;

  // O evt_ identifica a captura e o movimento, inclusive os de uma cobrança anterior ao latest_charge.
  const lookup = await port.getCharge(claim.resourceId, { externalReference: claim.externalReference, externalEventId: eventId });
  const { raw } = lookup;
  if (raw.id !== claim.resourceId || raw.externalReference !== claim.externalReference ||
      raw.providerIntentId !== claim.providerIntentId || raw.providerChargeId !== claim.providerChargeId ||
      !lookup.paidAt || !Number.isFinite(Date.parse(lookup.paidAt)) || !Number.isSafeInteger(lookup.paidCents)) return;
  const fee = lookup.providerFeeCents;
  return {
    tenantId: claim.tenantId, intentId: claim.intentId, provider: "stripe", externalEventId: eventId,
    externalResourceId: claim.resourceId, receivedAt: now(), providerPaidAt: new Date(lookup.paidAt),
    paidCents: lookup.paidCents,
    providerFeeCents: fee !== undefined && Number.isSafeInteger(fee) && fee >= 0 ? fee : undefined,
    stripeCharge: {
      intentId: claim.providerIntentId, chargeId: claim.providerChargeId,
      ledgerReference: typeof raw.ledgerReference === "string" ? raw.ledgerReference : undefined,
      feeMovementId: typeof raw.feeMovementId === "string" ? raw.feeMovementId : undefined,
      previousCapturedCents: typeof raw.previousCapturedCents === "number" ? raw.previousCapturedCents : undefined,
      capturedOnEventCents: typeof raw.capturedOnEventCents === "number" ? raw.capturedOnEventCents : undefined,
      adjustmentPending: raw.adjustmentPending !== false,
    },
  } satisfies TrustedImpoundPayment;
}

export function createPatioFeeRecovery(deps: {
  repo: RecoveryRepository;
  runner: Pick<SettlementUnitRunner, "run">;
  port: FeePort;
  now: () => Date;
  readFee(claim: PatioFeeClaim, ledgerId: string): Promise<number | undefined>;
  project?: Parameters<typeof projectConfirmedStripe05bFee>[0]["project"];
}) {
  const { repo, runner, port, now, readFee } = deps;
  return async (claim: PatioFeeClaim, deadline: number) => {
    const finish = (outcome: Parameters<RecoveryRepository["finish"]>[1]) => repo.finish(claim, outcome);
    const outOfTime = () => +now() >= Math.min(deadline, +claim.leaseUntil);
    const retry = (retryAfterMs?: number) => finish({
      kind: "retry", scanPhase: now() >= claim.watchUntil ? "final" : "watch", retryAfterMs,
    });
    const review = () => finish({ kind: "review", reason: "fee_incomplete" });
    let scan = claim.scan;
    const save = async (next: RecoveryScan) => {
      if (!await repo.checkpointPage(claim, next, scan?.cursor ?? RECOVERY_SCAN_COMPLETE)) return false;
      scan = next;
      return true;
    };

    try {
      const obligation = await runner.run(claim.tenantId, unit => readObligation(claim, unit));
      if (!obligation) return await review();
      if (await readFee(claim, obligation.ledgerId) !== undefined) return await finish({ kind: "close" });
      if (outOfTime()) return await finish({ kind: "release" });

      const target = {
        resourceId: claim.resourceId, externalReference: claim.externalReference,
        providerIntentId: claim.providerIntentId, providerChargeId: claim.providerChargeId,
      };
      if (!scan || scan.cursor === RECOVERY_SCAN_COMPLETE) {
        const through = now();
        const from = new Date(Math.max(Math.min(+claim.createdAt, +claim.provedAt), +through - RECOVERY_WINDOW_MS));
        if (!await save({ cursor: RECOVERY_SCAN_START, from, through })) return false;
      }

      for (let pages = 0; scan;) {
        if (outOfTime()) return await finish({ kind: "release" });
        const [event, ...remaining] = scan.events ?? [];
        if (event) {
          let notice: TrustedImpoundPayment | undefined;
          try {
            notice = await readCapture(port, target, claim, event.eventId, now);
          } catch (error) {
            if (!(error instanceof ProviderValidationError)) throw error;
          }
          if (+now() >= +claim.leaseUntil) return false;
          if (notice) {
            await runner.run(claim.tenantId, async unit => {
              const current = await readObligation(claim, unit);
              if (current?.ledgerId !== obligation.ledgerId) return;
              await projectConfirmedStripe05bFee({
                ...scopeFor(claim, unit), notice, ledgerId: current.ledgerId, now: now(), project: deps.project,
              }, claim.settlementId);
            });
            if (await readFee(claim, obligation.ledgerId) !== undefined) return await finish({ kind: "close" });
          }
          if (!await save({ ...scan, events: remaining })) return false;
          continue;
        }

        if (scan.cursor === RECOVERY_SCAN_READ) {
          if (now() >= claim.watchUntil && claim.attempts >= RECOVERY_FINAL_RETRIES) return await review();
          return await finish({
            kind: "retry", scanPhase: now() >= claim.watchUntil ? "final" : "watch",
            scan: { from: scan.from, through: scan.through, cursor: RECOVERY_SCAN_COMPLETE }, after: scan.cursor,
          });
        }
        if (pages >= RECOVERY_PAGES_PER_CLAIM) return await retry();
        const cursor = scan.cursor === RECOVERY_SCAN_START ? undefined : scan.cursor;
        const page = await port.listPatioEvents({ ...target, from: scan.from, through: scan.through, cursor });
        if (page.nextCursor && page.nextCursor === cursor) throw new Error("Stripe repeated the patio fee recovery cursor.");
        pages++;
        const events = page.events.filter(event => CAPTURE_EVENTS.has(event.kind) &&
          event.providerIntentId === claim.providerIntentId && event.providerChargeId === claim.providerChargeId)
          .map(({ eventId, occurredAt }) => ({ eventId, occurredAt }));
        if (!await save({ ...scan, cursor: page.nextCursor ?? RECOVERY_SCAN_READ, events })) return false;
      }
      return false;
    } catch (error) {
      if (now() >= claim.watchUntil && claim.attempts >= RECOVERY_FINAL_RETRIES) await review();
      else await retry(error instanceof ProviderRateLimitedError ? error.retryAfterMs : undefined);
      if (error instanceof ProviderRateLimitedError) return false;
      throw error;
    }
  };
}
