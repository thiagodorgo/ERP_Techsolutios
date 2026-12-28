import { parseCents } from "./billing/billing.money.js";

export type MonthlyReceiptEvent = {
  readonly id: string;
  readonly occurredAt: Date | null;
  readonly effectiveAt: Date | null;
  readonly serviceCents: bigint | null;
} & (
  | { readonly kind: "capture" | "refund" | "dispute_debit" }
  | { readonly kind: "dispute_credit"; readonly disputeDebitEventId: string }
);

export interface MonthlyOnlineReceipt {
  readonly id: string;
  readonly processId: string;
  readonly appliedServiceCents: bigint;
  readonly isDuplicate: boolean;
  readonly pendingCode: string | null;
  readonly events: readonly MonthlyReceiptEvent[];
  readonly acts: readonly {
    readonly id: string;
    readonly actNumber: number;
    readonly clientActionId: string;
    readonly paidAt: Date | null;
    readonly createdAt: Date | null;
    /** Pátio do lançamento ligado ao ato pelo entry_id. */
    readonly yardId: string | null;
    readonly allocations: readonly { readonly moneyEventId: string; readonly serviceCents: bigint }[];
  }[];
  readonly unlinks: readonly MonthlyOnlineUnlink[];
}

export type MonthlyOnlineUnlink = {
  readonly settlementId: string;
  readonly occurredAt: Date | null;
} & (
  | { readonly reason: "refund"; readonly triggerMoneyEventId: string }
  | { readonly reason: "dispute" }
);

export interface MonthlyCounterSettlement {
  readonly id: string;
  readonly processId: string;
  readonly yardId: string | null;
  readonly paidAt: Date | null;
  readonly amount: string;
  readonly reversal?: { readonly occurredAt: Date | null };
}

export interface MonthlyReceiptInput {
  /** Histórias completas dos recibos selecionados pelo leitor, inclusive fatos fora da competência. */
  readonly onlineReceipts?: readonly MonthlyOnlineReceipt[];
  readonly counterSettlements?: readonly MonthlyCounterSettlement[];
}

export interface MonthlyReceiptContribution {
  readonly processId: string;
  readonly yardId: string;
  readonly at: Date;
  readonly amountCents: bigint;
}

export interface MonthlyReceiptResult {
  readonly totalCents: bigint;
  readonly contributions: readonly MonthlyReceiptContribution[];
  readonly coverage: {
    readonly partial: boolean;
    readonly receiptCount: number;
    readonly counterSettlementCount: number;
  };
}

type Window = { readonly from: Date; readonly toExclusive: Date };
type OnlineAct = MonthlyOnlineReceipt["acts"][number];
type Fact = {
  key: string;
  at: Date;
  id: string;
  after: readonly string[];
} & (
  | { kind: "capture" | "refund" | "dispute_debit" | "dispute_credit"; serviceCents: bigint }
  | { kind: "act"; act: OnlineAct }
  | { kind: "unlink" }
);

const phase: Record<Fact["kind"], number> = {
  capture: 0, refund: 1, dispute_debit: 1, dispute_credit: 2, act: 3, unlink: 4,
};

function inWindow(at: Date, window: Window): boolean {
  const inMonth = at >= window.from && at < window.toExclusive;
  return inMonth;
}

function hasDate(at: Date | null): at is Date {
  return at !== null && Number.isFinite(at.getTime());
}

function collectFacts(receipt: MonthlyOnlineReceipt): Fact[] | undefined {
  const facts: Fact[] = [];
  const refundUnlinks = new Map<string, string>();
  const disputeUnlinks = new Map<number, string>();
  const unlinkByAct = new Map<string, string>();

  for (const unlink of receipt.unlinks) {
    if (!hasDate(unlink.occurredAt)) return;
    const id = unlink.settlementId;
    const key = `unlink:${id}`;
    facts.push({ kind: "unlink", key, id, at: unlink.occurredAt, after: [`act:${id}`] });
    unlinkByAct.set(id, key);
    if (unlink.reason === "refund") refundUnlinks.set(unlink.triggerMoneyEventId, key);
    else disputeUnlinks.set(unlink.occurredAt.getTime(), key);
  }

  const acts = [...receipt.acts].sort((a, b) => a.actNumber - b.actNumber);
  const captureIds = new Set(receipt.events.filter(event => event.kind === "capture").map(event => event.id));

  for (const event of receipt.events) {
    const { id, kind, occurredAt, serviceCents, effectiveAt } = event;
    if (effectiveAt === null) continue;
    if (!hasDate(occurredAt) || serviceCents === null || serviceCents < 0n) return;
    let previous: string | undefined;
    if (kind === "dispute_credit") previous = `event:${event.disputeDebitEventId}`;
    if (kind === "dispute_debit") previous = disputeUnlinks.get(occurredAt.getTime());
    if (kind === "refund") {
      previous = refundUnlinks.get(id);
      if (!previous) {
        // Sem desvinculação, a devolução pode consumir saldo de um ato já emitido no mesmo instante de negócio.
        const appliedAct = acts.filter(act => {
          const held = act.clientActionId.startsWith("held:");
          const appliedAt = held ? act.createdAt : act.paidAt;
          if (appliedAt?.getTime() !== occurredAt.getTime()) return false;
          if (hasDate(act.createdAt) && act.createdAt.getTime() !== effectiveAt.getTime()) {
            return act.createdAt < effectiveAt;
          }
          // O primeiro ato automático financiado por capturas é emitido antes do lote de ajuste.
          return !held && act.actNumber === 1 && act.allocations.every(row => captureIds.has(row.moneyEventId));
        }).at(-1);
        if (appliedAct) previous = `act:${appliedAct.id}`;
      }
    }
    facts.push({ kind, key: `event:${id}`, id, at: occurredAt, serviceCents, after: previous ? [previous] : [] });
  }

  let previousActId: string | undefined;
  for (const act of acts) {
    const appliedAt = act.clientActionId.startsWith("held:") ? act.createdAt : act.paidAt;
    if (!hasDate(appliedAt)) return;
    const after = act.allocations.map(row => `event:${row.moneyEventId}`);
    if (previousActId !== undefined) after.push(unlinkByAct.get(previousActId) ?? `act:${previousActId}`);
    facts.push({ kind: "act", key: `act:${act.id}`, id: act.id, at: appliedAt, after, act });
    previousActId = act.id;
  }
  return facts;
}

function orderReceiptFacts(facts: Fact[]): Fact[] | undefined {
  const byKey = new Map(facts.map(fact => [fact.key, fact]));
  if (byKey.size !== facts.length) return;

  const ordered: Fact[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  // Datas diferentes mantêm a cronologia. No empate, os vínculos persistidos precedem o desempate estável.
  function visit(fact: Fact): boolean {
    if (visited.has(fact.key)) return true;
    if (visiting.has(fact.key)) return false;
    visiting.add(fact.key);
    for (const key of fact.after) {
      const previous = byKey.get(key);
      if (!previous || previous.at > fact.at) return false;
      if (previous.at.getTime() === fact.at.getTime() && !visit(previous)) return false;
    }
    visiting.delete(fact.key);
    visited.add(fact.key);
    ordered.push(fact);
    return true;
  }

  facts.sort((a, b) => a.at.getTime() - b.at.getTime() || phase[a.kind] - phase[b.kind] || a.id.localeCompare(b.id));
  return facts.every(visit) ? ordered : undefined;
}

function replayReceipt(receipt: MonthlyOnlineReceipt): MonthlyReceiptContribution[] | undefined {
  const facts = collectFacts(receipt);
  const ordered = facts && orderReceiptFacts(facts);
  if (!ordered) return;

  const rows: MonthlyReceiptContribution[] = [];
  let heldCents = 0n;
  let appliedCents = 0n;
  let currentAct: OnlineAct | undefined;
  for (const fact of ordered) {
    if (fact.kind === "act") {
      const { act, at } = fact;
      const { allocations } = act;
      const amountCents = allocations.reduce((sum, row) => sum + row.serviceCents, 0n);
      if (!act.yardId || allocations.some(row => row.serviceCents <= 0n) ||
          amountCents <= 0n || amountCents > heldCents || appliedCents > 0n) return;
      currentAct = act;
      heldCents -= amountCents;
      appliedCents += amountCents;
      rows.push({ processId: receipt.processId, yardId: act.yardId, at, amountCents });
    } else if (fact.kind === "unlink") {
      if (!currentAct?.yardId || currentAct.id !== fact.id) return;
      const unlinkedCents = -appliedCents;
      heldCents += appliedCents;
      appliedCents = 0n;
      rows.push({ processId: receipt.processId, yardId: currentAct.yardId, at: fact.at, amountCents: unlinkedCents });
      currentAct = undefined;
    } else if (fact.kind === "capture" || fact.kind === "dispute_credit") {
      heldCents += fact.serviceCents;
    } else {
      const { serviceCents } = fact;
      if (serviceCents > heldCents + appliedCents) return;
      const beyondHeld = serviceCents > heldCents ? serviceCents - heldCents : 0n;
      appliedCents -= beyondHeld;
      heldCents -= serviceCents - beyondHeld;
      if (beyondHeld > 0n) {
        if (!currentAct?.yardId) return;
        rows.push({ processId: receipt.processId, yardId: currentAct.yardId, at: fact.at, amountCents: -beyondHeld });
      }
    }
  }

  if (appliedCents !== receipt.appliedServiceCents || (receipt.isDuplicate && rows.length > 0)) return;
  return rows;
}

export function calculateMonthlyReceipts(
  input: MonthlyReceiptInput,
  window: Window,
  yardId?: string,
): MonthlyReceiptResult {
  const contributions: MonthlyReceiptContribution[] = [];
  let receiptCount = 0;
  let counterSettlementCount = 0;

  function include(row: MonthlyReceiptContribution): void {
    if (row.amountCents !== 0n && (yardId === undefined || row.yardId === yardId) && inWindow(row.at, window)) {
      contributions.push(row);
    }
  }

  for (const receipt of input.onlineReceipts ?? []) {
    const rows = replayReceipt(receipt);
    const pendingInMonth = receipt.pendingCode !== null && receipt.events.some(event =>
      event.effectiveAt === null && (!hasDate(event.occurredAt) || inWindow(event.occurredAt, window)));
    if (!rows || pendingInMonth) receiptCount++;
    rows?.forEach(include);
  }

  for (const settlement of input.counterSettlements ?? []) {
    const { processId, yardId: settlementYardId, paidAt, reversal } = settlement;
    if (yardId !== undefined && settlementYardId !== null && settlementYardId !== yardId) continue;
    if (!settlementYardId || !hasDate(paidAt) || (reversal && !hasDate(reversal.occurredAt))) {
      counterSettlementCount++;
      continue;
    }
    const amountCents = parseCents(settlement.amount);
    include({ processId, yardId: settlementYardId, at: paidAt, amountCents });
    if (reversal?.occurredAt) {
      include({ processId, yardId: settlementYardId, at: reversal.occurredAt, amountCents: -amountCents });
    }
  }

  return {
    totalCents: contributions.reduce((sum, row) => sum + row.amountCents, 0n),
    contributions,
    coverage: { partial: receiptCount > 0 || counterSettlementCount > 0, receiptCount, counterSettlementCount },
  };
}
