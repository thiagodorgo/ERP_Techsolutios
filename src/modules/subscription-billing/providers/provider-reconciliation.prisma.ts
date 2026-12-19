import type { Prisma, PrismaClient } from "@prisma/client";

import type {
  OpenProviderReconciliation,
  ProviderReconciliation,
  ProviderReconciliationRepository,
} from "./provider-reconciliation.repository.js";

export class PrismaProviderReconciliationRepository implements ProviderReconciliationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async list(): Promise<readonly ProviderReconciliation[]> {
    return (await this.prisma.billingProviderReconciliation.findMany({ orderBy: [{ opened_at: "desc" }, { id: "asc" }] })).map(mapRow);
  }

  async get(id: string): Promise<ProviderReconciliation | null> {
    const row = await this.prisma.billingProviderReconciliation.findUnique({ where: { id } });
    return row ? mapRow(row) : null;
  }

  async openOrUpdate(input: OpenProviderReconciliation, now: Date): Promise<ProviderReconciliation> {
    return retryOnSerializationFailure(() => this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM billing_provider_reconciliations WHERE ledger_id = ${input.ledgerId}::uuid FOR UPDATE
      `;
      if (locked[0]) {
        const row = locked[0].status === "OPEN"
          ? await tx.billingProviderReconciliation.update({
              where: { id: locked[0].id },
              data: { actual_provider_fee_cents: input.actualProviderFeeCents, difference_cents: input.differenceCents, reason: input.reason },
            })
          : await tx.billingProviderReconciliation.findUniqueOrThrow({ where: { id: locked[0].id } });
        return mapRow(row);
      }
      return mapRow(await tx.billingProviderReconciliation.create({ data: {
        ledger_id: input.ledgerId,
        provider: input.provider,
        tenant_id: input.tenantId,
        yard_id: input.yardId,
        intent_id: input.intentId,
        expected_provider_fee_cents: input.expectedProviderFeeCents,
        actual_provider_fee_cents: input.actualProviderFeeCents,
        difference_cents: input.differenceCents,
        reason: input.reason,
        opened_at: now,
      } }));
    }, { isolationLevel: "Serializable" }));
  }

  async close(id: string, actorId: string, note: string, now: Date): Promise<ProviderReconciliation | null> {
    return retryOnSerializationFailure(() => this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM billing_provider_reconciliations WHERE id = ${id}::uuid FOR UPDATE
      `;
      if (!locked[0]) return null;
      if (locked[0].status !== "OPEN") throw Object.assign(new Error("The reconciliation is already closed."), { code: "reconciliation_already_closed" });
      await tx.billingProviderReconciliationDecision.create({ data: { reconciliation_id: id, actor_id: actorId, note, decided_at: now } });
      return mapRow(await tx.billingProviderReconciliation.update({
        where: { id },
        data: { status: "CLOSED", closed_at: now, decided_by: actorId, decision_note: note },
      }));
    }, { isolationLevel: "Serializable" }));
  }
}

// Sob SERIALIZABLE, dois avisos simultâneos do mesmo ledger disputam a mesma linha: o que espera o
// `FOR UPDATE` recebe 40001 quando o outro grava e confirma. O Postgres manda repetir a transação inteira;
// a repetição relê a linha já gravada e cai no ramo de atualização (ou de leitura, se fechada). Só as
// falhas que o tempo resolve repetem; qualquer outro erro sobe na primeira vez.
const SERIALIZATION_RETRY_LIMIT = 5;
const SERIALIZATION_CODES: ReadonlySet<string> = new Set(["P2034", "40001", "40P01"]);

async function retryOnSerializationFailure<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= SERIALIZATION_RETRY_LIMIT || !isSerializationFailure(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5 * attempt + Math.floor(Math.random() * 10)));
    }
  }
}

// Com o adaptador de driver, o código do Postgres chega aninhado (`P2010` →
// `meta.driverAdapterError.cause.originalCode = "40001"`, `kind = "TransactionWriteConflict"`); sem ele,
// como `P2034`. A busca olha só campos estruturados, nunca a mensagem.
function isSerializationFailure(error: unknown, depth = 0): boolean {
  if (depth > 6 || typeof error !== "object" || error === null) return false;
  const record = error as Record<string, unknown>;
  for (const key of ["code", "originalCode"]) {
    const value = record[key];
    if (typeof value === "string" && SERIALIZATION_CODES.has(value)) return true;
  }
  if (record.kind === "TransactionWriteConflict") return true;
  return ["meta", "driverAdapterError", "cause"].some((key) => isSerializationFailure(record[key], depth + 1));
}

type Row = Prisma.BillingProviderReconciliationGetPayload<Record<string, never>>;

function mapRow(row: Row): ProviderReconciliation {
  return {
    id: row.id,
    ledgerId: row.ledger_id,
    provider: "stripe",
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    intentId: row.intent_id,
    expectedProviderFeeCents: row.expected_provider_fee_cents,
    actualProviderFeeCents: row.actual_provider_fee_cents,
    differenceCents: row.difference_cents,
    reason: row.reason as ProviderReconciliation["reason"],
    status: row.status as ProviderReconciliation["status"],
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    decidedBy: row.decided_by,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
  };
}
