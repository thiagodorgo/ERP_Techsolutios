import type { Prisma } from "@prisma/client";
import type { AfterOpenFact } from "./rollback.service.js";

const cents = (value: Prisma.Decimal): number => value.mul(100).toNumber();

/** Horário em que o ERP gravou o fato: o mais recente dos informados, a partir de T0. */
const latest = (...dates: readonly (Date | null)[]): string =>
  new Date(Math.max(...dates.map((date) => date?.getTime() ?? 0))).toISOString();

/**
 * Tudo o que o ERP gravou desde a abertura (T0 incluído). O corte usa o horário
 * de gravação, e não o informado pela pessoa: um fato com data anterior, mas
 * lançado depois da abertura, também precisa de destino. O que já saiu para fora
 * (pagamento, documento fiscal emitido) fica no ERP e nunca é repetido. Os envios
 * confirmados entram por `readConfirmedImpoundDispatches`.
 */
export async function readAfterOpenFacts(
  tx: Prisma.TransactionClient, tenantId: string, t0: string,
): Promise<readonly AfterOpenFact[]> {
  const since = { gte: new Date(t0) };
  const custody = await tx.custodyEvent.findMany({
    where: { tenant_id: tenantId, created_at: since, type: { not: "LEGACY_IMPORT" } },
    select: { id: true, created_at: true },
  });
  const entries = await tx.financialEntry.findMany({
    where: { tenant_id: tenantId, OR: [{ created_at: since }, { deleted_at: since }] },
    select: { id: true, direction: true, amount: true, created_at: true, deleted_at: true },
  });
  const moneyEvents = await tx.impoundPaymentMoneyEvent.findMany({
    where: { tenant_id: tenantId, entry_id: null, OR: [{ occurred_at: since }, { receipt: { updated_at: since } }] },
    select: { id: true, kind: true, gross_cents: true, occurred_at: true, receipt: { select: { updated_at: true } } },
  });
  const receipts = await tx.impoundPaymentReceipt.findMany({
    where: { tenant_id: tenantId, created_at: since, events: { none: { kind: "capture" } } },
    select: { id: true, gross_cents: true, created_at: true },
  });
  const issued = {
    where: { tenant_id: tenantId, OR: [{ created_at: since }, { confirmed_at: since }, { cancelled_at: since }] },
    select: { id: true, total_amount: true, created_at: true, confirmed_at: true, cancelled_at: true },
  };
  const services = await tx.fiscalDocument.findMany(issued);
  const transports = await tx.fiscalCteDocument.findMany(issued);
  const manual = await tx.fiscalManualDocument.findMany({
    where: { tenant_id: tenantId, OR: [{ created_at: since }, { voided_at: since }] },
    select: { id: true, created_at: true, voided_at: true },
  });
  const keep = { confirmed: true, decision: "KEEP_ERP_CONFIRMED" } as const;
  const fiscal = (prefix: string, rows: typeof services): AfterOpenFact[] => rows.map((row) => ({
    kind: "fiscal", sourceRef: `${prefix}:${row.id}`, cents: cents(row.total_amount),
    occurredAt: latest(row.created_at, row.confirmed_at, row.cancelled_at),
    ...(row.confirmed_at ? keep : { confirmed: false, decision: "FIX_FORWARD_ERP" as const }),
  }));
  return [
    ...custody.map((row): AfterOpenFact => ({
      kind: "custody", sourceRef: row.id, cents: 0, confirmed: true, decision: "REENTER_OLD",
      occurredAt: row.created_at.toISOString(),
    })),
    ...entries.map((row): AfterOpenFact => ({
      kind: "payment", sourceRef: `entry:${row.id}`, ...keep, occurredAt: latest(row.created_at, row.deleted_at),
      // Lançamento desfeito continua exigindo destino, mas não soma dinheiro.
      cents: row.deleted_at ? 0 : cents(row.amount) * (row.direction === "in" ? 1 : -1),
    })),
    ...moneyEvents.map((row): AfterOpenFact => ({
      kind: "payment", sourceRef: `online:${row.id}`, ...keep, occurredAt: latest(row.occurred_at, row.receipt.updated_at),
      cents: Number(row.gross_cents) * (row.kind === "capture" || row.kind === "dispute_credit" ? 1 : -1),
    })),
    ...receipts.map((row): AfterOpenFact => ({
      kind: "payment", sourceRef: `receipt:${row.id}`, ...keep, occurredAt: row.created_at.toISOString(),
      cents: Number(row.gross_cents),
    })),
    ...fiscal("service", services),
    ...fiscal("transport", transports),
    ...manual.map((row): AfterOpenFact => ({
      kind: "fiscal", sourceRef: `manual:${row.id}`, cents: 0, ...keep, occurredAt: latest(row.created_at, row.voided_at),
    })),
  ];
}

/** Há envio reservado por algum trabalho? Reserva viva significa efeito externo ainda sem resultado. */
export async function hasLiveDispatchLease(
  tx: Prisma.TransactionClient, tenantId: string, now: Date,
): Promise<boolean> {
  const live = { gt: now };
  const scoped = { tenant_id: tenantId };
  return await tx.patioChargeOutbox.count({ where: { ...scoped, lease_until: live } }) > 0 ||
    await tx.payoutOutboxEvent.count({ where: { ...scoped, lease_until: live } }) > 0 ||
    await tx.fiscalCteDocument.count({ where: { ...scoped, dispatch_lease_until: live } }) > 0 ||
    await tx.fiscalCteCancelAction.count({ where: { ...scoped, lease_until: live } }) > 0 ||
    await tx.fiscalDocument.count({
      where: { ...scoped, OR: [{ dispatch_lease_until: live }, { refresh_lease_until: live }, { cancel_lease_until: live }] },
    }) > 0;
}
