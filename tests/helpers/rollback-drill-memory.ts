import type { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;
export type DrillFacts = { readonly custody: Row[]; readonly payments: Row[]; readonly fiscal: Row[]; readonly dispatches: Row[] };

/** Banco mínimo em memória, só com as tabelas que o percurso da volta usa. Prova a ordem e as recusas do
 * percurso sem PostgreSQL; RLS, chaves e travas são provadas pela suíte `-db`. */
export function createRollbackDrillMemory(tenantId: string, batchId: string, facts: DrillFacts, reconciledAt?: Date) {
  const batch: Row = { id: batchId, tenant_id: tenantId, state: "planned", dry_run: false, transformer_version: "v2" };
  const events: Row[] = [];
  const archive: Row[] = [];
  const reconciliations: Row[] = [];
  Object.defineProperty(batch, "reconciliation_results", { get: () => reconciliations });
  let state: Row | undefined;
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (value !== null && typeof value === "object" && "not" in value) return row[key] !== value.not;
    if (value !== null && typeof value === "object" && "in" in value) return value.in.includes(row[key]);
    return row[key] === value;
  });
  const since = (rows: Row[], field: string) => async ({ where }: Row) =>
    rows.filter((row) => row.tenant_id === where.tenant_id && row[field] >= where[field].gte);
  const orThrow = (row: Row | undefined) => {
    if (!row) throw new Error("memory_row_missing");
    return row;
  };
  const tx = {
    async $executeRaw() { return 1; },
    async $queryRaw(query: TemplateStringsArray | { sql: string }) {
      const sql = "sql" in query ? query.sql : query.join("?");
      if (sql.includes("legacy_cutover_admissions")) return [{ active: 0n }];
      if (sql.includes("legacy_cutover_states")) return state ? [{ ...state, observed_at: new Date() }] : [];
      return [];
    },
    legacyImportBatch: {
      async findFirst({ where }: Row) { return matches(batch, where) ? batch : null; },
      async findFirstOrThrow({ where }: Row) { return orThrow(matches(batch, where) ? batch : undefined); },
      async updateMany({ where, data }: Row) {
        if (!matches(batch, where)) return { count: 0 };
        Object.assign(batch, data);
        return { count: 1 };
      },
    },
    legacyCutoverState: {
      async create({ data }: Row) { state = { prepared_at: new Date(), ...data }; return state; },
      async findFirstOrThrow({ where }: Row) { return orThrow(state && matches(state, where) ? state : undefined); },
      async updateMany({ where, data }: Row) {
        if (!state || !matches(state, where)) return { count: 0 };
        const { policy_version: version, ...rest } = data;
        Object.assign(state, rest, { policy_version: typeof version === "object" ? state.policy_version + version.increment : version });
        return { count: 1 };
      },
    },
    legacyCutoverEvent: {
      async findMany({ where }: Row) { return events.filter((row) => matches(row, where)); },
      async create({ data }: Row) { events.push(data); return data; },
      async createMany({ data }: Row) { events.push(...data); return { count: data.length }; },
    },
    legacyReconciliationResult: {
      async findFirst({ where }: Row) { return reconciliations.find((row) => matches(row, where)) ?? null; },
      async findMany({ where }: Row) { return reconciliations.filter((row) => matches(row, where)); },
      async upsert({ where, create }: Row) {
        const existing = reconciliations.find((row) => matches(row, Object.values(where)[0] as Row));
        if (existing) return existing;
        const row = { ...create, updated_at: reconciledAt ?? new Date() };
        reconciliations.push(row);
        return row;
      },
    },
    historicalRecord: {
      async createMany({ data }: Row) { archive.push(...data); return { count: data.length }; },
      async findMany({ where }: Row) { return archive.filter((row) => matches(row, where)); },
    },
    legacyImportIssue: { async findMany() { return []; } },
    custodyEvent: { findMany: since(facts.custody, "occurred_at") },
    impoundPaymentReceipt: { findMany: since(facts.payments, "provider_paid_at") },
    fiscalDocument: { findMany: since(facts.fiscal, "confirmed_at") },
    impoundOutboxEvent: { async findMany() { return facts.dispatches; } },
    auditLog: { async create({ data }: Row) { return data; } },
  };
  return {
    async $transaction(run: (executor: typeof tx) => unknown) { return run(tx); },
  } as unknown as PrismaClient;
}
