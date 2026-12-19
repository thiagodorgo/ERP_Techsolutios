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
    return this.prisma.$transaction(async (tx) => {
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
    }, { isolationLevel: "Serializable" });
  }

  async close(id: string, actorId: string, note: string, now: Date): Promise<ProviderReconciliation | null> {
    return this.prisma.$transaction(async (tx) => {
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
    }, { isolationLevel: "Serializable" });
  }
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
