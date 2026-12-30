import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { financialYardSlice, NO_FINANCIAL_REACH, UUID_RE } from "../financial-entries/financial-yard-scope.js";
import { mapRecord as mapFinancialTitle } from "../financial-titles/financial-title-prisma.repository.js";
import { invoiceStatus } from "./fleet-card.rules.js";
import { emptySummary, labelKey, mergeFleetCard, type FleetCardRepository, type FleetCardWriteCheck } from "./fleet-card.repository.js";
import {
  duplicateFleetCardError,
  type CreateFleetCardInput,
  type FleetCard,
  type FleetCardInvoicePage,
  type FleetCardInvoiceStatus,
  type FleetCardInvoiceTitles,
  type FleetCardReader,
  type ListFleetCardInvoicesInput,
  type UpdateFleetCardInput,
} from "./fleet-card.types.js";

export class PrismaFleetCardRepository implements FleetCardRepository {
  constructor(private readonly prisma: PrismaClient) {}

  isOrganizationWide(reader: FleetCardReader): Promise<boolean> {
    return this.run(reader.tenantId, async (tx) => (await readReach(tx, reader)).organizationWide);
  }

  create({ tenantId, userId, ...fields }: CreateFleetCardInput): Promise<FleetCard> {
    return uniqueLabel(() => this.run(tenantId, async (tx) => mapCard(await tx.fleetCard.create({
      data: { tenant_id: tenantId, ...toRow({ ...fields, updatedBy: userId }), created_by: userId },
    }))));
  }

  update(input: UpdateFleetCardInput, check: FleetCardWriteCheck): Promise<FleetCard | undefined> {
    return uniqueLabel(() => this.run(input.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM fleet_cards WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.fleetCardId}::uuid FOR UPDATE`;
      const current = await tx.fleetCard.findFirst({ where: { tenant_id: input.tenantId, id: input.fleetCardId } });
      if (!current) return undefined;
      const next = mergeFleetCard(mapCard(current), input);
      check(next);
      const [saved] = await tx.fleetCard.updateManyAndReturn({ where: { tenant_id: input.tenantId, id: input.fleetCardId }, data: toRow(next) });
      return saved && mapCard(saved);
    }));
  }

  list(tenantId: string): Promise<readonly FleetCard[]> {
    return this.run(tenantId, async (tx) =>
      (await tx.fleetCard.findMany({ where: { tenant_id: tenantId }, orderBy: [{ label_key: "asc" }] })).map(mapCard));
  }

  findById(tenantId: string, fleetCardId: string): Promise<FleetCard | undefined> {
    return this.run(tenantId, async (tx) => {
      const card = await tx.fleetCard.findFirst({ where: { tenant_id: tenantId, id: fleetCardId } });
      return card ? mapCard(card) : undefined;
    });
  }

  listInvoices(input: ListFleetCardInvoicesInput): Promise<FleetCardInvoicePage> {
    const { tenantId } = input.reader;
    return this.run(tenantId, async (tx) => {
      const invoices = Prisma.sql`
        SELECT l.fleet_card_id, l.payment_due_date, t.yard_id, count(*)::int AS purchases,
               round(sum(t.amount) * 100)::bigint AS total_cents,
               round(sum(t.amount - t.paid_amount - t.abatement_amount) * 100)::bigint AS open_cents
        FROM fuel_logs l
        JOIN financial_titles t ON ${titleOfPurchase}
        WHERE l.tenant_id = ${tenantId}::uuid AND l.fleet_card_id IS NOT NULL
          ${input.fleetCardId ? Prisma.sql`AND l.fleet_card_id = ${input.fleetCardId}::uuid` : Prisma.empty}
          ${yardCondition(await readReach(tx, input.reader))}
        GROUP BY l.fleet_card_id, l.payment_due_date, t.yard_id`;
      const status = Prisma.sql`CASE WHEN open_cents <= 0 THEN 'paid' WHEN payment_due_date < ${input.today}::date THEN 'overdue' ELSE 'open' END`;
      const totals = await tx.$queryRaw<Array<{ status: FleetCardInvoiceStatus; invoices: number; cents: bigint }>>(Prisma.sql`
        WITH invoices AS (${invoices})
        SELECT ${status} AS status, count(*)::int AS invoices,
               sum(CASE WHEN open_cents <= 0 THEN total_cents ELSE open_cents END)::bigint AS cents
        FROM invoices GROUP BY 1`);
      const summary = emptySummary();
      for (const row of totals) summary[row.status] = { invoices: row.invoices, cents: Number(row.cents) };
      const rows = await tx.$queryRaw<InvoiceRow[]>(Prisma.sql`
        WITH invoices AS (${invoices})
        SELECT i.*, c.label, c.operator_name, c.last_digits, y.name AS yard_name
        FROM invoices i
        JOIN fleet_cards c ON c.tenant_id = ${tenantId}::uuid AND c.id = i.fleet_card_id
        LEFT JOIN yards y ON y.tenant_id = ${tenantId}::uuid AND y.id = i.yard_id
        ${input.status ? Prisma.sql`WHERE ${status} = ${input.status}` : Prisma.empty}
        ORDER BY i.payment_due_date DESC, c.label_key, y.name NULLS LAST, i.fleet_card_id, i.yard_id
        LIMIT ${input.limit} OFFSET ${input.offset}`);
      return {
        items: rows.map((row) => {
          const dueDate = row.payment_due_date.toISOString().slice(0, 10);
          const openCents = Number(row.open_cents);
          return {
            fleetCardId: row.fleet_card_id, cardLabel: row.label, operatorName: row.operator_name, lastDigits: row.last_digits ?? undefined,
            dueDate, yardId: row.yard_id ?? undefined, yardName: row.yard_name ?? undefined, purchases: row.purchases,
            totalCents: Number(row.total_cents), openCents, status: invoiceStatus(openCents, dueDate, input.today),
          };
        }),
        total: input.status ? summary[input.status].invoices : summary.open.invoices + summary.overdue.invoices + summary.paid.invoices,
        summary,
      };
    });
  }

  listInvoiceTitles(input: Parameters<FleetCardRepository["listInvoiceTitles"]>[0]): Promise<FleetCardInvoiceTitles> {
    const { tenantId } = input.reader;
    return this.run(tenantId, async (tx) => {
      const ids = await tx.$queryRaw<Array<{ id: string; total: number }>>(Prisma.sql`
        SELECT t.id, (count(*) OVER ())::int AS total
        FROM fuel_logs l
        JOIN financial_titles t ON ${titleOfPurchase}
        WHERE l.tenant_id = ${tenantId}::uuid AND l.fleet_card_id = ${input.fleetCardId}::uuid
          AND l.payment_due_date = ${input.dueDate}::date
          AND t.yard_id IS NOT DISTINCT FROM ${input.yardId ?? null}::uuid
          ${yardCondition(await readReach(tx, input.reader))}
        ORDER BY l.fueled_at, t.id
        LIMIT ${input.limit} OFFSET ${input.offset}`);
      const titles = new Map((await tx.financialTitle.findMany({ where: { tenant_id: tenantId, id: { in: ids.map(({ id }) => id) } } }))
        .map((title) => [title.id, mapFinancialTitle(title)]));
      return { items: ids.flatMap(({ id }) => titles.get(id) ?? []), total: ids[0]?.total ?? 0 };
    });
  }

  private run<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return withTenantRls(this.prisma, tenantId, work);
  }
}

/** Lê o cartão na transação da compra: a regra e a situação não mudam entre o cálculo do vencimento e a gravação. */
export async function lockFleetCardInTx(tx: Prisma.TransactionClient, tenantId: string, fleetCardId: string): Promise<FleetCard | undefined> {
  await tx.$queryRaw`SELECT id FROM fleet_cards WHERE tenant_id = ${tenantId}::uuid AND id = ${fleetCardId}::uuid FOR SHARE`;
  const card = await tx.fleetCard.findFirst({ where: { tenant_id: tenantId, id: fleetCardId } });
  return card ? mapCard(card) : undefined;
}

type InvoiceRow = {
  readonly fleet_card_id: string; readonly payment_due_date: Date; readonly yard_id: string | null; readonly purchases: number;
  readonly total_cents: bigint; readonly open_cents: bigint; readonly label: string; readonly operator_name: string;
  readonly last_digits: string | null; readonly yard_name: string | null;
};

const titleOfPurchase = Prisma.sql`t.tenant_id = l.tenant_id AND t.source_type = 'fuel_log' AND t.source_id = l.id
  AND t.direction = 'payable' AND t.deleted_at IS NULL AND t.status <> 'cancelled'`;

/** O mesmo recorte das contas: quem é de pátio vê só as dos pátios dele; conta sem pátio, só a empresa inteira. */
function yardCondition(scope: EffectiveUserAccessScope): Prisma.Sql {
  const { yardIds } = financialYardSlice(scope);
  return yardIds ? Prisma.sql`AND t.yard_id = ANY(${[...yardIds]}::uuid[])` : Prisma.empty;
}

async function readReach(tx: Prisma.TransactionClient, reader: FleetCardReader): Promise<EffectiveUserAccessScope> {
  return UUID_RE.test(reader.userId) ? readEffectiveReachInTx(tx, reader) : NO_FINANCIAL_REACH;
}

function toRow(card: Omit<FleetCard, "id" | "tenantId" | "createdBy" | "createdAt" | "updatedAt">) {
  return {
    label: card.label, label_key: labelKey(card.label), operator_name: card.operatorName, last_digits: card.lastDigits ?? null,
    closing_day: card.closingDay, due_day: card.dueDay, is_active: card.isActive, updated_by: card.updatedBy ?? null,
  };
}

function mapCard(row: Prisma.FleetCardGetPayload<object>): FleetCard {
  return {
    id: row.id, tenantId: row.tenant_id, label: row.label, operatorName: row.operator_name, lastDigits: row.last_digits ?? undefined,
    closingDay: row.closing_day, dueDay: row.due_day, isActive: row.is_active,
    createdBy: row.created_by ?? undefined, updatedBy: row.updated_by ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

async function uniqueLabel<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw duplicateFleetCardError();
    throw error;
  }
}
