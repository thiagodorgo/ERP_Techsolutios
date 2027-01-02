import type { Prisma, PrismaClient } from "@prisma/client";
import { endOfLocalDay } from "../charging/charge.accrual.js";
import type { PriceTable } from "../price-tables/price-table.types.js";
import { mapTariffRecord } from "./tariff-prisma.repository.js";
import { pickApplicableTariff } from "./tariff.repository.js";
import { resolveTariff, type ResolveTariffInput, type TariffResolver } from "./tariff-resolution.js";
import type { Tariff } from "./tariff.types.js";

type BookTable = Pick<PriceTable, "id" | "tenantId" | "scope" | "vehicleCategory" | "branchId" | "validFrom" | "validTo">;
export type DailyBookQuery = Omit<ResolveTariffInput, "customerId" | "billingMode">;
export type DailyTariffBook = {
  readonly resolve: (input: DailyBookQuery) => Promise<Tariff | undefined>;
  readonly lastEndsWithin: (day: string) => readonly Date[];
};

function isCivilDate(bound: Date): boolean {
  return bound.getUTCHours() === 0 && bound.getUTCMinutes() === 0 && bound.getUTCSeconds() === 0 && bound.getUTCMilliseconds() === 0;
}

function civilStart(day: string, timezone: string): Date {
  const previous = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return new Date(endOfLocalDay(previous, timezone).getTime() + 1);
}

function boundAt(bound: Date | undefined, end: boolean, timezone: string): Date | undefined {
  if (!bound) return undefined;
  const civil = isCivilDate(bound) // LEIDIA:data
  if (!civil) return bound;
  const day = bound.toISOString().slice(0, 10);
  return end ? endOfLocalDay(day, timezone) : civilStart(day, timezone);
}

// Inputs are the published tables and active, customer-free DAILY tariffs loaded by the compositions below.
// Keep the original tariff as the result: effective bounds are only selection metadata, never persisted.
export function createDailyTariffBook(
  tenantId: string, tables: readonly BookTable[], tariffs: readonly Tariff[], timezone: string,
): DailyTariffBook {
  const byId = new Map(tables.filter((table) => table.tenantId === tenantId).map((table) => [table.id, table]));
  const candidates = tariffs.filter((tariff) => tariff.tenantId === tenantId).flatMap((tariff) => {
    const table = byId.get(tariff.priceTableId);
    if (!table) return [];
    const from = Math.max(boundAt(tariff.validFrom, false, timezone)?.getTime() ?? -Infinity,
      boundAt(table.validFrom, false, timezone)?.getTime() ?? -Infinity);
    const to = Math.min(boundAt(tariff.validTo, true, timezone)?.getTime() ?? Infinity,
      boundAt(table.validTo, true, timezone)?.getTime() ?? Infinity);
    if (from > to) return [];
    return [{ original: tariff, table, from, to, effective: { ...tariff,
      validFrom: Number.isFinite(from) ? new Date(from) : undefined,
      validTo: Number.isFinite(to) ? new Date(to) : undefined,
    } }];
  });
  const originals = new Map(candidates.map((item) => [item.original.id, item.original]));
  return {
    resolve: async (input) => {
      if (input.tenantId !== tenantId) return undefined;
      const result = await resolveTariff({
        findApplicable: async (_tenant, serviceId, _customer, tableIds, date = input.date) => pickApplicableTariff(
          candidates.filter((item) => item.effective.serviceCatalogId === serviceId && tableIds.has(item.table.id)
            && item.from <= date.getTime() && item.to >= date.getTime()).map((item) => item.effective), undefined),
      }, async ({ branchId, scope, vehicleCategory }) => new Set(tables.filter((table) => table.tenantId === tenantId
        && (table.branchId ?? null) === branchId && (table.scope ?? null) === scope
        && (table.vehicleCategory ?? null) === vehicleCategory).map((table) => table.id)), { ...input, billingMode: "DAILY" });
      return result ? originals.get(result.id) : undefined;
    },
    lastEndsWithin: (day) => {
      const start = civilStart(day, timezone).getTime();
      const end = endOfLocalDay(day, timezone).getTime();
      return [...new Set(candidates.map((item) => item.to).filter((to) => to >= start && to <= end))]
        .sort((a, b) => b - a).map((at) => new Date(at));
    },
  };
}

async function loadDailyRows(client: Prisma.TransactionClient | PrismaClient, tenantId: string, serviceIds: readonly string[]) {
  const tables = await client.priceTable.findMany({
    where: { tenant_id: tenantId, status: "published", is_active: true },
    select: { id: true, scope: true, vehicle_category: true, branch_id: true, valid_from: true, valid_to: true },
  });
  const tariffs = (await client.tariff.findMany({
    where: {
      tenant_id: tenantId, is_active: true, billing_mode: "DAILY", customer_id: null,
      price_table_id: { in: tables.map((table) => table.id) },
      service_catalog_id: { in: [...new Set(serviceIds)] },
    },
  })).map(mapTariffRecord);
  return { tables: tables.map((table) => ({ id: table.id, tenantId, scope: (table.scope ?? undefined) as PriceTable["scope"],
    vehicleCategory: table.vehicle_category ?? undefined, branchId: table.branch_id ?? undefined,
    validFrom: table.valid_from ?? undefined, validTo: table.valid_to ?? undefined })), tariffs };
}

export async function loadDailyTariffBook(
  client: Prisma.TransactionClient | PrismaClient, tenantId: string, serviceIds: readonly string[], timezone: string,
): Promise<DailyTariffBook> {
  const { tables, tariffs } = await loadDailyRows(client, tenantId, serviceIds);
  return createDailyTariffBook(tenantId, tables, tariffs, timezone);
}

// The existing auction projection keeps its instant-based semantics during B1, with the same two reads.
export async function loadDailyTariffResolver(
  client: Prisma.TransactionClient | PrismaClient, tenantId: string, serviceIds: readonly string[],
): Promise<TariffResolver> {
  const { tables, tariffs } = await loadDailyRows(client, tenantId, serviceIds);
  return Object.assign((input: ResolveTariffInput) => resolveTariff({
    findApplicable: async (_tenant, serviceId, customerId, tableIds, date = input.date) =>
      pickApplicableTariff(tariffs.filter((tariff) => tariff.serviceCatalogId === serviceId && tableIds.has(tariff.priceTableId)
        && (!tariff.validFrom || tariff.validFrom <= date) && (!tariff.validTo || tariff.validTo >= date)), customerId),
  }, async ({ branchId, scope, vehicleCategory, date }) => new Set(tables.filter((table) =>
    (table.branchId ?? null) === branchId && (table.scope ?? null) === scope && (table.vehicleCategory ?? null) === vehicleCategory
    && (!table.validFrom || table.validFrom <= date) && (!table.validTo || table.validTo >= date)).map((table) => table.id)), input), {
    dailyBook: // LEIDIA:livro
      async (requestedTenant: string, _services: readonly string[], timezone: string) => {
        if (requestedTenant !== tenantId) throw new Error("daily tariff book tenant mismatch");
        return createDailyTariffBook(tenantId, tables, tariffs, timezone);
      },
  });
}
