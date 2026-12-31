import { createHash, randomUUID } from "node:crypto";

import { deriveBusinessDate } from "../../config/business-time.js";
import { ChargeError, ManualSettlementDuplicateActionError, type ManualSettlementReceiptV2, type SettlementUnitContext, type SettlementUnitRunner } from "../charging/charge.types.js";
import { computeSettleable, prepareSettlementInUnit, settlementStateAsOf } from "../charging/charge.service.js";
import { computeReleaseChargeState, postSettlementMoneyInUnit } from "../charging/charge.settlement-core.js";
import { unlinkOnlineSettlementInUnit } from "../charging/charge.settlement-reversal.js";
import { parseBusinessDate } from "../../config/business-time.js";
import { toMoneyString } from "../charging/charge.validators.js";
import { FinancialEntryError } from "../financial-entries/financial-entry.types.js";
import { FiscalDocumentError } from "../fiscal/fiscal-document.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import {
  allocateOnlineIngress, registerOnlineIngressInUnit, resolveOnlinePostingDate, type ObservedOnlineIngress,
} from "./impound-payment.online-money.js";
import { decideOnlineReversal, planOnlineReversal, decideOnlineSettlement, toServiceCents, type OnlinePostingResolution } from "./impound-payment.online-settlement.js";
import { INTENT_TRANSITIONS } from "./impound-payment.state-machine.js";
import { isCanonicalObligationKey } from "../payouts/payout-obligation-lock.js";
import type { ImpoundPayoutConfirmation, RecordImpoundPayoutCredits } from "./impound-payment.provider-event.js";
import type { TrustedImpoundPayment } from "./impound-payment.types.js";
import { ImpoundPaymentError } from "./impound-payment.types.js";
import type {
  ImpoundPaymentActorContext, HeldReason, ImpoundPaymentIntent, IntentAccount, OnlinePaymentMoneyEvent, OnlinePaymentReceiptContribution,
  OnlineServiceBalances,
} from "./impound-payment.types.js";

class BlockedOnlinePeriod extends Error {}

// Resolve civil floors in chronological order so skipped months are locked once,
// before the process lock. Keep results aligned with the caller's money events.
export async function resolveLockedOnlinePostingDates(
  unit: Pick<FinancialUowContext, "assertPeriodOpenShared">,
  floors: readonly string[],
) {
  const { dates } = await calendar(floors, month => lockPeriodState(unit, month));
  return floors.map(floor => dates.get(floor)!);
}

async function lockPeriodState(unit: Pick<FinancialUowContext, "assertPeriodOpenShared">, month: string): Promise<boolean> {
  try {
    await unit.assertPeriodOpenShared(month, blocked => new BlockedOnlinePeriod(blocked));
    return true;
  } catch (error) {
    if (!(error instanceof BlockedOnlinePeriod)) throw error;
    return false;
  }
}

export type OnlinePaymentIdentity = Readonly<{
  intentId: string;
  provider: "stripe";
  chargeId: string;
  providerIntentId: string;
  providerSessionId?: string;
  reference: string;
  ledgerReference?: string;
  directAttempt?: { id: string; environment: "test" | "live"; accountId: string };
  account: IntentAccount;
  method: string;
}>;

type Capture = Pick<ObservedOnlineIngress, "providerFactKey" | "providerMovementId" | "grossCents" | "occurredAt">;

export type OnlinePaymentInput = OnlinePaymentIdentity & Readonly<{
  tenantId: string;
  grossCents: number;
  captures: readonly Capture[];
  vehicleReversals?: readonly import("./vehicle-margin-adjustment.service.js").VehicleMarginReversal[];
  providerAdjustmentPending?: boolean;
  adjustment?: import("./impound-payment.types.js").TrustedImpoundPayment;
  registeredAt?: Date;
  retainOnIngressRetry?: boolean;
  stripeCumulativeCapture?: Readonly<{ previousCents?: number }>;
}>;

export type OnlinePaymentReceipt = OnlinePaymentReceiptContribution & Readonly<{
  id: string;
  intentId: string;
  provider: string;
  chargeId: string;
  providerIntentId: string;
  providerPaidAt: Date;
  originAccountId: string | null;
  pendingCode: string | null;
  nextActNumber: number;
  refundedObservedCents?: number;
  refundedGrossCents?: number;
  disputeId?: string;
  disputedAt?: Date;
  disputeResult?: "won" | "lost";
  providerAdjustmentPending?: boolean;
}>;

export type StripeActLookup = {
  intentId: string;
  receiptId: string;
  provider: "stripe";
  method: string;
  ledgerReference?: string;
};

type Ledger = Readonly<{
  id: string;
  yardId: string;
  currency: string;
  amountCents: number;
  serviceDueCents: number;
  providerChargeId?: string | null;
  externalReference?: string;
  providerFeeCents?: number;
  platformMarginCents?: number;
  parts?: readonly import("./impound-payment-ledger.service.js").LedgerPart[];
}>;

export type OnlinePaymentReading = Readonly<{
  intent: ImpoundPaymentIntent;
  ref: { provider: string; account: IntentAccount; externalChargeId?: string | null } | null;
  ledger: Ledger | null;
  receipts: readonly OnlinePaymentReceipt[];
  events: readonly OnlinePaymentMoneyEvent[];
}>;

export type OnlinePaymentTrail = Readonly<{
  action: "impound_payment.applied" | "impound_payment.held";
  intentId: string;
  actorUserId?: string | undefined;
  portalConfirmation?: { publicPrincipalId: string; providerChargeId: string; providerPaidAt: string };
  appliedCents: number;
  heldCents: number;
  reason?: HeldReason | undefined;
  confirmation?: { occurredAt: string; confirmedAt: string; postingDate: string; settlementId: string } | undefined;
}>;

export interface OnlinePaymentUnitStore {
  lockPayoutObligation?(obligationKey: string): Promise<void>;
  recordPayoutCredits?: RecordImpoundPayoutCredits;
  projectStripeFee?(input: import("../subscription-billing/providers/provider-reconciliation.repository.js").FeeProjection, now: Date): Promise<void>;
  isPeriodOpen(month: string): Promise<boolean>;
  read(input: OnlinePaymentIdentity | StripeActLookup, lock: boolean): Promise<OnlinePaymentReading | undefined>;
  saveReceipt(receipt: OnlinePaymentReceipt, isNew: boolean): Promise<void>;
  readActNumber(receiptId: string): Promise<number>;
  incrementAct(receiptId: string, actNumber: number): Promise<void>;
  recordVehicleReversal?(input: { tenantId: string; receiptId: string; request: import("./vehicle-margin-adjustment.service.js").VehicleMarginReversal; occurredAt: Date; postingMonth: string }): Promise<string>;
  recordVehicleMargin?(input: { tenantId: string; intentId: string; receiptId: string; installment: number; appliedCents: number; postingMonth: string }): Promise<void>;
  saveIntent(intent: ImpoundPaymentIntent, originalProviderId: string): Promise<void>;
  appendTrail(trail: OnlinePaymentTrail): Promise<void>;
}

type OnlinePaymentResult =
  | { outcome: "rejected" }
  | { outcome: "pending_reconciliation"; receiptId?: string }
  | { outcome: "applied"; kind: "replay" | "held"; receiptId: string }
  | { outcome: "applied"; kind: "settled"; receiptId: string; ledgerId: string; receipt: ManualSettlementReceiptV2; actNumber: number; integral: boolean };

class OnlineSourcesChanged extends Error {}
class OnlinePayoutEvidenceRejected extends Error {}
class OnlineActRefused extends Error {}
export class OnlineChargeBindingConflict extends Error {}

const unavailableDate: OnlinePostingResolution = { kind: "no_open_day" };
const zeroBalances: OnlineServiceBalances = { paidCents: 0, appliedCents: 0, heldCents: 0, refundedCents: 0 };

export function sameAccount(left: IntentAccount, right: IntentAccount): boolean {
  return left.scope === "organization"
    ? right.scope === "organization" && left.connectionId === right.connectionId
    : right.scope === "group" && left.groupId === right.groupId && left.groupConnectionId === right.groupConnectionId;
}

export function bindingMatches(
  read: {
    readonly intent: Pick<ImpoundPaymentIntent, "id" | "externalChargeId" | "provider" | "account">;
    readonly ref: OnlinePaymentReading["ref"];
    readonly receipts: OnlinePaymentReading["receipts"];
  },
  input: Omit<OnlinePaymentIdentity, "method">,
): boolean {
  const { intent, ref } = read;
  const original = intent.externalChargeId || ref?.externalChargeId;
  return !!ref && input.reference === "patio:" + intent.id &&
    input.provider === intent.provider && input.provider === ref.provider && /^ch_\S+$/.test(input.chargeId) &&
    /^pi_\S+$/.test(input.providerIntentId) && sameAccount(input.account, intent.account) && sameAccount(input.account, ref.account) &&
    (!intent.externalChargeId || !ref.externalChargeId || intent.externalChargeId === ref.externalChargeId) &&
    (!original ||
      (original.startsWith("cs_") && !!input.providerSessionId &&
        (original === input.providerSessionId || !!input.ledgerReference && read.receipts.length > 0)) ||
      (original.startsWith("pi_") && (original === input.providerIntentId || read.receipts.length > 0)));
}

function methodForOnline(method: string) {
  if (method === "pix" || method === "boleto") return method;
  if (method === "credit_card" || method === "debit_card") return "card";
  return undefined;
}

function captureFacts(read: OnlinePaymentReading, input: OnlinePaymentInput) {
  type Fact = Capture & { stored?: OnlinePaymentMoneyEvent };
  const facts = new Map<string, Fact>();
  for (const event of read.events) {
    if (event.kind === "capture") facts.set(event.providerFactKey, { ...event, stored: event });
  }
  let incomingCaptures = input.captures;
  if (input.adjustment && !input.adjustment.providerPaidAt) {
    // Uma reconsulta sem nova prova de captura só pode usar ingressos já conhecidos.
    if ([...facts.values()].reduce((sum, fact) => sum + fact.grossCents, 0) !== input.grossCents) return;
    incomingCaptures = [];
  } else if (input.stripeCumulativeCapture) {
    const known = [...facts.values()];
    const knownCents = known.reduce((sum, fact) => sum + fact.grossCents, 0);
    const { previousCents } = input.stripeCumulativeCapture;
    const snapshot = input.captures[0];
    if (input.captures.length !== 1 || snapshot.grossCents !== input.grossCents) return;
    // A cumulative snapshot can confirm stored facts. Only a proven increment creates another fact.
    if (input.grossCents <= knownCents) incomingCaptures = [];
    else if (knownCents > 0 || previousCents !== undefined) {
      if (previousCents !== knownCents ||
          known.some(fact => fact.occurredAt > snapshot.occurredAt)) return;
      incomingCaptures = [{
        ...snapshot, providerFactKey: `${input.chargeId}:captured:${input.grossCents}`,
        grossCents: input.grossCents - knownCents,
      }];
    }
  }
  for (const incoming of incomingCaptures) {
    const byKey = facts.get(incoming.providerFactKey);
    const byMovement = incoming.providerMovementId && [...facts.values()].find(fact => fact.providerMovementId === incoming.providerMovementId);
    if (byKey && byMovement && byKey !== byMovement) throw new Error("Conflicting provider capture identities.");
    const fact = byKey || byMovement;
    if (fact && (fact.grossCents !== incoming.grossCents ||
      (fact.providerMovementId && incoming.providerMovementId && fact.providerMovementId !== incoming.providerMovementId))) {
      throw new Error("Conflicting provider capture facts.");
    }
    if (fact) {
      if (!fact.providerMovementId && incoming.providerMovementId) {
        facts.set(fact.providerFactKey, { ...fact, providerMovementId: incoming.providerMovementId });
      }
    } else {
      facts.set(incoming.providerFactKey, incoming);
    }
  }
  return [...facts.values()].sort((left, right) =>
    left.occurredAt.getTime() - right.occurredAt.getTime() || left.providerFactKey.localeCompare(right.providerFactKey));
}

function currentReceipt(read: OnlinePaymentReading, input: OnlinePaymentIdentity) {
  return read.receipts.find(row => row.provider === input.provider && row.chargeId === input.chargeId);
}

async function planIngress(unit: SettlementUnitContext, read: OnlinePaymentReading, input: OnlinePaymentInput) {
  const previous = currentReceipt(read, input);
  const grossCents = Math.max(input.grossCents, previous?.grossCents ?? 0);
  const facts = captureFacts(read, input);
  if (!facts) return;
  const original = read.intent.externalChargeId || read.ref?.externalChargeId;
  const reversal = input.adjustment && planOnlineReversal(input.adjustment, previous, read.events);
  if (input.adjustment && !reversal) return;
  const replay = (!reversal || reversal.replay) && !!previous && !previous.pendingCode &&
    (input.grossCents < previous.grossCents || input.grossCents === previous.grossCents &&
      facts.every(fact => fact.stored && fact.stored.providerMovementId === fact.providerMovementId));
  const ledger = read.ledger;
  const composed = !!ledger && ledger.serviceDueCents > 0 && ledger.amountCents >= ledger.serviceDueCents &&
    ledger.currency === read.intent.currency &&
    facts.reduce((sum, fact) => sum + fact.grossCents, 0) === grossCents && grossCents >= ledger.amountCents;
  let precedingGross = 0;
  let completedAt: Date | undefined;
  const captures = facts.map(fact => {
    const nextGross = precedingGross + fact.grossCents;
    if (ledger && precedingGross < ledger.amountCents && nextGross >= ledger.amountCents) {
      completedAt = fact.occurredAt;
    }
    const floor = deriveBusinessDate(fact.occurredAt);
    // The agreed service comes first, the split's remaining shares second, then any excess.
    const serviceCents = composed
      ? Math.min(nextGross, ledger.serviceDueCents) - Math.min(precedingGross, ledger.serviceDueCents) +
        Math.max(0, nextGross - ledger.amountCents) - Math.max(0, precedingGross - ledger.amountCents)
      : null;
    precedingGross = nextGross;
    return { fact, floor, serviceCents };
  });
  const floors = replay || !composed || !methodForOnline(input.method) ? [] :
    captures.flatMap(({ fact, floor }) => fact.stored?.state === "posted" ? [fact.stored.postingDate, floor] : [floor]);
  let act;
  if (reversal && !replay) {
    for (const fact of reversal.pending) floors.push(deriveBusinessDate(fact.occurredAt));
    if (reversal.disputedAt) floors.push(deriveBusinessDate(reversal.disputedAt));
    if (reversal.reapply) {
      for (const source of read.events) {
        if (source.state === "posted" && (source.kind === "capture" || source.kind === "dispute_credit")) floors.push(source.postingDate);
      }
    }
    if (previous?.appliedCents) {
      act = await findOnlineAct(unit, read.intent, previous);
      if (act?.postingDate) floors.push(act.postingDate);
    }
  }
  return { previous, original, replay, grossCents, captures, composed, completedAt, floors, reversal, act };
}

async function calendar(floors: readonly string[], isOpen: (month: string) => Promise<boolean>) {
  const months = new Map<string, boolean>();
  const dates = new Map<string, OnlinePostingResolution>();
  for (const floor of [...new Set(floors)].sort()) {
    dates.set(floor, await resolveOnlinePostingDate(floor, async month => {
      const cached = months.get(month);
      if (cached !== undefined) return cached;
      const open = await isOpen(month);
      months.set(month, open);
      return open;
    }));
  }
  return { months, dates };
}

function sumOtherReceipts(receipts: readonly OnlinePaymentReceipt[], receiptId: string): OnlineServiceBalances {
  const others = receipts.filter(row => row.id !== receiptId);
  const reason = others.find(row => !row.isDuplicate && row.heldReason)?.heldReason ??
    others.find(row => row.heldReason)?.heldReason;
  return others.reduce((sum, row) => ({
    paidCents: sum.paidCents + row.paidCents, appliedCents: sum.appliedCents + row.appliedCents,
    heldCents: sum.heldCents + row.heldCents, refundedCents: sum.refundedCents + row.refundedCents, heldReason: reason,
  }), zeroBalances);
}

export async function reserveOnlineSettlementInUnit(unit: SettlementUnitContext, receiptId: string) {
  const actNumber = await unit.onlinePayments.readActNumber(receiptId);
  const clientActionId = `online:${receiptId}:${actNumber}`;
  return { actNumber, clientActionId, requestFingerprint: createHash("sha256").update(clientActionId).digest("hex") };
}

export async function recordOnlineSettlementInUnit(
  unit: SettlementUnitContext,
  input: Extract<Parameters<typeof postSettlementMoneyInUnit>[1], { origin: "online" }>,
) {
  const { result } = await postSettlementMoneyInUnit(unit, input);
  await unit.onlinePayments.recordVehicleMargin?.({
    tenantId: input.tenantId, intentId: input.paymentIntentId, receiptId: input.receiptId,
    installment: input.actNumber, appliedCents: input.amountCents, postingMonth: input.competencia,
  });
  await unit.onlinePayments.incrementAct(input.receiptId, input.actNumber);
  return result;
}

/** Accepts provider facts already reconsulted and bound to the internal payment reference. */
export async function applyOnlinePayment(
  runner: Pick<SettlementUnitRunner, "run">,
  input: OnlinePaymentInput,
  payout?: { notice: TrustedImpoundPayment; facts: ImpoundPayoutConfirmation },
): Promise<OnlinePaymentResult> {
  if (!Number.isSafeInteger(input.grossCents) || input.grossCents <= 0 || !input.captures.length ||
    input.captures.some(fact => !fact.providerFactKey.trim() || !Number.isSafeInteger(fact.grossCents) ||
      fact.grossCents <= 0 || !Number.isFinite(fact.occurredAt.getTime())) || input.providerAdjustmentPending && !input.adjustment) {
    return { outcome: "pending_reconciliation" };
  }
  const registeredAt = input.registeredAt ?? new Date();
  let forceHold = false;
  const maxRestarts = 8;
  for (let restart = 0;; restart++) {
    const preview = await runner.run(input.tenantId, async unit => {
      const { onlinePayments } = unit;
      const read = await onlinePayments.read(input, false);
      if (!read || !bindingMatches(read, input)) return { read };
      const plan = await planIngress(unit, read, input);
      if (!plan) return { read };
      return { read, act: plan.act, expected: await calendar(plan.floors, month => onlinePayments.isPeriodOpen(month)) };
    });
    if (!preview.read) return { outcome: "rejected" };
    if (!preview.expected) return { outcome: "pending_reconciliation" };
    const expected = preview.expected;
    const preliminary = preview.read;
    try {
      return await runner.run(input.tenantId, async unit => {
        // Durante a virada o pagamento confirmado espera: nenhum efeito, e a reconsulta aplica depois da abertura.
        if (await unit.observeManualCutover()) return { outcome: "pending_reconciliation" };
        if (payout) {
          const { payment } = payout.facts;
          if (payment.tenantId !== input.tenantId || !isCanonicalObligationKey(payment.obligationKey) ||
              !unit.onlinePayments.lockPayoutObligation || !unit.onlinePayments.recordPayoutCredits) {
            throw new OnlinePayoutEvidenceRejected();
          }
          await unit.onlinePayments.lockPayoutObligation(payment.obligationKey);
        }
        const lockedMonths = new Map<string, boolean>();
        for (const month of expected.months.keys()) {
          lockedMonths.set(month, await lockPeriodState(unit.fin, month));
        }
        const process = await unit.findProcessForUpdate(input.tenantId, preliminary.intent.processId);
        if (!process) return { outcome: "pending_reconciliation" };
        const yard = await unit.lockProcessYard(process);
        const fresh = await unit.onlinePayments.read(input, true);
        if (!fresh || !bindingMatches(fresh, input)) return { outcome: "pending_reconciliation" };
        if (fresh.intent.processId !== preliminary.intent.processId ||
          JSON.stringify(fresh) !== JSON.stringify(preliminary)) throw new OnlineSourcesChanged("Online payment sources changed before locking.");
        const plan = await planIngress(unit, fresh, input);
        if (JSON.stringify(plan?.act) !== JSON.stringify(preview.act)) throw new OnlineSourcesChanged();
        if (!plan) return { outcome: "pending_reconciliation" };
        const resolved = await calendar(plan.floors, async month => {
          const open = lockedMonths.get(month);
          if (open === undefined) throw new OnlineSourcesChanged("A required online payment period was not locked: " + month);
          return open;
        });
        if (JSON.stringify([...resolved.dates]) !== JSON.stringify([...expected.dates]) ||
          JSON.stringify([...resolved.months]) !== JSON.stringify([...expected.months])) throw new OnlineSourcesChanged("The first open online payment period changed while locking.");
        const validatedUnit = {
          ...unit,
          fin: {
            ...unit.fin,
            async assertPeriodOpenShared(month: string, blocked: (period: string) => Error) {
              const open = lockedMonths.get(month);
              if (open === undefined) throw new OnlineSourcesChanged("A required online payment period was not locked: " + month);
              if (!open) throw blocked(month);
            },
          },
        };
        let recordPayoutCredits: ((mode: "validate" | "record") => ReturnType<RecordImpoundPayoutCredits>) | undefined;
        let duplicateObligation = false;
        if (payout) {
          const { obligationKey } = payout.facts.payment;
          const record = unit.onlinePayments.recordPayoutCredits?.bind(unit.onlinePayments);
          if (!process.yardId || !obligationKey || !record) throw new OnlinePayoutEvidenceRejected();
          const binding = {
            tenantId: input.tenantId, yardId: process.yardId, processId: fresh.intent.processId,
            intentId: fresh.intent.id, obligationKey, provider: input.provider, paymentRef: input.chargeId,
            account: fresh.intent.account,
          };
          recordPayoutCredits = mode => record(payout.notice, binding, payout.facts, mode);
          const decision = await recordPayoutCredits("validate");
          if (decision.status === "REVIEW") throw new OnlinePayoutEvidenceRejected();
          duplicateObligation = decision.receipt.kind === "DUPLICATE_HELD";
          // An existing posted act needs explicit recovery, never reclassification during capture.
          if (duplicateObligation && (plan.previous?.appliedCents ?? 0) > 0) {
            throw new OnlinePayoutEvidenceRejected();
          }
        }
        const result = await applyUnderLocks(validatedUnit, input, fresh, plan, resolved.dates, process, yard.yardFinancialAccountId,
          registeredAt, forceHold, lockedMonths, duplicateObligation);
        if (recordPayoutCredits && result.outcome === "applied" &&
            (duplicateObligation || result.kind === "settled" ||
              (result.kind === "replay" && fresh.receipts.some(receipt => receipt.id === result.receiptId && receipt.appliedCents > 0)))) {
          const decision = await recordPayoutCredits("record");
          if (decision.status === "REVIEW" || (decision.receipt.kind === "DUPLICATE_HELD") !== duplicateObligation) {
            throw new OnlinePayoutEvidenceRejected();
          }
        }
        return result;
      });
    } catch (error) {
      if (error instanceof OnlineSourcesChanged) {
        if (restart >= maxRestarts) throw error;
        continue;
      }
      if (error instanceof OnlineChargeBindingConflict || error instanceof OnlinePayoutEvidenceRejected) {
        return { outcome: "pending_reconciliation" };
      }
      if (!(error instanceof OnlineActRefused) || forceHold) throw error;
      forceHold = true;
    }
  }
}

async function applyUnderLocks(
  unit: SettlementUnitContext,
  input: OnlinePaymentInput,
  read: OnlinePaymentReading,
  plan: NonNullable<Awaited<ReturnType<typeof planIngress>>>,
  dates: Map<string, OnlinePostingResolution>,
  process: NonNullable<Awaited<ReturnType<SettlementUnitContext["findProcessForUpdate"]>>>,
  yardAccountId: string | null,
  registeredAt: Date,
  forceHold: boolean,
  lockedMonths: Map<string, boolean>,
  duplicateObligation: boolean,
): Promise<OnlinePaymentResult> {
  const { intent, ledger } = read;
  const { previous, grossCents, captures, original } = plan;
  if (previous && previous.providerIntentId !== input.providerIntentId) return { outcome: "pending_reconciliation" };
  // Um aviso comum atrasado não pode limpar a pendência de um ajuste já observado.
  if (previous && !input.adjustment && (previous.providerAdjustmentPending ||
    previous.pendingCode && (previous.refundedObservedCents || previous.disputeId))) {
    return { outcome: "pending_reconciliation", receiptId: previous.id };
  }
  if (plan.replay && previous) {
    const disputeEvents = input.directAttempt && plan.reversal
      ? input.vehicleReversals?.filter(request => request.kind === "dispute_open" || request.kind === "dispute_lost") : undefined;
    if (disputeEvents?.length && plan.reversal) {
      const rollback = await unit.onlineSavepoint();
      try {
        // Replay of the receipt can still carry the missing opening or proof for the margin book.
        await recordDirectVehicleReversals(unit, input.tenantId, previous.id, disputeEvents, plan.reversal, read.events,
          (occurredAt, postedOn) => (postedOn ?? deriveBusinessDate(occurredAt)).slice(0, 7));
      } catch (error) {
        if (!(error instanceof ReversalBlocked)) throw error;
        await rollback();
        return { outcome: "pending_reconciliation", receiptId: previous.id };
      }
    }
    return { outcome: "applied", kind: "replay", receiptId: previous.id };
  }
  if (!plan.reversal && previous && !previous.pendingCode && input.grossCents <= previous.grossCents) {
    return { outcome: "pending_reconciliation", receiptId: previous.id };
  }

  const method = methodForOnline(input.method);
  const receiptId = previous?.id ?? randomUUID();
  const scope = { tenantId: input.tenantId, processId: intent.processId, paymentIntentId: intent.id, receiptId };
  const accountId = previous?.originAccountId ?? yardAccountId;
  const account = accountId ? await unit.onlineMoney.lockAccount(input.tenantId, accountId) : undefined;
  const hasAccount = !!account && account.currency === intent.currency && (account.isActive || !!previous?.originAccountId);
  const canCompose = plan.composed && (ledger?.yardId === process.yardId || !!previous?.originAccountId) &&
    captures.every(({ fact, serviceCents }) => !fact.stored || fact.stored.state === "observed" || fact.stored.serviceCents === serviceCents);
  const realAt = plan.completedAt ?? captures.at(-1)?.fact.occurredAt ?? previous?.providerPaidAt;
  if (!realAt) return { outcome: "pending_reconciliation" };

  let pendingCode: string | null = !method ? "payment_method_unavailable" : !canCompose ? "composition_unavailable" : null;
  if (canCompose && method) {
    const pendingCaptures = captures.filter(({ fact, serviceCents }) => !fact.stored || fact.stored.state === "observed" && serviceCents !== null);
    if (pendingCaptures.length && !hasAccount) pendingCode = "account_unavailable";
    else if (pendingCaptures.some(({ floor, serviceCents }) => serviceCents !== 0 && dates.get(floor)?.kind !== "open")) pendingCode = "no_open_day";
  }

  const accrual = await unit.charges.loadAccrualContext(input.tenantId, intent.processId);
  const chargeLedger = accrual ? await unit.charges.listCharges({ tenantId: input.tenantId, processId: intent.processId }) : [];
  const state = accrual && computeReleaseChargeState(accrual, chargeLedger, settlementStateAsOf(accrual, realAt));
  const dueCents = state ? computeSettleable(state, chargeLedger).totalDueCents : 0;
  const otherBalances = sumOtherReceipts(read.receipts, receiptId);
  const retryBarrier = !input.retainOnIngressRetry && previous?.pendingCode && previous.heldReason &&
    ["yard_account_unavailable", "period_closed", "settlement_blocked"].includes(previous.heldReason) &&
    !previous.isDuplicate && previous.appliedCents === 0 && otherBalances.appliedCents === 0 && !intent.cancelReason;
  const previousFact = previous ? {
    ...previous,
    ...(retryBarrier ? { heldReason: undefined } : {}),
    isDuplicate: previous.isDuplicate || duplicateObligation,
  } : undefined;
  const settlementLedger = ledger ?? { amountCents: Number.MAX_SAFE_INTEGER, serviceDueCents: 0 };
  const resolution = dates.get(deriveBusinessDate(realAt)) ?? unavailableDate;
  const decision = decideOnlineSettlement({
    ledger: settlementLedger, grossCents, dueCents, occurredAt: realAt, resolved: resolution,
    status: retryBarrier ? "pending" : intent.status, cancelReason: intent.cancelReason,
    previousFact, otherBalances, hasOtherCharge: duplicateObligation || read.receipts.some(receipt => receipt.id !== receiptId),
    yardAccountAvailable: hasAccount, settlementAllowed: !!method && !!(intent.createdBy || intent.publicPrincipalId) && !!state && !forceHold,
    retryPending: true,
  });
  if (!decision.fact || decision.kind === "provider_adjustment" && !plan.reversal) return { outcome: "pending_reconciliation", receiptId };

  const requestedAct = decision.settles && !pendingCode && !plan.reversal;
  const fallbackReason: HeldReason = pendingCode === "account_unavailable" ? "yard_account_unavailable" :
    pendingCode === "no_open_day" ? "period_closed" : "settlement_blocked";
  let contribution = decision.fact;
  if (decision.settles && !requestedAct) {
    const appliedCents = previous?.appliedCents ?? 0;
    contribution = {
      ...decision.fact, appliedCents, heldCents: decision.fact.paidCents - appliedCents - decision.fact.refundedCents,
      heldReason: fallbackReason,
    };
  } else if (!method && !decision.fact.isDuplicate && !decision.fact.appliedCents && decision.fact.heldCents > 0 &&
    (intent.status === "pending" || retryBarrier)) {
    contribution = { ...decision.fact, heldReason: "settlement_blocked" };
  }
  const receipt: OnlinePaymentReceipt = {
    ...contribution, id: receiptId, intentId: intent.id, provider: input.provider, chargeId: input.chargeId,
    providerIntentId: input.providerIntentId, providerPaidAt: previous?.providerPaidAt ?? captures[0]?.fact.occurredAt ?? realAt,
    originAccountId: previous?.originAccountId ?? null, nextActNumber: previous?.nextActNumber ?? 1, pendingCode,
    refundedObservedCents: previous?.refundedObservedCents ?? 0, refundedGrossCents: previous?.refundedGrossCents ?? 0,
    ...(previous?.disputeId ? { disputeId: previous.disputeId, disputedAt: previous.disputedAt, disputeResult: previous.disputeResult } : {}),
  };

  const hasNewObservation = captures.some(({ fact }) => !fact.stored || fact.providerMovementId !== fact.stored.providerMovementId);
  if (plan.reversal) {
    return applyAdjustmentInUnit(unit, input, read, plan, plan.reversal, dates, lockedMonths, process,
      yardAccountId, registeredAt, pendingCode, previous?.grossCents === grossCents ? previous : receipt);
  }
  if (previous && pendingCode && pendingCode === previous.pendingCode && !hasNewObservation &&
    receipt.grossCents === previous.grossCents && receipt.heldReason === previous.heldReason &&
    receipt.appliedCents === previous.appliedCents && receipt.heldCents === previous.heldCents &&
    receipt.refundedCents === previous.refundedCents) {
    return { outcome: "pending_reconciliation", receiptId };
  }
  // Retain a valid initial state while the incoming entries and the optional act are written.
  await unit.onlinePayments.saveReceipt(requestedAct ? {
    ...receipt, appliedCents: previous?.appliedCents ?? 0,
    heldCents: receipt.paidCents - (previous?.appliedCents ?? 0) - receipt.refundedCents,
    heldReason: "settlement_blocked",
  } : receipt, !previous);

  for (const { fact, floor, serviceCents } of captures) {
    // Preserve the immutable provider date when a second notice repeats the same money.
    const { providerFactKey, providerMovementId, grossCents, occurredAt } = fact;
    const resolved = dates.get(floor) ?? unavailableDate;
    await registerOnlineIngressInUnit(unit, {
      ...scope, fact: { kind: "capture", providerFactKey, grossCents, occurredAt, ...(providerMovementId ? { providerMovementId } : {}) },
      serviceCents: canCompose && method ? serviceCents : null,
      yardAccountId, ...(ledger ? { yardId: ledger.yardId } : {}), actorUserId: intent.createdBy,
      currency: intent.currency, paymentMethod: method, resolved,
    });
  }
  const ingressReceipt = await unit.onlineMoney.lockReceipt(scope);
  const originAccountId = ingressReceipt?.accountId ?? null;
  let act: { receipt: ManualSettlementReceiptV2; actNumber: number } | undefined;
  if (requestedAct && method && account && originAccountId === account.id && ledger) {
    try {
      act = await issueOnlineAct(unit, scope, intent, process, account, method, registeredAt, realAt, dueCents, dates);
    } catch (error) {
      if (error instanceof ChargeError || error instanceof FinancialEntryError ||
        (error instanceof FiscalDocumentError && error.reason === "fiscal_rito_required")) {
        throw new OnlineActRefused();
      }
      throw error;
    }
  }
  if (requestedAct && !act) throw new OnlineActRefused();

  await unit.onlinePayments.saveReceipt({ ...receipt, originAccountId }, false);
  const fixedProviderId = original ?? input.providerIntentId;
  const heldReason = receipt.isDuplicate ? otherBalances.heldReason ?? receipt.heldReason : receipt.heldReason ?? otherBalances.heldReason;
  const status = decision.settles && !act ? "funds_held" : decision.status;
  const next = {
    ...intent, status, paidCents: otherBalances.paidCents + receipt.paidCents,
    appliedCents: otherBalances.appliedCents + receipt.appliedCents,
    heldCents: otherBalances.heldCents + receipt.heldCents,
    refundedCents: otherBalances.refundedCents + receipt.refundedCents,
    externalChargeId: intent.externalChargeId || fixedProviderId, updatedAt: registeredAt,
    ...(intent.createdBy ? { updatedBy: intent.createdBy } : {}),
    ...(heldReason ? { heldReason } : {}),
    ...(act ? { settledAt: new Date(act.receipt.paidAt), settledChargeIds: act.receipt.chargeIds } : {}),
  };
  if (!heldReason) delete next.heldReason;
  await unit.onlinePayments.saveIntent(next, fixedProviderId);
  await unit.onlinePayments.appendTrail({
    action: act ? "impound_payment.applied" : "impound_payment.held", intentId: intent.id,
    actorUserId: intent.createdBy,
    ...portalTrail(intent, receipt),
    appliedCents: receipt.appliedCents, heldCents: receipt.heldCents, reason: receipt.heldReason,
  });
  if (pendingCode) return { outcome: "pending_reconciliation", receiptId };
  if (!act || !ledger) return { outcome: "applied", kind: "held", receiptId };
  return {
    outcome: "applied", kind: "settled", receiptId, ledgerId: ledger.id, ...act,
    integral: !receipt.isDuplicate && receipt.heldCents === 0 && grossCents === ledger.amountCents && receipt.appliedCents === ledger.serviceDueCents,
  };
}

async function issueOnlineAct(
  unit: SettlementUnitContext, scope: import("./impound-payment.online-money.js").OnlineIngressScope,
  intent: ImpoundPaymentIntent, process: LockedProcess, account: import("./impound-payment.online-money.js").OnlineIngressAccount,
  method: NonNullable<ReturnType<typeof methodForOnline>>, registeredAt: Date, realAt: Date, dueCents: number,
  dates: Map<string, OnlinePostingResolution>,
) {
  const author = intent.publicPrincipalId ? { publicPrincipalId: intent.publicPrincipalId }
    : intent.createdBy ? { actorUserId: intent.createdBy } : undefined;
  if (!author) throw new OnlineActRefused();
  const { receiptId } = scope;
  const allocations = allocateOnlineIngress(await unit.onlineMoney.listAvailable(scope), dueCents);
  if (!allocations.length || allocations.reduce((sum, row) => sum + row.serviceCents, 0) !== dueCents) throw new OnlineActRefused();
  const floor = [deriveBusinessDate(realAt), ...allocations.map(row => row.postingDate)].sort().at(-1)!;
  const actDate = dates.get(floor) ?? [...dates.values()].find(date => date.kind === "open" && date.postingDate === floor);
  if (!actDate || actDate.kind !== "open") throw new OnlineActRefused();
  const prepared = await prepareSettlementInUnit(unit, process, {
    ...scope, occurredAt: realAt, registeredAt, amountCents: dueCents, paymentMethod: method,
  });
  if (prepared.selection.kind !== "settlement" || prepared.selection.currency !== intent.currency) throw new OnlineActRefused();
  const reservation = await reserveOnlineSettlementInUnit(unit, receiptId);
  const result = await recordOnlineSettlementInUnit(unit, {
    ...scope, ...reservation, ...prepared, selection: prepared.selection, process, registeredAt,
    account, competencia: actDate.competencia, occurredAt: realAt, postingDate: actDate.postingDate,
    ...author, paymentMethod: method, allocations, origin: "online",
    amount: toMoneyString(dueCents / 100), amountCents: dueCents,
    titleDescription: "Débitos de custódia — quitação on-line",
  });
  return { receipt: result.receipt, actNumber: reservation.actNumber };
}

type IngressPlan = NonNullable<Awaited<ReturnType<typeof planIngress>>>;
type ReversalPlan = NonNullable<IngressPlan["reversal"]>;
type LockedProcess = NonNullable<Awaited<ReturnType<SettlementUnitContext["findProcessForUpdate"]>>>;

class ReversalBlocked extends Error {}

async function applyAdjustmentInUnit(
  unit: SettlementUnitContext, input: OnlinePaymentInput, read: OnlinePaymentReading,
  plan: IngressPlan, reversal: ReversalPlan, dates: Map<string, OnlinePostingResolution>,
  lockedMonths: Map<string, boolean>, process: LockedProcess, yardAccountId: string | null,
  registeredAt: Date, pendingCode: string | null, initial: OnlinePaymentReceipt,
): Promise<OnlinePaymentResult> {
  const { intent, ledger } = read;
  const { tenantId } = input;
  const receiptId = initial.id;
  const scope = { tenantId, receiptId, paymentIntentId: intent.id, processId: intent.processId };
  const method = methodForOnline(input.method);
  const financialOnly = ["AUCTIONED", "AUCTION_CLOSED", "CLOSED", "RELEASED"].includes(process.status);
  const observed = {
    ...initial, refundedObservedCents: reversal.observed, refundedGrossCents: initial.refundedGrossCents ?? 0,
    ...(reversal.disputeId ? { disputeId: reversal.disputeId, disputedAt: initial.disputedAt ?? reversal.disputedAt } : {}),
    pendingCode: pendingCode ?? "online_reversal_pending",
  };
  await unit.onlinePayments.saveReceipt(observed, !plan.previous);
  const movements: OnlinePaymentMoneyEvent[] = [];
  for (const { stored, ...fact } of reversal.pending) {
    if (stored) {
      movements.push(stored);
    } else {
      const event = { ...fact, tenantId, receiptId, id: randomUUID(), state: "observed" as const };
      await unit.onlineMoney.insertObservation(event);
      movements.push(event);
    }
  }
  for (const { fact } of plan.captures) {
    if (!fact.stored) await unit.onlineMoney.insertObservation({
      tenantId, receiptId, id: randomUUID(), state: "observed", kind: "capture",
      providerFactKey: fact.providerFactKey, grossCents: fact.grossCents, occurredAt: fact.occurredAt,
      ...(fact.providerMovementId ? { providerMovementId: fact.providerMovementId } : {}),
    });
  }
  const rollback = await unit.onlineSavepoint();
  let receipt: OnlinePaymentReceipt = observed;
  let unlinked = false;
  let reapplied: ManualSettlementReceiptV2 | undefined;
  const resolve = (occurredAt: Date) => {
    const date = dates.get(deriveBusinessDate(occurredAt));
    if (date?.kind !== "open") throw new ReversalBlocked("no_open_day");
    return date;
  };
  const unlink = async (trigger: { reason: "refund"; triggerMoneyEventId: string } | { reason: "dispute"; disputeId: string }, occurredAt: Date) => {
    const act = plan.act;
    if (!act?.postingDate || act.processId !== intent.processId || act.paymentIntentId !== intent.id ||
      act.accountId !== receipt.originAccountId) throw new ReversalBlocked("settlement_title_changed");
    const { postingDate } = resolve(occurredAt);
    await unlinkOnlineSettlementInUnit(unit, act, { ...trigger, tenantId, receiptId, settlementId: act.id, occurredAt, postingDate },
      lockedMonths.get(act.postingDate.slice(0, 7)) === true);
    unlinked = true;
  };
  try {
    if (pendingCode || !method || !ledger) throw new ReversalBlocked(pendingCode ?? "composition_unavailable");
    await unit.assertFiscalRitoBeforeReversal(tenantId, intent.processId);
    for (const { fact, serviceCents, floor } of plan.captures) {
      if (fact.stored && fact.stored.state !== "observed") continue;
      const result = await registerOnlineIngressInUnit(unit, {
        ...scope, fact: { kind: "capture", providerFactKey: fact.providerFactKey, grossCents: fact.grossCents,
          occurredAt: fact.occurredAt, ...(fact.providerMovementId ? { providerMovementId: fact.providerMovementId } : {}) },
        serviceCents, yardAccountId, yardId: ledger.yardId, currency: intent.currency, actorUserId: intent.createdBy,
        paymentMethod: method, resolved: dates.get(floor) ?? unavailableDate,
      });
      if (result.pendingCode) throw new ReversalBlocked(result.pendingCode);
    }
    const originAccountId = (await unit.onlineMoney.lockReceipt(scope))?.accountId;
    if (!originAccountId) throw new ReversalBlocked("account_unavailable");
    receipt = { ...receipt, originAccountId };
    const dispute = !!reversal.disputeId && reversal.result !== "won";
    if (reversal.confirmedDebit && !reversal.facts.some(row => row.kind === "dispute_debit" || row.kind === "refund")) {
      throw new ReversalBlocked("dispute_debit_missing");
    }
    const opening = receipt.disputeId && reversal.disputedAt && (dispute || reversal.winning)
      ? { id: receipt.disputeId, at: reversal.disputedAt }
      : undefined;
    const openDispute = async () => {
      if (!opening || !receipt.appliedCents || financialOnly) return;
      await unlink({ reason: "dispute", disputeId: opening.id }, opening.at);
      receipt = { ...receipt, heldCents: receipt.heldCents + receipt.appliedCents, appliedCents: 0, heldReason: "chargeback_disputed" };
    };
    for (const event of movements) {
      if (opening && opening.at <= event.occurredAt) await openDispute();
      const resolved = resolve(event.occurredAt);
      if (event.kind === "dispute_credit") {
        if (reversal.result !== "won" || !receipt.disputeId) throw new ReversalBlocked("dispute_missing");
        const events = (await unit.onlinePayments.read(input, true))?.events ?? [];
        const match = matchDisputeCredit(event, events);
        if (!match || match.serviceCents > receipt.refundedCents) throw new ReversalBlocked("dispute_debit_missing");
        const { debitId, serviceCents } = match;
        const credit = { ...event, accountId: originAccountId, effectiveAt: new Date(), serviceCents, disputeDebitEventId: debitId };
        if (serviceCents) {
          const entry = await unit.fin.entries.create({
            tenantId, accountId: originAccountId, yardId: ledger.yardId, direction: "in", amount: serviceCents / 100,
            currency: intent.currency, paymentMethod: method, occurredAt: parseBusinessDate(resolved.postingDate),
            competencia: resolved.competencia, description: "Crédito de contestação on-line",
            ...(intent.createdBy ? { createdBy: intent.createdBy, updatedBy: intent.createdBy } : {}),
          });
          await unit.onlineMoney.makeEffective({ ...credit, state: "posted", entryId: entry.id, postingDate: resolved.postingDate });
        } else {
          await unit.onlineMoney.makeEffective({ ...credit, state: "effective", serviceCents: 0 });
        }
        receipt = { ...receipt, refundedCents: receipt.refundedCents - serviceCents,
          heldCents: receipt.heldCents + serviceCents, heldReason: receipt.isDuplicate ? "duplicate_payment" : "reversal_remainder" };
        continue;
      }
      const { serviceCents, unlink: shouldUnlink, ...balances } = decideOnlineReversal(receipt, event.grossCents, dispute, financialOnly);
      if (shouldUnlink) {
        if (event.kind === "refund") {
          await unlink({ reason: "refund", triggerMoneyEventId: event.id }, event.occurredAt);
        } else {
          if (!receipt.disputeId) throw new ReversalBlocked("dispute_missing");
          await unlink({ reason: "dispute", disputeId: receipt.disputeId }, event.occurredAt);
        }
      }
      await postOnlineOutflow(unit, scope, event, originAccountId, serviceCents, resolved, intent, ledger.yardId, method, financialOnly);
      receipt = { ...receipt, ...balances };
    }
    await openDispute();
    if (reversal.reapply && !financialOnly && !receipt.isDuplicate && !receipt.appliedCents && receipt.heldCents) {
      const available = await unit.onlineMoney.listAvailable(scope);
      const realAt = available.reduce((max, row) => row.availableCents > 0 && row.event.occurredAt > max ?
        row.event.occurredAt : max, reversal.disputedAt!);
      const accrual = await unit.charges.loadAccrualContext(tenantId, intent.processId);
      const ledgerLines = await unit.charges.listCharges({ tenantId, processId: intent.processId });
      const state = accrual && computeReleaseChargeState(accrual, ledgerLines, settlementStateAsOf(accrual, realAt));
      const dueCents = state ? computeSettleable(state, ledgerLines).totalDueCents : 0;
      if (dueCents > 0 && dueCents <= receipt.heldCents && dueCents <= ledger.serviceDueCents && (intent.createdBy || intent.publicPrincipalId)) {
        const account = await unit.onlineMoney.lockAccount(tenantId, originAccountId);
        if (!account) throw new ReversalBlocked("account_unavailable");
        const sources = allocateOnlineIngress(available, dueCents);
        const floor = [deriveBusinessDate(realAt), ...sources.map(row => row.postingDate)].sort().at(-1)!;
        if (dates.get(floor)?.kind === "no_open_day") throw new ReversalBlocked("no_open_day");
        const act = await issueOnlineAct(unit, scope, intent, process, account, method, registeredAt, realAt, dueCents, dates);
        reapplied = act.receipt;
        const heldCents = receipt.heldCents - dueCents;
        receipt = { ...receipt, appliedCents: dueCents, heldCents, heldReason: heldCents ? "overpayment" : undefined };
      } else {
        receipt = { ...receipt, heldReason: dueCents ? "amount_short" : "paid_after_manual_settlement" };
      }
    }
    const confirmed = await unit.onlinePayments.read(input, true);
    const effectiveMovements = new Set(confirmed?.events.filter(row => row.state !== "observed").map(row => row.providerMovementId));
    const refundedGrossCents = (input.adjustment?.refunds ?? []).reduce((sum, row) =>
      sum + (effectiveMovements.has(row.movementId) ? row.amountCents : 0), 0);
    if (refundedGrossCents !== reversal.observed) throw new ReversalBlocked("online_reversal_pending");
    if (input.directAttempt && input.vehicleReversals?.length) {
      await recordDirectVehicleReversals(unit, tenantId, receiptId, input.vehicleReversals, reversal,
        confirmed?.events ?? [], occurredAt => resolve(occurredAt).competencia);
    }
    receipt = { ...receipt, pendingCode: null, refundedGrossCents,
      ...(reversal.result ? { disputeResult: reversal.result } : {}) };
  } catch (error) {
    const code = error instanceof OnlineActRefused ? "settlement_blocked" : error instanceof ReversalBlocked ? error.message :
      error instanceof ChargeError || error instanceof FinancialEntryError ? error.reason :
      error instanceof FiscalDocumentError && error.reason === "fiscal_rito_required" ? error.reason : undefined;
    if (!code) throw error;
    await rollback();
    const blocked = { ...observed, pendingCode: code };
    if (plan.previous && initial.grossCents === plan.previous.grossCents) await unit.onlinePayments.saveReceipt(blocked, false);
    else await saveAdjustment(unit, read, blocked, registeredAt, false);
    return { outcome: "pending_reconciliation", receiptId };
  }
  await saveAdjustment(unit, read, receipt, registeredAt, unlinked, reapplied);
  return { outcome: "applied", kind: "held", receiptId };
}

async function recordDirectVehicleReversals(
  unit: SettlementUnitContext, tenantId: string, receiptId: string,
  requests: NonNullable<OnlinePaymentInput["vehicleReversals"]>, reversal: ReversalPlan,
  events: readonly OnlinePaymentMoneyEvent[], postingMonth: (occurredAt: Date, postedOn?: string) => string,
) {
  const record = unit.onlinePayments.recordVehicleReversal?.bind(unit.onlinePayments);
  if (!record) throw new ReversalBlocked("vehicle_margin_adjustment_unavailable");
  for (const request of requests) {
    const fact = "movementId" in request
      ? events.find((event): event is Exclude<OnlinePaymentMoneyEvent, { state: "observed" }> =>
        event.providerMovementId === request.movementId && event.state !== "observed")
      : undefined;
    if ("movementId" in request && (!fact || fact.kind === "capture" || fact.kind === "dispute_credit" ||
        request.returnedServiceCents !== fact.serviceCents)) throw new ReversalBlocked("vehicle_margin_movement_unconfirmed");
    const occurredAt = fact?.occurredAt ?? reversal.disputedAt;
    if (!occurredAt || ("disputeId" in request && request.disputeId !== reversal.disputeId) ||
        (request.kind === "dispute_won" && reversal.result !== "won") ||
        (request.kind === "dispute_lost" && reversal.result !== "lost")) {
      throw new ReversalBlocked("vehicle_margin_dispute_unconfirmed");
    }
    const status = await record({ tenantId, receiptId, request, occurredAt,
      postingMonth: postingMonth(occurredAt, fact?.state === "posted" ? fact.postingDate : undefined) });
    if (status === "review") throw new ReversalBlocked("vehicle_margin_adjustment_divergent");
  }
}

function matchDisputeCredit(credit: OnlinePaymentMoneyEvent, events: readonly OnlinePaymentMoneyEvent[]) {
  const creditedByDebit = new Map<string, { gross: number; service: number }>();
  for (const event of events) {
    if (event.kind !== "dispute_credit" || event.state === "observed" || !event.disputeDebitEventId) continue;
    const used = creditedByDebit.get(event.disputeDebitEventId) ?? { gross: 0, service: 0 };
    creditedByDebit.set(event.disputeDebitEventId, { gross: used.gross + event.grossCents, service: used.service + event.serviceCents });
  }
  const debits = events.flatMap(event => {
    if (event.kind !== "dispute_debit" || event.state === "observed" || event.occurredAt > credit.occurredAt) return [];
    const used = creditedByDebit.get(event.id) ?? { gross: 0, service: 0 };
    return [{ event, remainingGross: event.grossCents - used.gross, remainingService: event.serviceCents - used.service }];
  }).sort((a, b) => a.event.occurredAt.getTime() - b.event.occurredAt.getTime() ||
    a.event.providerFactKey.localeCompare(b.event.providerFactKey));
  const debit = debits.find(row => row.remainingGross === credit.grossCents) ??
    debits.find(row => row.remainingGross >= credit.grossCents);
  if (debit) return { debitId: debit.event.id, serviceCents: Math.min(credit.grossCents, debit.remainingService) };
}

async function postOnlineOutflow(
  unit: SettlementUnitContext, scope: import("./impound-payment.online-money.js").OnlineIngressScope,
  event: OnlinePaymentMoneyEvent, accountId: string, serviceCents: number,
  resolved: Extract<OnlinePostingResolution, { kind: "open" }>, intent: ImpoundPaymentIntent,
  yardId: string, method: NonNullable<ReturnType<typeof methodForOnline>>, financialOnly: boolean,
) {
  const effectiveAt = new Date();
  if (!serviceCents) {
    await unit.onlineMoney.makeEffective({ ...event, accountId, effectiveAt, state: "effective", serviceCents: 0 });
    return;
  }
  const sources = await unit.onlineMoney.listAvailable(scope, financialOnly);
  const allocations = allocateOnlineIngress(sources, serviceCents);
  const links = allocations.map(({ moneyEventId, serviceCents }) => ({ moneyEventId, serviceCents }));
  if (links.reduce((sum, row) => sum + row.serviceCents, 0) !== serviceCents ||
    sources.some(row => row.event.accountId !== accountId)) throw new ReversalBlocked("online_ingress_mismatch");
  const account = await unit.onlineMoney.lockAccount(scope.tenantId, accountId);
  if (!account || account.currency !== intent.currency) throw new ReversalBlocked("account_unavailable");
  const sums = await unit.fin.entries.sumByAccount(scope.tenantId, accountId);
  const balance = Math.round((account.openingBalance ?? 0) * 100) + Math.round(sums.inflow * 100) - Math.round(sums.outflow * 100);
  if (balance < serviceCents) throw new ReversalBlocked("insufficient_balance");
  const entry = await unit.fin.entries.create({
    tenantId: scope.tenantId, accountId, yardId, direction: "out", amount: serviceCents / 100,
    currency: intent.currency, paymentMethod: method, occurredAt: parseBusinessDate(resolved.postingDate),
    competencia: resolved.competencia, description: "Devolução on-line de serviço do pátio",
    ...(intent.createdBy ? { createdBy: intent.createdBy, updatedBy: intent.createdBy } : {}),
  });
  const posted = { ...event, accountId, serviceCents, effectiveAt, state: "posted" as const,
    postingDate: resolved.postingDate, entryId: entry.id };
  await unit.onlineMoney.makeEffective(posted);
  await unit.onlineMoney.linkOutflow(posted, links);
}

function portalTrail(intent: ImpoundPaymentIntent, receipt: OnlinePaymentReceipt) {
  return intent.publicPrincipalId ? { portalConfirmation: {
    publicPrincipalId: intent.publicPrincipalId, providerChargeId: receipt.chargeId,
    providerPaidAt: receipt.providerPaidAt.toISOString(),
  } } : {};
}

async function saveAdjustment(
  unit: SettlementUnitContext, read: OnlinePaymentReading, receipt: OnlinePaymentReceipt, registeredAt: Date, unlinked: boolean,
  reapplied?: ManualSettlementReceiptV2, operatorId?: string,
) {
  const { intent } = read;
  const authorId = operatorId ?? intent.createdBy;
  const others = sumOtherReceipts(read.receipts, receipt.id);
  const appliedCents = others.appliedCents + receipt.appliedCents;
  const heldCents = others.heldCents + receipt.heldCents;
  const heldReason = receipt.isDuplicate ? others.heldReason ?? receipt.heldReason : receipt.heldReason ?? others.heldReason;
  const principal = receipt.isDuplicate ? read.receipts.find(row => !row.isDuplicate) : receipt;
  const disputed = !!principal?.disputeId && !principal.disputeResult && !principal.pendingCode;
  const status: ImpoundPaymentIntent["status"] = appliedCents ? "settled" : !heldCents ? "reversed" : disputed ? "disputed" : "funds_held";
  const original = intent.externalChargeId || read.ref?.externalChargeId || receipt.providerIntentId;
  const next = {
    ...intent, status, externalChargeId: original, paidCents: others.paidCents + receipt.paidCents,
    appliedCents, heldCents, refundedCents: others.refundedCents + receipt.refundedCents,
    updatedAt: registeredAt, ...(authorId ? { updatedBy: authorId } : {}),
    ...(heldReason ? { heldReason } : {}),
    ...(unlinked ? { settledChargeIds: [] } : {}),
    ...(status === "reversed" ? { reversedAt: registeredAt } : {}),
    ...(reapplied ? { settledAt: new Date(reapplied.paidAt), settledChargeIds: reapplied.chargeIds } : {}),
  };
  if (!heldReason) delete next.heldReason;
  if (unlinked && !reapplied) delete next.settledAt;
  if (status !== "reversed") delete next.reversedAt;
  await unit.onlinePayments.saveReceipt(receipt, false);
  await unit.onlinePayments.saveIntent(next, original);
  await unit.onlinePayments.appendTrail({
    action: reapplied ? "impound_payment.applied" : "impound_payment.held", intentId: intent.id,
    actorUserId: authorId,
    ...portalTrail(intent, receipt),
    appliedCents: receipt.appliedCents, heldCents: receipt.heldCents, reason: receipt.heldReason,
    confirmation: operatorId && reapplied?.postingDate ? {
      occurredAt: reapplied.paidAt, confirmedAt: registeredAt.toISOString(), postingDate: reapplied.postingDate,
      settlementId: reapplied.settlementId,
    } : undefined,
  });
}

export async function findOnlineAct(unit: SettlementUnitContext, intent: ImpoundPaymentIntent, receipt: OnlinePaymentReceipt) {
  const number = receipt.nextActNumber - 1;
  const automatic = intent.createdBy && await unit.settlements.findByAction(
    intent.tenantId, intent.createdBy, `online:${receipt.id}:${number}`,
  );
  if (automatic) return automatic;
  // Public and E8 acts are also identified by the persisted receipt and act number.
  for (const candidate of await unit.settlements.listByProcess(intent.tenantId, intent.processId)) {
    const act = await unit.settlements.findById(intent.tenantId, candidate.id);
    if (act?.receiptId === receipt.id && act.actNumber === number) return act;
  }
}

const e8Reasons = INTENT_TRANSITIONS.find(transition => transition.via === "E8")?.onlyForHeldReasons ?? [];
// A lookup without a matching receipt returns the intent and its receipt summaries, without loading money events.
const noReceipt = "00000000-0000-0000-0000-000000000000";
const ingressPendingCodes = new Set(["account_unavailable", "no_open_day", "composition_unavailable", "payment_method_unavailable"]);

export async function readOnlineIntentFacts(unit: SettlementUnitContext, intent: ImpoundPaymentIntent) {
  const lookup = { intentId: intent.id, receiptId: noReceipt, provider: "stripe" as const, method: intent.methods[0] ?? "pix" };
  const payment = await unit.onlinePayments.read(lookup, false);
  return Promise.all((payment?.receipts ?? []).map(async receipt => {
    const read = await unit.onlinePayments.read({ ...lookup, receiptId: receipt.id }, false);
    const scope = { tenantId: intent.tenantId, processId: intent.processId, paymentIntentId: intent.id, receiptId: receipt.id };
    const availability = await unit.onlineMoney.listAvailable(scope);
    return { receipt, events: read?.events ?? [], availability };
  }));
}

type HeldAction = {
  actor: ImpoundPaymentActorContext;
  intent: ImpoundPaymentIntent;
  clientActionId: string;
  note?: string | undefined;
  confirmedAt: Date;
};

export function heldProcessNotFound() {
  return new ImpoundPaymentError(404, "ONLINE_PAYMENT_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

function heldConflict(reason: string, message: string) {
  return new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", reason, message);
}

async function planHeldAct(unit: SettlementUnitContext, intent: ImpoundPaymentIntent, confirmedAt: Date, lock: boolean) {
  const { tenantId, processId } = intent;
  const lookup = { intentId: intent.id, receiptId: noReceipt, provider: "stripe" as const, method: intent.methods[0] ?? "pix" };
  const preliminary = await unit.onlinePayments.read(lookup, lock);
  if (!preliminary || preliminary.intent.processId !== processId) throw heldProcessNotFound();
  const id = preliminary.receipts.find(row => !row.isDuplicate)?.id;
  const read = id ? await unit.onlinePayments.read({ ...lookup, receiptId: id }, lock) : preliminary;
  if (!read) throw heldProcessNotFound();
  const accrual = await unit.charges.loadAccrualContext(tenantId, processId);
  if (!accrual) throw heldProcessNotFound();
  const lines = await unit.charges.listCharges({ tenantId, processId });
  const receipt = read.receipts.find(row => row.id === id);
  const scope = { tenantId, processId, paymentIntentId: intent.id, receiptId: receipt?.id ?? noReceipt };
  const blocked = !receipt || receipt.providerAdjustmentPending ||
    (receipt.refundedObservedCents ?? 0) > (receipt.refundedGrossCents ?? 0) ||
    (receipt.pendingCode && !ingressPendingCodes.has(receipt.pendingCode));
  const originAccountId = receipt?.originAccountId;
  const available = !blocked && originAccountId
    ? (await unit.onlineMoney.listAvailable(scope)).filter(row => row.event.accountId === originAccountId)
    : [];
  const dueAt = (date: Date) => computeSettleable(
    computeReleaseChargeState(accrual, lines, settlementStateAsOf(accrual, date)), lines,
  ).totalDueCents;
  // Each possible last source is considered once; accept only a self-consistent allocation.
  let due = dueAt(available.at(-1)?.event.occurredAt ?? confirmedAt);
  let allocations = allocateOnlineIngress(available, due);
  let consistent = false;
  for (const source of available) {
    if (source.availableCents <= 0) continue;
    const candidate = dueAt(source.event.occurredAt);
    const selected = allocateOnlineIngress(available, candidate);
    if (selected.at(-1)?.moneyEventId === source.event.id &&
      selected.reduce((sum, row) => sum + row.serviceCents, 0) === candidate) {
      due = candidate;
      allocations = selected;
      consistent = true;
      break;
    }
  }
  if (!due) return { read, due, kind: "nothing_due" } as const;
  if (!receipt?.heldReason || !e8Reasons.includes(receipt.heldReason) ||
    (receipt.disputeId && !receipt.disputeResult) || receipt.heldCents < due) {
    return { read, due, kind: "held_amount_short" } as const;
  }
  if (!consistent || allocations.reduce((sum, row) => sum + row.serviceCents, 0) !== due) {
    return { read, due, kind: "online_ingress_pending" } as const;
  }
  const floor = allocations.map(row => row.postingDate).sort().at(-1)!;
  return { read, due, kind: "ready", scope, receipt, allocations, floor } as const;
}

export async function applyHeldPayment(runner: Pick<SettlementUnitRunner, "run" | "peekSettlement">, input: HeldAction) {
  const { actor, intent, confirmedAt, note } = input;
  const { tenantId, processId } = intent;
  const clientActionId = "held:" + createHash("sha256").update(input.clientActionId).digest("hex");
  const requestFingerprint = createHash("sha256").update(JSON.stringify([processId, intent.id, note ?? null])).digest("hex");
  const replay = (act: Awaited<ReturnType<SettlementUnitContext["settlements"]["findByAction"]>>) => {
    if (!act) return;
    if (act.processId !== processId || act.paymentIntentId !== intent.id || act.requestFingerprint !== requestFingerprint) {
      throw heldConflict("client_action_id_reused", "This client_action_id was already used for another request.");
    }
    return act.receipt;
  };
  for (let restart = 0; ; restart++) {
    const expected = await runner.run(tenantId, async unit => {
      if (await unit.settlements.findByAction(tenantId, actor.userId, clientActionId)) return undefined;
      const plan = await planHeldAct(unit, intent, confirmedAt, false);
      return {
        plan,
        periods: await calendar(plan.kind === "ready" ? [plan.floor] : [], month => unit.onlinePayments.isPeriodOpen(month)),
      };
    });
    try {
      return await runner.run(tenantId, async unit => {
        const locked = new Map<string, boolean>();
        for (const month of expected?.periods.months.keys() ?? []) {
          locked.set(month, await lockPeriodState(unit.fin, month));
        }
        const process = await unit.findProcessForUpdate(tenantId, processId);
        if (!process) throw heldProcessNotFound();
        await unit.assertActorScopeAfterProcessLock(actor, process);
        const existing = replay(await unit.settlements.findByAction(tenantId, actor.userId, clientActionId));
        if (existing) return existing;
        const fresh = await planHeldAct(unit, intent, confirmedAt, true);
        if (!expected || JSON.stringify(fresh) !== JSON.stringify(expected.plan)) throw new OnlineSourcesChanged();
        if (fresh.kind === "nothing_due") throw heldConflict(fresh.kind, "There is nothing due for this process.");
        if (fresh.kind === "held_amount_short") throw heldConflict(fresh.kind, "The eligible held balance does not cover the debt.");
        if (fresh.kind === "online_ingress_pending") throw heldConflict(fresh.kind, "The required ingress is still pending.");
        const { dates, months } = await calendar([fresh.floor], async month => {
          const open = locked.get(month);
          if (open === undefined) throw new OnlineSourcesChanged();
          return open;
        });
        if (JSON.stringify([...months]) !== JSON.stringify([...expected.periods.months])) throw new OnlineSourcesChanged();
        const date = dates.get(fresh.floor)!;
        if (date.kind !== "open") throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_INVALID", "period_closed", "No posting date is open for the settlement.");
        const { scope, receipt, allocations, due } = fresh;
        const account = receipt.originAccountId ? await unit.onlineMoney.lockAccount(tenantId, receipt.originAccountId) : undefined;
        const entry = await unit.fin.entries.findById(tenantId, allocations[0]!.entryId);
        const method = entry?.paymentMethod;
        if (!account || account.currency !== fresh.read.intent.currency || (method !== "pix" && method !== "boleto" && method !== "card")) {
          throw heldConflict("online_ingress_pending", "The required ingress is still pending.");
        }
        const occurredAt = new Date(allocations.at(-1)!.occurredAt);
        const prepared = await prepareSettlementInUnit(unit, process, {
          ...scope, occurredAt, registeredAt: confirmedAt, amountCents: due, paymentMethod: method,
        });
        if (prepared.selection.kind !== "settlement" || !prepared.selection.coversAll || prepared.selection.currency !== account.currency) {
          throw heldConflict("invalid_settlement_selection", "The held balance cannot settle the current charges.");
        }
        const { actNumber } = await reserveOnlineSettlementInUnit(unit, receipt.id);
        const { receipt: result } = await recordOnlineSettlementInUnit(unit, {
          ...scope, ...prepared, selection: prepared.selection, process, clientActionId, requestFingerprint, actNumber,
          account, competencia: date.competencia, postingDate: date.postingDate, occurredAt, registeredAt: confirmedAt,
          actorUserId: actor.userId, paymentMethod: method, allocations, origin: "online",
          amountCents: due, amount: toMoneyString(due / 100), titleDescription: "Débitos de custódia — aplicação de valor retido",
          ...(note ? { note } : {}),
        });
        const heldCents = receipt.heldCents - due;
        await saveAdjustment(unit, fresh.read, {
          ...receipt, heldCents, appliedCents: receipt.appliedCents + due,
          heldReason: heldCents ? "overpayment" : undefined,
        }, confirmedAt, false, result, actor.userId);
        return result;
      });
    } catch (error) {
      if (error instanceof OnlineSourcesChanged && restart < 8) continue;
      if (error instanceof ManualSettlementDuplicateActionError) {
        const existing = replay(await runner.peekSettlement(tenantId, actor.userId, clientActionId));
        if (existing) return existing;
      }
      throw error;
    }
  }
}
