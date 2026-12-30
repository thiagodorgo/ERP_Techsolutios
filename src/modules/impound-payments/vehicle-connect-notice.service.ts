import type { TrustedImpoundPayment } from "./impound-payment.types.js";
import type { VehicleMarginReversal } from "./vehicle-margin-adjustment.service.js";
import type { VehicleConnectEnvironment, VehicleConnectScope } from "./vehicle-connect.service.js";
import type { VehicleDirectAttempt } from "./vehicle-direct-charge.service.js";

type VehicleConnectNotice = {
  id: string;
  environment: VehicleConnectEnvironment;
  accountId: string;
  destination: "connected" | "platform";
  objectId: string;
  kind: string;
};

export type NoticeScope = VehicleConnectScope & { accountId: string };
export type VerifiedNotice = VehicleConnectNotice & { scope: NoticeScope };

export interface VehicleConnectInbox {
  resolveHistoricalScope(input: Omit<NoticeScope, "tenantId">): Promise<NoticeScope | null>;
  accept(notice: VerifiedNotice): Promise<void>;
}

export type NoticeVerifier = (rawBody: Uint8Array, signature: string) => Promise<VehicleConnectNotice | null>;
export type VehicleNoticeDestination = { environment: VehicleConnectEnvironment; kind: VehicleConnectNotice["destination"] };

export async function acceptVehicleConnectNotice(
  inbox: VehicleConnectInbox,
  verify: NoticeVerifier,
  destination: VehicleNoticeDestination,
  rawBody: Uint8Array,
  signature: string,
) {
  const notice = await verify(rawBody, signature);
  if (!notice || notice.environment !== destination.environment || notice.destination !== destination.kind) return "invalid";
  if (!/^acct_[A-Za-z0-9]+$/.test(notice.accountId) || !notice.id.trim() || notice.id.length > 200 ||
      !notice.objectId.trim() || notice.objectId.length > 200 || !notice.kind.trim() || notice.kind.length > 100) return "invalid";
  const scope = await inbox.resolveHistoricalScope({ environment: notice.environment, accountId: notice.accountId });
  if (!scope || scope.accountId !== notice.accountId || scope.environment !== notice.environment) return "review";
  await inbox.accept({ ...notice, scope });
  return "accepted";
}

export type CapturedCharge = {
  accountId: string;
  environment: VehicleConnectEnvironment;
  attemptId: string;
  intentId: string;
  chargeId: string;
  currency: string;
  amountCents: number;
  paidAt: Date;
};

export type ProviderApplicationFee = {
  accountId: string;
  environment: VehicleConnectEnvironment;
  chargeId: string;
  feeId: string;
  balanceTransactionId: string | null;
  amountCents: number;
  refundedCents: number;
  currency: string;
  balanceStatus: "pending" | "available";
};

export function matchesDirectCapture(attempt: VehicleDirectAttempt, providerIntentId: string, charge: CapturedCharge) {
  return charge.accountId === attempt.accountId && charge.environment === attempt.environment &&
    charge.attemptId === attempt.id && charge.intentId === providerIntentId &&
    /^ch_[A-Za-z0-9]+$/.test(charge.chargeId) && charge.currency === "brl" &&
    charge.amountCents === attempt.amountCents && Number.isFinite(charge.paidAt.getTime());
}

export function matchesVehicleFeeIdentity(attempt: VehicleDirectAttempt, chargeId: string, fee: ProviderApplicationFee) {
  return fee.environment === attempt.environment && fee.accountId === attempt.accountId && fee.chargeId === chargeId &&
    fee.currency === "brl" && /^fee_[A-Za-z0-9]+$/.test(fee.feeId) &&
    Number.isSafeInteger(fee.amountCents) && Number.isSafeInteger(fee.refundedCents) &&
    fee.refundedCents >= 0 && fee.amountCents >= fee.refundedCents;
}

export function hasAvailableVehicleFeeBalance(fee: ProviderApplicationFee) {
  return fee.balanceStatus === "available" && !!fee.balanceTransactionId && /^txn_[A-Za-z0-9]+$/.test(fee.balanceTransactionId);
}

export function reconcileVehicleApplicationFee(
  attempt: VehicleDirectAttempt,
  chargeId: string,
  netMarginCents: number,
  fee: ProviderApplicationFee | null,
) {
  if (!fee) return { state: "pending", receivedCents: 0 } as const;
  const receivedCents = fee.amountCents - fee.refundedCents;
  if (!matchesVehicleFeeIdentity(attempt, chargeId, fee) || fee.amountCents !== attempt.marginCents ||
      receivedCents !== netMarginCents) return { state: "review", receivedCents: 0 } as const;
  if (!hasAvailableVehicleFeeBalance(fee)) return { state: "pending", receivedCents: 0 } as const;
  return { state: "received", receivedCents } as const;
}

type NoticeOutcome = "pending" | "processed" | "review";

export type VehicleNoticeObservation =
  | { kind: "unpaid" }
  | { kind: "unknown" }
  | { kind: "captured"; charge: CapturedCharge; fee: ProviderApplicationFee | null;
      adjustment?: { facts: TrustedImpoundPayment; margin: readonly VehicleMarginReversal[] } };

export interface VehicleNoticeReprocessor {
  find(scope: NoticeScope, eventId: string): Promise<VerifiedNotice | null>;
  finish(scope: NoticeScope, eventId: string, outcome: NoticeOutcome): Promise<void>;
  findAttempt(scope: NoticeScope, attemptId: string): Promise<{
    attempt: VehicleDirectAttempt; providerIntentId: string;
  } | null>;
  apply(attempt: VehicleDirectAttempt, charge: CapturedCharge, adjustment?: Extract<VehicleNoticeObservation, { kind: "captured" }>["adjustment"]): Promise<"applied" | "pending" | "review">;
  reconcile(attempt: VehicleDirectAttempt, charge: CapturedCharge, fee: ProviderApplicationFee | null): Promise<NoticeOutcome>;
}

/** Provider observations come from a requery on the historical account, using a test double while OFF. */
export async function processVehicleConnectNotice(
  store: VehicleNoticeReprocessor,
  observe: (notice: VerifiedNotice) => Promise<VehicleNoticeObservation>,
  scope: NoticeScope,
  eventId: string,
): Promise<NoticeOutcome> {
  const notice = await store.find(scope, eventId);
  if (!notice) return "review";
  const observation = await observe(notice);
  let outcome: NoticeOutcome = "review";
  if (observation.kind === "unpaid") {
    outcome = "processed";
  } else if (observation.kind === "captured") {
    const { charge, fee } = observation;
    const source = await store.findAttempt(scope, charge.attemptId);
    if (source && matchesDirectCapture(source.attempt, source.providerIntentId, charge)) {
      const applied = await store.apply(source.attempt, charge, observation.adjustment);
      outcome = applied === "applied"
        ? await store.reconcile(source.attempt, charge, fee)
        : applied;
    }
  }
  await store.finish(scope, eventId, outcome);
  return outcome;
}

export interface VehicleNoticeRecovery {
  readCursor(scope: NoticeScope): Promise<string | null>;
  savePage(scope: NoticeScope, previous: string | null, next: string, notices: readonly VerifiedNotice[]): Promise<boolean>;
}

export async function recoverVehicleConnectNoticePage(
  recovery: VehicleNoticeRecovery,
  list: (scope: NoticeScope, cursor: string | null, limit: number) =>
    Promise<{ next: string | null; notices: readonly VehicleConnectNotice[] }>,
  scope: NoticeScope,
) {
  const cursor = await recovery.readCursor(scope);
  const page = await list(scope, cursor, 100);
  if (!page.notices.length && page.next === null) return "idle";
  if (!page.next || page.next === cursor || page.next.length > 300 || page.notices.length > 100 ||
    page.notices.some(notice => notice.accountId !== scope.accountId || notice.environment !== scope.environment)) return "review";
  return await recovery.savePage(scope, cursor, page.next, page.notices.map(notice => ({ ...notice, scope })))
    ? "saved" : "retry";
}

export type PendingVehicleNotice = { id: string; receivedAt: Date };

export async function reprocessPendingVehicleNotices(
  store: VehicleNoticeReprocessor & {
    listPending(scope: NoticeScope, after: PendingVehicleNotice | null): Promise<readonly PendingVehicleNotice[]>;
  },
  observe: (notice: VerifiedNotice) => Promise<VehicleNoticeObservation>,
  scope: NoticeScope,
  after: PendingVehicleNotice | null,
) {
  const pending = await store.listPending(scope, after);
  for (const event of pending) await processVehicleConnectNotice(store, observe, scope, event.id);
  return pending.at(-1) ?? null;
}
