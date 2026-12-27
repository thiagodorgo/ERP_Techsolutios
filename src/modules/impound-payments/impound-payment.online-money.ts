import { randomUUID } from "node:crypto";

import { deriveBusinessDate, deriveCompetencia, parseBusinessDate } from "../../config/business-time.js";
import type { SettlementOnlineAllocation, SettlementUnitContext } from "../charging/charge.types.js";
import type { SettlementPaymentMethod } from "../charging/charge.validators.js";
import { periodClosedError } from "../financial-titles/financial-title.repository.js";
import type { OnlinePostingResolution } from "./impound-payment.online-settlement.js";
import type { OnlinePaymentMoneyEvent } from "./impound-payment.types.js";

export type OnlineIngressScope = Readonly<{
  tenantId: string;
  processId: string;
  paymentIntentId: string;
  receiptId: string;
}>;

export type OnlineIngressAccount = Readonly<{ id: string; currency: string; isActive: boolean; openingBalance?: number }>;
export type OnlineMoneyPendingCode = "account_unavailable" | "no_open_day";
export type OnlineMoneyReceipt = Readonly<{ accountId: string | null; pendingCode: string | null }>;
export type ObservedOnlineIngress = Extract<OnlinePaymentMoneyEvent, { state: "observed" }> &
  Readonly<{ kind: "capture" | "dispute_credit" }>;
export type EffectiveOnlineIngress = Exclude<OnlinePaymentMoneyEvent, { state: "observed" }>;
type PostedOnlineIngress = Extract<OnlinePaymentMoneyEvent, { state: "posted" }>;
export type OnlineMoneyAvailability = Readonly<{ event: PostedOnlineIngress; availableCents: number }>;

export type OnlineMoneyLink = Readonly<{ moneyEventId: string; serviceCents: number }>;
type Observation = Extract<OnlinePaymentMoneyEvent, { state: "observed" }>;

export interface OnlineIngressStore {
  linkOutflow(event: PostedOnlineIngress, links: readonly OnlineMoneyLink[]): Promise<void>;
  readLinks(tenantId: string, outEventId: string): Promise<readonly OnlineMoneyLink[]>;
  /** The caller already holds the period, process, yard and intent locks. */
  lockReceipt(scope: OnlineIngressScope, fromLockedCaller?: boolean): Promise<OnlineMoneyReceipt | undefined>;
  lockAccount(tenantId: string, accountId: string): Promise<OnlineIngressAccount | undefined>;
  findEvent(input: Observation): Promise<OnlinePaymentMoneyEvent | undefined>;
  insertObservation(event: Observation): Promise<void>;
  attachMovementId(event: OnlinePaymentMoneyEvent, movementId: string): Promise<void>;
  fixOrigin(scope: OnlineIngressScope, accountId: string): Promise<void>;
  markPending(scope: OnlineIngressScope, code: OnlineMoneyPendingCode): Promise<void>;
  clearIngressPending(scope: OnlineIngressScope): Promise<void>;
  makeEffective(event: EffectiveOnlineIngress): Promise<void>;
  listAvailable(scope: OnlineIngressScope, includeAllocated?: boolean): Promise<readonly OnlineMoneyAvailability[]>;
}

type RegisterOnlineIngressInput = OnlineIngressScope & Readonly<{
  fact: Omit<ObservedOnlineIngress, "id" | "tenantId" | "receiptId" | "state" | "accountId">;
  /** Null records the provider observation while the service share is still provisional. */
  serviceCents: number | null;
  yardAccountId: string | null;
  yardId?: string;
  actorUserId?: string | undefined;
  currency: string;
  paymentMethod?: Exclude<SettlementPaymentMethod, "cash"> | undefined;
  resolved: OnlinePostingResolution;
}>;

type RegisterOnlineIngressResult = Readonly<{
  event: OnlinePaymentMoneyEvent;
  pendingCode?: OnlineMoneyPendingCode;
}>;

export function onlineDate(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError("Expected a civil date for online posting.");
  const parsed = parseBusinessDate(date);
  if (!Number.isFinite(parsed.getTime())) throw new RangeError("Invalid civil date for online posting.");
  return parsed;
}

/** Calendar shared by preliminary discovery and revalidation. The callback owns the period locks. */
export async function resolveOnlinePostingDate(
  floor: Date | string,
  isOpen: (competencia: string) => Promise<boolean>,
): Promise<OnlinePostingResolution> {
  let postingDate = typeof floor === "string" ? floor : deriveBusinessDate(floor);
  onlineDate(postingDate);
  let year = Number(postingDate.slice(0, 4));
  let month = Number(postingDate.slice(5, 7));
  while (year <= 9999) {
    const competencia = postingDate.slice(0, 7);
    if (await isOpen(competencia)) return { kind: "open", postingDate, competencia };
    month += 1;
    if (month === 13) {
      year += 1;
      month = 1;
    }
    postingDate = String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-01";
  }
  return { kind: "no_open_day" };
}

function assertIngressIdentity(stored: OnlinePaymentMoneyEvent, incoming: ObservedOnlineIngress): void {
  if (stored.kind !== incoming.kind || stored.grossCents !== incoming.grossCents ||
    stored.disputeDebitEventId !== incoming.disputeDebitEventId ||
    (stored.providerMovementId && incoming.providerMovementId && stored.providerMovementId !== incoming.providerMovementId)) {
    throw new Error("Conflicting provider money event identity.");
  }
}

/** Records only the incoming service share. The caller owns settlement decisions and the resolved calendar. */
export async function registerOnlineIngressInUnit(
  unit: Pick<SettlementUnitContext, "onlineMoney" | "fin">,
  input: RegisterOnlineIngressInput,
): Promise<RegisterOnlineIngressResult> {
  const { onlineMoney, fin } = unit;
  const { tenantId, receiptId, fact, serviceCents, resolved } = input;
  if (!fact.providerFactKey.trim() || !Number.isFinite(fact.occurredAt.getTime()) ||
    !Number.isSafeInteger(fact.grossCents) || fact.grossCents <= 0 ||
    (fact.providerMovementId !== undefined && !fact.providerMovementId.trim()) ||
    (fact.kind === "dispute_credit") !== (fact.disputeDebitEventId !== undefined) ||
    (serviceCents !== null && (!Number.isSafeInteger(serviceCents) || serviceCents < 0 || serviceCents > fact.grossCents))) {
    throw new RangeError("Invalid provider ingress.");
  }
  const receipt = await onlineMoney.lockReceipt(input, true);
  if (!receipt) throw new Error("Online ingress receipt does not match the locked intent and process.");
  const incoming = { ...fact, id: randomUUID(), tenantId, receiptId, state: "observed" } as const;
  let event = await onlineMoney.findEvent(incoming);
  if (event) {
    assertIngressIdentity(event, incoming);
    if (incoming.providerMovementId && !event.providerMovementId) {
      await onlineMoney.attachMovementId(event, incoming.providerMovementId);
      event = { ...event, providerMovementId: incoming.providerMovementId };
    }
    if (event.state !== "observed") return { event };
  } else {
    await onlineMoney.insertObservation(incoming);
    event = incoming;
  }

  if (serviceCents === null) return { event };
  const accountId = receipt.accountId ?? input.yardAccountId;
  const account = accountId === null ? undefined : await onlineMoney.lockAccount(tenantId, accountId);
  const pendingCode = !account || account.currency !== input.currency || (!receipt.accountId && !account.isActive)
    ? "account_unavailable"
    : resolved.kind === "no_open_day" ? "no_open_day" : undefined;
  if (pendingCode) {
    await onlineMoney.markPending(input, pendingCode);
    return { event, pendingCode };
  }
  if (!account || resolved.kind !== "open") throw new Error("Ingress prerequisites were not resolved.");

  // A zero-service event cannot fix the receipt's account before its first actual inflow.
  if (serviceCents === 0 && receipt.accountId === null) return { event };
  if (serviceCents === 0) {
    const result = { ...event, accountId: account.id, state: "effective", serviceCents, effectiveAt: new Date() } as const;
    await onlineMoney.makeEffective(result);
    await onlineMoney.clearIngressPending(input);
    return { event: result };
  }

  if (!input.paymentMethod) throw new Error("A posted ingress requires a supported payment method.");
  const competencia = deriveCompetencia(onlineDate(resolved.postingDate));
  if (competencia !== resolved.competencia || resolved.postingDate < deriveBusinessDate(event.occurredAt)) {
    throw new Error("The resolved ingress date conflicts with the provider event.");
  }
  await fin.assertPeriodOpenShared(competencia, periodClosedError);
  if (receipt.accountId === null) await onlineMoney.fixOrigin(input, account.id);
  const entry = await fin.entries.create({
    tenantId, accountId: account.id, yardId: input.yardId, direction: "in",
    amount: serviceCents / 100, currency: account.currency, paymentMethod: input.paymentMethod,
    occurredAt: parseBusinessDate(resolved.postingDate), competencia,
    ...(input.actorUserId ? { createdBy: input.actorUserId, updatedBy: input.actorUserId } : {}),
    description: "Recebimento on-line de serviço do pátio",
  });
  const result = {
    ...event, accountId: account.id, state: "posted", serviceCents,
    postingDate: resolved.postingDate, entryId: entry.id, effectiveAt: new Date(),
  } as const;
  await onlineMoney.makeEffective(result);
  await onlineMoney.clearIngressPending(input);
  return { event: result };
}

export async function readOnlineIngressAvailability(
  store: OnlineIngressStore,
  scope: OnlineIngressScope,
): Promise<readonly OnlineMoneyAvailability[]> {
  if (!await store.lockReceipt(scope)) return [];
  return store.listAvailable(scope);
}

export function allocateOnlineIngress(
  sources: readonly OnlineMoneyAvailability[],
  amountCents: number,
): SettlementOnlineAllocation[] {
  let remaining = amountCents;
  const allocations: SettlementOnlineAllocation[] = [];
  for (const { event, availableCents } of sources) {
    if (remaining === 0) break;
    const serviceCents = Math.min(remaining, availableCents);
    if (serviceCents <= 0) continue;
    allocations.push({
      moneyEventId: event.id, entryId: event.entryId, serviceCents,
      occurredAt: event.occurredAt.toISOString(), postingDate: event.postingDate,
    });
    remaining -= serviceCents;
  }
  return allocations;
}

type MemoryReceipt = OnlineIngressScope & OnlineMoneyReceipt;

export class InMemoryOnlineIngressStore implements OnlineIngressStore {
  private readonly receipts = new Map<string, MemoryReceipt>();
  private readonly events = new Map<string, OnlinePaymentMoneyEvent>();
  private readonly links = new Map<string, readonly OnlineMoneyLink[]>();

  async linkOutflow(event: PostedOnlineIngress, links: readonly OnlineMoneyLink[]): Promise<void> {
    if (this.links.has(event.id) || links.reduce((sum, link) => sum + link.serviceCents, 0) !== event.serviceCents) {
      throw new Error("Invalid online outflow links.");
    }
    this.links.set(event.id, structuredClone(links));
  }

  async readLinks(tenantId: string, outEventId: string) {
    return this.events.get(outEventId)?.tenantId === tenantId ? structuredClone(this.links.get(outEventId) ?? []) : [];
  }

  constructor(
    readonly lockAccount: OnlineIngressStore["lockAccount"],
    private readonly appliedToEvent: (tenantId: string, eventId: string) => number,
  ) {}

  private receiptKey(scope: OnlineIngressScope): string {
    return scope.tenantId + ":" + scope.receiptId;
  }

  async lockReceipt(scope: OnlineIngressScope, fromLockedCaller = false): Promise<OnlineMoneyReceipt | undefined> {
    const key = this.receiptKey(scope);
    const record = this.receipts.get(key);
    if (record) {
      return record.processId === scope.processId && record.paymentIntentId === scope.paymentIntentId ? record : undefined;
    }
    if (!fromLockedCaller) return undefined;
    const receipt = { tenantId: scope.tenantId, processId: scope.processId, paymentIntentId: scope.paymentIntentId,
      receiptId: scope.receiptId, accountId: null, pendingCode: null };
    this.receipts.set(key, receipt);
    return receipt;
  }

  async findEvent(input: Observation): Promise<OnlinePaymentMoneyEvent | undefined> {
    const events = [...this.events.values()].filter((event) => event.tenantId === input.tenantId && event.receiptId === input.receiptId);
    const canonical = events.find((event) => event.kind === input.kind && event.providerFactKey === input.providerFactKey);
    const movement = input.providerMovementId && events.find((event) => event.providerMovementId === input.providerMovementId);
    if (canonical && movement && canonical.id !== movement.id) throw new Error("Conflicting provider movement identities.");
    return canonical || movement || undefined;
  }

  async insertObservation(event: Observation): Promise<void> {
    if (event.disputeDebitEventId !== undefined) {
      const debit = this.events.get(event.disputeDebitEventId);
      if (!debit || debit.tenantId !== event.tenantId || debit.receiptId !== event.receiptId ||
        debit.kind !== "dispute_debit" || debit.state !== "posted") {
        throw new Error("Dispute credit requires a posted debit on the same receipt.");
      }
    }
    this.events.set(event.id, structuredClone(event));
  }

  async attachMovementId(event: OnlinePaymentMoneyEvent, movementId: string): Promise<void> {
    this.events.set(event.id, structuredClone({ ...event, providerMovementId: movementId }));
  }

  async fixOrigin(scope: OnlineIngressScope, accountId: string): Promise<void> {
    const key = this.receiptKey(scope);
    const receipt = this.receipts.get(key);
    if (!receipt || receipt.accountId !== null) throw new Error("Could not fix the payment receipt's origin account.");
    this.receipts.set(key, { ...receipt, accountId });
  }

  async markPending(scope: OnlineIngressScope, code: OnlineMoneyPendingCode): Promise<void> {
    const key = this.receiptKey(scope);
    const receipt = this.receipts.get(key);
    if (receipt) this.receipts.set(key, { ...receipt, pendingCode: code });
  }

  async clearIngressPending(scope: OnlineIngressScope): Promise<void> {
    const key = this.receiptKey(scope);
    const receipt = this.receipts.get(key);
    const pending = [...this.events.values()].some((event) =>
      event.tenantId === scope.tenantId && event.receiptId === scope.receiptId &&
      (event.kind === "capture" || event.kind === "dispute_credit") && event.state === "observed");
    if (receipt?.pendingCode && !pending) this.receipts.set(key, { ...receipt, pendingCode: null });
  }

  async makeEffective(event: EffectiveOnlineIngress): Promise<void> {
    if (event.kind === "dispute_credit") {
      const debit = event.disputeDebitEventId && this.events.get(event.disputeDebitEventId);
      if (!debit || debit.tenantId !== event.tenantId || debit.receiptId !== event.receiptId ||
        debit.kind !== "dispute_debit" || debit.state === "observed") throw new Error("Dispute credit requires its effective debit.");
    }
    if (this.events.get(event.id)?.state !== "observed") throw new Error("Provider money event was already effective.");
    this.events.set(event.id, structuredClone(event));
  }

  async listAvailable(scope: OnlineIngressScope, includeAllocated = false): Promise<readonly OnlineMoneyAvailability[]> {
    const spent = new Map<string, number>();
    for (const [id, links] of this.links) {
      const out = this.events.get(id);
      if (out?.tenantId !== scope.tenantId || out.receiptId !== scope.receiptId) continue;
      for (const link of links) spent.set(link.moneyEventId, (spent.get(link.moneyEventId) ?? 0) + link.serviceCents);
    }
    return [...this.events.values()].filter((event): event is PostedOnlineIngress =>
      event.tenantId === scope.tenantId && event.receiptId === scope.receiptId && event.state === "posted" &&
      (event.kind === "capture" || event.kind === "dispute_credit"))
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id))
      .map((event) => ({
        event: structuredClone(event), availableCents: Math.max(0, event.serviceCents - (spent.get(event.id) ?? 0) - (includeAllocated ? 0 : this.appliedToEvent(scope.tenantId, event.id))),
      }));
  }

  listReceiptEvents(tenantId: string, receiptId: string): readonly OnlinePaymentMoneyEvent[] {
    return [...this.events.values()].filter(event => event.tenantId === tenantId && event.receiptId === receiptId);
  }

  reset(): void {
    this.receipts.clear();
    this.events.clear();
    this.links.clear();
  }

  hasEntry(tenantId: string, entryId: string): boolean {
    return [...this.events.values()].some((event) =>
      event.tenantId === tenantId && event.state === "posted" && event.entryId === entryId);
  }

  snapshot(tenantId: string): () => void {
    const receipts = [...this.receipts].filter(([, receipt]) => receipt.tenantId === tenantId);
    const events = [...this.events].filter(([, event]) => event.tenantId === tenantId);
    const links = events.map(([id]) => [id, this.links.get(id)] as const);
    return () => {
      for (const [key, row] of this.receipts) if (row.tenantId === tenantId) this.receipts.delete(key);
      for (const [key, row] of this.events) {
        if (row.tenantId !== tenantId) continue;
        this.events.delete(key);
        this.links.delete(key);
      }
      for (const [id, rows] of links) if (rows) this.links.set(id, rows);
      for (const [key, row] of receipts) this.receipts.set(key, row);
      for (const [key, row] of events) this.events.set(key, row);
    };
  }
}
