export type FeeComponent = Readonly<{
  moneyEventId: string;
  factKey: string;
  grossCents: number;
  occurredAt: string;
  allocatedCents: number;
  fee?: { movementId: string; cents: number };
}>;

export type FeeBasis = Readonly<{
  settlementId: string;
  providerIntentId: string;
  providerChargeId: string;
  platformMarginCents: number;
  publicPrincipalId?: string;
  facts: readonly FeeComponent[];
  conflicts: readonly { reason: string; settlementId: string; facts: readonly FeeComponent[] }[];
}>;

export type FeeProjection = Readonly<{
  tenantId: string;
  yardId: string;
  intentId: string;
  ledgerId: string;
  expectedProviderFeeCents: number;
  basis: Omit<FeeBasis, "conflicts">;
}>;

export type ProviderReconciliation = Readonly<{
  id: string;
  ledgerId: string;
  provider: "stripe";
  tenantId: string;
  yardId: string;
  intentId: string;
  expectedProviderFeeCents: number;
  actualProviderFeeCents: number | null;
  differenceCents: number | null;
  reason: "provider_fee_missing" | "provider_fee_mismatch" | "provider_fee_matched";
  feeBasis?: FeeBasis | null;
  legacyConflicts?: FeeBasis["conflicts"];
  platformAdjustmentCents?: number | null;
  platformPositionCents?: number | null;
  status: "OPEN" | "CLOSED";
  openedAt: Date;
  closedAt: Date | null;
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: Date;
}>;

export type OpenProviderReconciliation = Omit<ProviderReconciliation, "id" | "status" | "openedAt" | "closedAt" | "decidedBy" | "decisionNote" | "createdAt">;

export type ProviderReconciliationFilters = Readonly<{
  tenantId?: string;
  status?: ProviderReconciliation["status"];
}>;

export interface ProviderReconciliationRepository {
  projectFee?(input: FeeProjection, now: Date): Promise<ProviderReconciliation>;
  list(filters?: ProviderReconciliationFilters): Promise<readonly ProviderReconciliation[]>;
  get(id: string): Promise<ProviderReconciliation | null>;
  openOrUpdate(input: OpenProviderReconciliation, now: Date): Promise<ProviderReconciliation>;
  close(id: string, actorId: string, note: string, now: Date): Promise<ProviderReconciliation | null>;
}

export class InMemoryProviderReconciliationRepository implements ProviderReconciliationRepository {
  readonly #rows = new Map<string, ProviderReconciliation>();
  readonly #byLedger = new Map<string, string>();

  async list({ tenantId, status }: ProviderReconciliationFilters = {}): Promise<readonly ProviderReconciliation[]> {
    return [...this.#rows.values()]
      .filter((row) =>
        (tenantId === undefined || row.tenantId === tenantId) &&
        (status === undefined || row.status === status))
      .sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime());
  }

  async get(id: string): Promise<ProviderReconciliation | null> {
    return this.#rows.get(id) ?? null;
  }

  async projectFee(input: FeeProjection, now: Date): Promise<ProviderReconciliation> {
    const id = this.#byLedger.get(input.ledgerId);
    const current = id && this.#rows.get(id);
    const next = mergeFee(input, current || undefined);
    const row: ProviderReconciliation = current ? { ...current, ...next } : {
      ...next, id: crypto.randomUUID(), status: "OPEN", openedAt: now, closedAt: null,
      decidedBy: null, decisionNote: null, createdAt: now,
    };
    this.#rows.set(row.id, row);
    this.#byLedger.set(row.ledgerId, row.id);
    return row;
  }

  async openOrUpdate(input: OpenProviderReconciliation, now: Date): Promise<ProviderReconciliation> {
    const currentId = this.#byLedger.get(input.ledgerId);
    const current = currentId ? this.#rows.get(currentId) : undefined;
    if (current?.status === "CLOSED" || current?.feeBasis) return current;
    const row: ProviderReconciliation = current
      ? { ...current, actualProviderFeeCents: input.actualProviderFeeCents, differenceCents: input.differenceCents, reason: input.reason }
      : { ...input, id: crypto.randomUUID(), status: "OPEN", openedAt: now, closedAt: null, decidedBy: null, decisionNote: null, createdAt: now };
    this.#rows.set(row.id, row);
    this.#byLedger.set(row.ledgerId, row.id);
    return row;
  }

  async close(id: string, actorId: string, note: string, now: Date): Promise<ProviderReconciliation | null> {
    const row = this.#rows.get(id);
    if (!row) return null;
    if (row.status !== "OPEN") throw Object.assign(new Error("The reconciliation is already closed."), { code: "reconciliation_already_closed" });
    const closed: ProviderReconciliation = { ...row, status: "CLOSED", closedAt: now, decidedBy: actorId, decisionNote: note };
    this.#rows.set(id, closed);
    return closed;
  }
}

function sameFacts(a: FeeBasis, b: FeeProjection["basis"]) {
  return a.providerChargeId === b.providerChargeId && a.providerIntentId === b.providerIntentId &&
    a.platformMarginCents === b.platformMarginCents && a.publicPrincipalId === b.publicPrincipalId && a.facts.length === b.facts.length &&
    a.facts.every((fact, index) => {
      const next = b.facts[index];
      return fact.moneyEventId === next.moneyEventId && fact.factKey === next.factKey &&
        fact.grossCents === next.grossCents && fact.occurredAt === next.occurredAt && fact.allocatedCents === next.allocatedCents;
    });
}

export function mergeFee(input: FeeProjection, current?: ProviderReconciliation): OpenProviderReconciliation {
  const { basis, expectedProviderFeeCents, ...scope } = input;
  if (current && (current.tenantId !== scope.tenantId || current.yardId !== scope.yardId ||
      current.intentId !== scope.intentId || current.ledgerId !== scope.ledgerId ||
      current.expectedProviderFeeCents !== expectedProviderFeeCents)) {
    throw new Error("The fee projection does not match the persisted ledger.");
  }
  const previous = current?.feeBasis;
  const conflicts = [...(previous?.conflicts ?? current?.legacyConflicts ?? [])];
  const conflict = (reason: string) => {
    const evidence = { reason, settlementId: basis.settlementId, facts: basis.facts };
    if (!conflicts.some(item => item.reason === reason && item.settlementId === basis.settlementId &&
        item.facts.length === basis.facts.length && item.facts.every((fact, index) => {
          const other = basis.facts[index];
          return fact.moneyEventId === other.moneyEventId && fact.factKey === other.factKey &&
            fact.occurredAt === other.occurredAt && fact.grossCents === other.grossCents &&
            fact.allocatedCents === other.allocatedCents && fact.fee?.movementId === other.fee?.movementId &&
            fact.fee?.cents === other.fee?.cents;
        }))) conflicts.push(evidence);
  };
  const compatible = !previous || sameFacts(previous, basis);
  if (!compatible) conflict("incompatible_basis");
  const source = previous ?? basis;
  const movements = new Map<string, number>();
  for (const { fee } of source.facts) {
    if (fee && previous) movements.set(fee.movementId, fee.cents);
  }
  const facts = source.facts.map((fact, index) => {
    const existing = previous?.facts[index].fee;
    const incoming = compatible ? basis.facts[index].fee : undefined;
    if (!incoming) return fact;
    if (!incoming.movementId.startsWith("txn_") || !Number.isSafeInteger(incoming.cents) || incoming.cents < 0) {
      throw new Error("Invalid Stripe fee evidence.");
    }
    const known = movements.get(incoming.movementId);
    if ((existing && (existing.movementId !== incoming.movementId || existing.cents !== incoming.cents)) ||
        (known !== undefined && known !== incoming.cents)) {
      conflict("conflicting_fee");
      if (existing) return fact;
      return { ...fact, fee: undefined };
    }
    movements.set(incoming.movementId, incoming.cents);
    return { ...fact, fee: incoming };
  });
  const actualProviderFeeCents = facts.length && facts.every(fact => fact.fee)
    ? [...movements.values()].reduce((sum, cents) => sum + cents, 0) : null;
  if (current && !previous && current.actualProviderFeeCents !== null && current.actualProviderFeeCents !== actualProviderFeeCents) {
    if (actualProviderFeeCents !== null) conflict("legacy_fee_mismatch");
    return { ...current, feeBasis: null, legacyConflicts: conflicts };
  }
  const differenceCents = actualProviderFeeCents === null ? null : actualProviderFeeCents - expectedProviderFeeCents;
  const platformAdjustmentCents = actualProviderFeeCents === null ? null : expectedProviderFeeCents - actualProviderFeeCents;
  return {
    ...scope, provider: "stripe", expectedProviderFeeCents, actualProviderFeeCents, differenceCents, platformAdjustmentCents,
    platformPositionCents: platformAdjustmentCents === null ? null : source.platformMarginCents + platformAdjustmentCents,
    reason: differenceCents === null ? "provider_fee_missing" : differenceCents === 0 ? "provider_fee_matched" : "provider_fee_mismatch",
    feeBasis: { ...source, facts, conflicts },
  };
}
