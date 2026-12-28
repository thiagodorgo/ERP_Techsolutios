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
    readonly receiptIssues?: readonly { receiptId: string; reason: "ordem_dos_fatos_indeterminada" }[];
  };
}

type Window = { readonly from: Date; readonly toExclusive: Date };
type OnlineAct = MonthlyOnlineReceipt["acts"][number];
type Fact = {
  key: string;
  at: Date;
  id: string;
  after: readonly string[];
  recordedAt?: number;
} & (
  | { kind: "capture" | "refund" | "dispute_debit" | "dispute_credit"; serviceCents: bigint }
  | { kind: "act"; act: OnlineAct }
  | { kind: "unlink" }
);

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
  const disputeUnlinks = new Map<number, string[]>();
  const unlinkByAct = new Map<string, string>();

  for (const unlink of receipt.unlinks) {
    if (!hasDate(unlink.occurredAt)) return;
    const id = unlink.settlementId;
    const key = `unlink:${id}`;
    facts.push({ kind: "unlink", key, id, at: unlink.occurredAt, after: [`act:${id}`] });
    unlinkByAct.set(id, key);
    if (unlink.reason === "refund") refundUnlinks.set(unlink.triggerMoneyEventId, key);
    else {
      const time = unlink.occurredAt.getTime();
      const related = disputeUnlinks.get(time) ?? [];
      related.push(key);
      disputeUnlinks.set(time, related);
    }
  }

  const acts = [...receipt.acts].sort((a, b) => a.actNumber - b.actNumber);

  for (const event of receipt.events) {
    const { id, kind, occurredAt, serviceCents, effectiveAt } = event;
    if (effectiveAt === null) continue;
    if (!hasDate(occurredAt) || serviceCents === null || serviceCents < 0n) return;
    let previous: string | undefined;
    if (kind === "dispute_credit") previous = `event:${event.disputeDebitEventId}`;
    // O gravador só admite uma disputa por recibo. A abertura desse vínculo antecede seu débito simultâneo.
    if (kind === "dispute_debit") {
      const related = disputeUnlinks.get(occurredAt.getTime());
      if (related?.length === 1) [previous] = related;
    }
    if (kind === "refund") previous = refundUnlinks.get(id);
    facts.push({
      kind, key: `event:${id}`, id, at: occurredAt, serviceCents, after: previous ? [previous] : [],
      recordedAt: effectiveAt.getTime(),
    });
  }

  let previousActId: string | undefined;
  for (const act of acts) {
    const appliedAt = act.clientActionId.startsWith("held:") ? act.createdAt : act.paidAt;
    if (!hasDate(appliedAt)) return;
    const after = act.allocations.map(row => `event:${row.moneyEventId}`);
    if (previousActId !== undefined) after.push(unlinkByAct.get(previousActId) ?? `act:${previousActId}`);
    facts.push({
      kind: "act", key: `act:${act.id}`, id: act.id, at: appliedAt, after, act,
      recordedAt: hasDate(act.createdAt) ? act.createdAt.getTime() : undefined,
    });
    previousActId = act.id;
  }
  return facts;
}

type ReplayState = {
  heldCents: bigint;
  appliedCents: bigint;
  currentAct?: OnlineAct;
  rows: MonthlyReceiptContribution[];
};

function applyFact(state: ReplayState, fact: Fact, processId: string): ReplayState | undefined {
  let { heldCents, appliedCents, currentAct, rows } = state;

  function post(yardId: string, amountCents: bigint): void {
    if (amountCents !== 0n) rows = [...rows, { processId, yardId, at: fact.at, amountCents }];
  }

  if (fact.kind === "act") {
    const { act } = fact;
    const { allocations } = act;
    const amountCents = allocations.reduce((sum, row) => sum + row.serviceCents, 0n);
    if (!act.yardId || allocations.some(row => row.serviceCents <= 0n) || amountCents <= 0n) return;
    // As alocações confirmam o valor integral. O saldo só valida a possibilidade desta ordem.
    if (amountCents > heldCents || appliedCents > 0n) return;
    currentAct = act;
    heldCents -= amountCents;
    appliedCents = amountCents;
    post(act.yardId, amountCents);
  } else if (fact.kind === "unlink") {
    if (!currentAct?.yardId || currentAct.id !== fact.id) return;
    const unlinkedCents = -appliedCents;
    heldCents += appliedCents;
    appliedCents = 0n;
    post(currentAct.yardId, unlinkedCents);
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
      post(currentAct.yardId, -beyondHeld);
    }
  }
  return { heldCents, appliedCents, currentAct, rows };
}

function replayKey(state: ReplayState): string {
  const movements = state.rows.map(row => JSON.stringify([row.at.getTime(), row.yardId, String(row.amountCents)]));
  return JSON.stringify([String(state.heldCents), String(state.appliedCents), state.currentAct?.id, movements.sort()]);
}

type ReceiptReplay = { rows?: MonthlyReceiptContribution[]; issue?: "ordem_dos_fatos_indeterminada" };

function replayReceipt(receipt: MonthlyOnlineReceipt): ReceiptReplay {
  const facts = collectFacts(receipt);
  if (!facts) return {};

  const result = replayFacts(receipt, facts, fact => fact.at.getTime());
  if (result.rows) return result;

  const refund = facts.find(fact => fact.kind === "refund");
  const settlement = facts.find(fact => fact.kind === "act");
  // Uma única baixa e uma única devolução permitem provar que a saída consumiu só o retido.
  // Os demais históricos continuam sujeitos à reconstrução original.
  if (!refund || !settlement || refund.recordedAt === undefined || settlement.at >= refund.at) return result;
  // Um empate com a captura pode esgotar os estados antes de chegar aos demais ingressos.
  // Só reavaliamos essa ambiguidade se a sequência de efetivação abaixo provar o saldo.
  if (result.issue && !facts.some(fact =>
    fact.kind === "capture" && fact.at.getTime() === refund.at.getTime())) return result;
  const allocatedCents = settlement.act.allocations.reduce((sum, row) => sum + row.serviceCents, 0n);
  if (allocatedCents !== receipt.appliedServiceCents) return result;

  const refundedAt = refund.recordedAt;
  if (!facts.every(fact => fact === refund ||
    ((fact === settlement || fact.kind === "capture") &&
      fact.recordedAt !== undefined && fact.recordedAt < refundedAt))) return result;

  // A devolução foi efetivada com os ingressos já registrados, ainda que o provedor
  // informe uma data de negócio anterior para a saída. Só a ordem do saldo muda.
  const through = facts.reduce((last, fact) => Math.max(last, fact.at.getTime()), refund.at.getTime());
  if (through === refund.at.getTime()) return result;
  return replayFacts(receipt, facts, fact => fact === refund ? through : fact.at.getTime());
}

function replayFacts(
  receipt: MonthlyOnlineReceipt,
  facts: Fact[],
  balanceTime: (fact: Fact) => number,
): ReceiptReplay {
  const timeByKey = new Map(facts.map(fact => [fact.key, balanceTime(fact)]));
  if (timeByKey.size !== facts.length) return {};

  const byTime = new Map<number, Fact[]>();
  for (const fact of facts) {
    const time = balanceTime(fact);
    if (fact.after.some(key => !timeByKey.has(key) || timeByKey.get(key)! > time)) return {};
    const group = byTime.get(time) ?? [];
    group.push(fact);
    byTime.set(time, group);
  }

  let states: ReplayState[] = [{ heldCents: 0n, appliedCents: 0n, rows: [] }];
  for (const time of [...byTime.keys()].sort((a, b) => a - b)) {
    const group = byTime.get(time)!;
    if (group.length === 1) {
      states = states.flatMap(state => {
        const next = applyFact(state, group[0]!, receipt.processId);
        return next ? [next] : [];
      });
      if (!states.length) return {};
      continue;
    }

    group.sort((a, b) => a.key.localeCompare(b.key));
    const candidates = states.map(state => ({ state, remaining: group }));
    const seen = new Set<string>();
    const finished: ReplayState[] = [];
    let branches = 0;
    while (candidates.length > 0) {
      const { state, remaining } = candidates.pop()!;
      const key = JSON.stringify([remaining.map(fact => fact.key), replayKey(state)]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!remaining.length) {
        finished.push(state);
        continue;
      }
      // O instante de gravação também é evidência quando distingue dois fatos da mesma competência.
      const ready = remaining.filter(fact => !remaining.some(previous =>
        fact.after.includes(previous.key) ||
        (previous.recordedAt !== undefined && fact.recordedAt !== undefined && previous.recordedAt < fact.recordedAt)));
      // Entradas comutam entre si, assim como saídas de um ato que já está sem saldo retido.
      const inflow = (fact: Fact) => fact.kind === "capture" || fact.kind === "dispute_credit";
      const onlyInflows = remaining.every(inflow);
      const onlyOutflows = remaining.every(fact => fact.kind === "refund" || fact.kind === "dispute_debit");
      const independentOutflows = onlyOutflows && state.heldCents === 0n;
      const choices = onlyInflows || independentOutflows ? ready.slice(0, 1) : ready;
      // Limita apenas a busca especulativa; uma sequência comprovada pode ter qualquer tamanho.
      branches += Math.max(0, choices.length - 1);
      if (branches > 4096) return { issue: "ordem_dos_fatos_indeterminada" };
      for (const fact of choices.reverse()) {
        const next = applyFact(state, fact, receipt.processId);
        if (next) candidates.push({ state: next, remaining: remaining.filter(other => other !== fact) });
      }
    }
    if (!finished.length) return { issue: "ordem_dos_fatos_indeterminada" };
    states = finished;
  }

  const closed = states.filter(state => state.appliedCents === receipt.appliedServiceCents &&
    (!receipt.isDuplicate || state.rows.length === 0));
  if (!closed.length) return {};
  if (new Set(closed.map(replayKey)).size > 1) return { issue: "ordem_dos_fatos_indeterminada" };
  return { rows: closed[0]!.rows };
}

export function calculateMonthlyReceipts(
  input: MonthlyReceiptInput,
  window: Window,
  yardId?: string,
): MonthlyReceiptResult {
  const contributions: MonthlyReceiptContribution[] = [];
  let receiptCount = 0;
  let counterSettlementCount = 0;
  const receiptIssues: { receiptId: string; reason: NonNullable<ReceiptReplay["issue"]> }[] = [];

  function include(row: MonthlyReceiptContribution): void {
    if (row.amountCents !== 0n && (yardId === undefined || row.yardId === yardId) && inWindow(row.at, window)) {
      contributions.push(row);
    }
  }

  for (const receipt of input.onlineReceipts ?? []) {
    const { rows, issue } = replayReceipt(receipt);
    if (issue) receiptIssues.push({ receiptId: receipt.id, reason: issue });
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
    coverage: {
      partial: receiptCount > 0 || counterSettlementCount > 0,
      receiptCount,
      counterSettlementCount,
      ...(receiptIssues.length > 0 ? { receiptIssues } : {}),
    },
  };
}
