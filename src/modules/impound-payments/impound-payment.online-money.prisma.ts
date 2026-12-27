import { Prisma } from "@prisma/client";

import type {
  EffectiveOnlineIngress, OnlineIngressAccount, OnlineIngressScope, OnlineIngressStore,
  OnlineMoneyAvailability, OnlineMoneyPendingCode, OnlineMoneyReceipt, OnlineMoneyLink,
} from "./impound-payment.online-money.js";
import type { OnlinePaymentMoneyEvent } from "./impound-payment.types.js";

type MoneyRow = Prisma.ImpoundPaymentMoneyEventGetPayload<Record<never, never>>;

export function mapMoneyEvent(row: MoneyRow): OnlinePaymentMoneyEvent {
  if (row.kind !== "capture" && row.kind !== "dispute_credit" && row.kind !== "refund" && row.kind !== "dispute_debit") {
    throw new Error("Unknown provider money event kind.");
  }
  const identity = {
    id: row.id, tenantId: row.tenant_id, receiptId: row.receipt_id, kind: row.kind,
    providerFactKey: row.provider_fact_key, grossCents: Number(row.gross_cents), occurredAt: row.occurred_at,
    ...(row.provider_movement_id === null ? {} : { providerMovementId: row.provider_movement_id }),
    ...(row.dispute_debit_event_id === null ? {} : { disputeDebitEventId: row.dispute_debit_event_id }),
  } as const;
  if (row.effective_at === null) return { ...identity, state: "observed" };
  if (row.account_id === null || row.service_cents === null) throw new Error("Incomplete effective provider money event.");
  const effective = { ...identity, accountId: row.account_id, effectiveAt: row.effective_at };
  if (row.entry_id === null && row.service_cents === 0n) return { ...effective, state: "effective", serviceCents: 0 };
  if (row.entry_id === null || row.posting_date === null) throw new Error("Incomplete posted provider money event.");
  return {
    ...effective, state: "posted", serviceCents: Number(row.service_cents), entryId: row.entry_id,
    postingDate: row.posting_date.toISOString().slice(0, 10),
  };
}

/** Uses the settlement transaction. Locking the receipt serializes spends against the same sources. */
export class PrismaOnlineIngressStore implements OnlineIngressStore {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async lockReceipt(scope: OnlineIngressScope): Promise<OnlineMoneyReceipt | undefined> {
    const rows = await this.tx.$queryRaw<Array<{ origin_account_id: string | null; pending_code: string | null }>>`
      SELECT r.origin_account_id, r.pending_code
      FROM impound_payment_receipts r
      JOIN impound_payment_intents i ON i.tenant_id = r.tenant_id AND i.id = r.intent_id
      WHERE r.tenant_id = ${scope.tenantId}::uuid AND r.id = ${scope.receiptId}::uuid
        AND r.intent_id = ${scope.paymentIntentId}::uuid AND i.process_id = ${scope.processId}::uuid
      FOR UPDATE OF r
    `;
    const row = rows[0];
    return row && { accountId: row.origin_account_id, pendingCode: row.pending_code };
  }

  async lockAccount(tenantId: string, accountId: string): Promise<OnlineIngressAccount | undefined> {
    const rows = await this.tx.$queryRaw<Array<{ id: string; currency: string; is_active: boolean; opening_balance: Prisma.Decimal }>>`
      SELECT id, currency, is_active, opening_balance FROM financial_accounts
      WHERE tenant_id = ${tenantId}::uuid AND id = ${accountId}::uuid
      FOR SHARE
    `;
    const row = rows[0];
    return row && { id: row.id, currency: row.currency, isActive: row.is_active, openingBalance: Number(row.opening_balance) };
  }

  async findEvent(input: Extract<OnlinePaymentMoneyEvent, { state: "observed" }>): Promise<OnlinePaymentMoneyEvent | undefined> {
    const where = { tenant_id: input.tenantId, receipt_id: input.receiptId };
    const canonical = await this.tx.impoundPaymentMoneyEvent.findUnique({
      where: { tenant_id_receipt_id_kind_provider_fact_key: {
        ...where, kind: input.kind, provider_fact_key: input.providerFactKey,
      } },
    });
    const movement = input.providerMovementId === undefined ? null : await this.tx.impoundPaymentMoneyEvent.findFirst({
      where: { ...where, provider_movement_id: input.providerMovementId },
    });
    if (canonical && movement && canonical.id !== movement.id) throw new Error("Conflicting provider movement identities.");
    const row = canonical ?? movement;
    return row ? mapMoneyEvent(row) : undefined;
  }

  async insertObservation(event: Extract<OnlinePaymentMoneyEvent, { state: "observed" }>): Promise<void> {
    if (event.disputeDebitEventId !== undefined && !await this.tx.impoundPaymentMoneyEvent.findFirst({
      where: { tenant_id: event.tenantId, receipt_id: event.receiptId, id: event.disputeDebitEventId, kind: "dispute_debit", entry_id: { not: null } },
      select: { id: true },
    })) throw new Error("Dispute credit requires a posted debit on the same receipt.");
    await this.tx.impoundPaymentMoneyEvent.create({
      data: {
        id: event.id, tenant_id: event.tenantId, receipt_id: event.receiptId, kind: event.kind,
        provider_fact_key: event.providerFactKey, provider_movement_id: event.providerMovementId ?? null,
        gross_cents: event.grossCents, occurred_at: event.occurredAt, dispute_debit_event_id: event.disputeDebitEventId ?? null,
      },
    });
  }

  async attachMovementId(event: OnlinePaymentMoneyEvent, movementId: string): Promise<void> {
    await this.tx.impoundPaymentMoneyEvent.updateMany({
      where: { tenant_id: event.tenantId, receipt_id: event.receiptId, id: event.id, provider_movement_id: null },
      data: { provider_movement_id: movementId },
    });
  }

  async fixOrigin(scope: OnlineIngressScope, accountId: string): Promise<void> {
    const updated = await this.tx.impoundPaymentReceipt.updateMany({
      where: { tenant_id: scope.tenantId, id: scope.receiptId, intent_id: scope.paymentIntentId, origin_account_id: null },
      data: { origin_account_id: accountId },
    });
    if (updated.count !== 1) throw new Error("Could not fix the payment receipt's origin account.");
  }

  async markPending(scope: OnlineIngressScope, code: OnlineMoneyPendingCode): Promise<void> {
    await this.tx.impoundPaymentReceipt.updateMany({
      where: {
        tenant_id: scope.tenantId, id: scope.receiptId, intent_id: scope.paymentIntentId,
        OR: [{ pending_code: null }, { pending_code: { in: ["account_unavailable", "no_open_day"] } }],
      },
      data: { pending_code: code },
    });
  }

  async clearIngressPending(scope: OnlineIngressScope): Promise<void> {
    await this.tx.impoundPaymentReceipt.updateMany({
      where: {
        tenant_id: scope.tenantId, id: scope.receiptId, intent_id: scope.paymentIntentId,
        pending_code: { in: ["account_unavailable", "no_open_day"] },
        events: { none: { tenant_id: scope.tenantId, kind: { in: ["capture", "dispute_credit"] }, effective_at: null } },
      },
      data: { pending_code: null },
    });
  }

  async makeEffective(event: EffectiveOnlineIngress): Promise<void> {
    const updated = await this.tx.impoundPaymentMoneyEvent.updateMany({
      where: { tenant_id: event.tenantId, receipt_id: event.receiptId, id: event.id, effective_at: null },
      data: {
        effective_at: event.effectiveAt, service_cents: event.serviceCents, account_id: event.accountId,
        ...(event.disputeDebitEventId ? { dispute_debit_event_id: event.disputeDebitEventId } : {}),
        ...(event.state === "posted" ? {
          entry_id: event.entryId, posting_date: new Date(event.postingDate + "T00:00:00.000Z"),
        } : {}),
      },
    });
    if (updated.count !== 1) throw new Error("Provider money event was already effective.");
  }

  async linkOutflow(event: Extract<OnlinePaymentMoneyEvent, { state: "posted" }>, links: readonly OnlineMoneyLink[]): Promise<void> {
    if (links.reduce((sum, link) => sum + link.serviceCents, 0) !== event.serviceCents) throw new Error("Unbalanced online outflow.");
    await this.tx.impoundPaymentMoneyLink.createMany({
      data: links.map(link => ({
        tenant_id: event.tenantId, receipt_id: event.receiptId, account_id: event.accountId,
        out_event_id: event.id, ingress_event_id: link.moneyEventId, service_cents: BigInt(link.serviceCents),
      })),
    });
  }

  async readLinks(tenantId: string, outEventId: string) {
    const links = await this.tx.impoundPaymentMoneyLink.findMany({
      where: { tenant_id: tenantId, out_event_id: outEventId },
      orderBy: { ingress_event_id: "asc" },
    });
    return links.map(row => ({ moneyEventId: row.ingress_event_id, serviceCents: Number(row.service_cents) }));
  }

  async listAvailable(scope: OnlineIngressScope, includeAllocated = false): Promise<readonly OnlineMoneyAvailability[]> {
    const rows = await this.tx.impoundPaymentMoneyEvent.findMany({
      where: { tenant_id: scope.tenantId, receipt_id: scope.receiptId, kind: { in: ["capture", "dispute_credit"] }, entry_id: { not: null } },
      orderBy: [{ occurred_at: "asc" }, { id: "asc" }],
      include: {
        source_links: {
          where: { tenant_id: scope.tenantId, receipt_id: scope.receiptId, out_event: { entry_id: { not: null } } },
          select: { service_cents: true },
        },
        allocations: {
          where: { tenant_id: scope.tenantId, receipt_id: scope.receiptId, settlement: { online_unlinks: { none: { tenant_id: scope.tenantId } } } },
          select: { service_cents: true },
        },
      },
    });
    return rows.map((row) => {
      const event = mapMoneyEvent(row);
      if (event.state !== "posted") throw new Error("Expected posted provider money event.");
      const spent = [...row.source_links, ...(includeAllocated ? [] : row.allocations)].reduce((total, item) => total + item.service_cents, 0n);
      return { event, availableCents: Math.max(0, event.serviceCents - Number(spent)) };
    });
  }
}
