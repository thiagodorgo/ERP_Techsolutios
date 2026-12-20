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
  reason: "provider_fee_missing" | "provider_fee_mismatch";
  status: "OPEN" | "CLOSED";
  openedAt: Date;
  closedAt: Date | null;
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: Date;
}>;

export type OpenProviderReconciliation = Omit<ProviderReconciliation, "id" | "status" | "openedAt" | "closedAt" | "decidedBy" | "decisionNote" | "createdAt">;

export interface ProviderReconciliationRepository {
  list(): Promise<readonly ProviderReconciliation[]>;
  get(id: string): Promise<ProviderReconciliation | null>;
  openOrUpdate(input: OpenProviderReconciliation, now: Date): Promise<ProviderReconciliation>;
  close(id: string, actorId: string, note: string, now: Date): Promise<ProviderReconciliation | null>;
}

export class InMemoryProviderReconciliationRepository implements ProviderReconciliationRepository {
  readonly #rows = new Map<string, ProviderReconciliation>();
  readonly #byLedger = new Map<string, string>();

  async list(): Promise<readonly ProviderReconciliation[]> {
    return [...this.#rows.values()].sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime());
  }

  async get(id: string): Promise<ProviderReconciliation | null> {
    return this.#rows.get(id) ?? null;
  }

  async openOrUpdate(input: OpenProviderReconciliation, now: Date): Promise<ProviderReconciliation> {
    const currentId = this.#byLedger.get(input.ledgerId);
    const current = currentId ? this.#rows.get(currentId) : undefined;
    if (current?.status === "CLOSED") return current;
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
