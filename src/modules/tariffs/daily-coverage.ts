import type { Prisma } from "@prisma/client";
import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import { isPublishedInBucket } from "../price-tables/price-table.repository.js";
import { getMemoryPriceTableRepositoryForTests } from "../price-tables/price-table.service.js";
import type { PriceTable } from "../price-tables/price-table.types.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../service-catalog/service-catalog.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { mapTariffRecord } from "./tariff-prisma.repository.js";
import { findApplicableTariffIn } from "./tariff.repository.js";
import { resolveDailyTariff, resolveTariff, type TariffResolutionScope } from "./tariff-resolution.js";
import { getMemoryTariffRepositoryForTests } from "./tariff.service.js";
import type { Tariff } from "./tariff.types.js";

type PricingTable = Pick<PriceTable, "id" | "tenantId" | "status" | "isActive" | "scope" | "vehicleCategory" | "branchId" | "validFrom" | "validTo">;
type DailyService = { readonly id: string; readonly name: string; readonly isActive: boolean; readonly status: string };
type YardBranch = { readonly id: string; readonly branchId: string | null };
export type DailyPricing = {
  readonly tables: readonly PricingTable[];
  readonly tariffs: readonly Tariff[];
  readonly services: readonly DailyService[];
  readonly yards: readonly YardBranch[];
  readonly branchIds: readonly string[];
  readonly branchNames: ReadonlyMap<string, string>;
};

export type DailyApplication = {
  readonly scope: TariffResolutionScope;
  readonly appliesToAllYards: boolean;
  readonly yardIds: readonly string[];
};
export type DailyCoverageGap = {
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly vehicleCategory: string | null;
};

const categories = [null, "MOTORCYCLE", "CAR", "TRUCK"] as const;

export async function dailyCoverage(tenantId: string, pricing: DailyPricing, application: DailyApplication, date: Date) {
  const yards = application.appliesToAllYards ? pricing.yards : pricing.yards.filter((yard) => application.yardIds.includes(yard.id));
  const branchIds = pricing.yards.length === 0
    ? [...pricing.branchIds, null]
    : [...new Set(yards.map((yard) => yard.branchId))];
  const cells = branchIds.flatMap((branchId) => categories.map((vehicleCategory) => ({ branchId, vehicleCategory })));
  const tariffsByService = new Map<string, Tariff[]>();
  for (const tariff of pricing.tariffs) {
    if (!tariff.serviceCatalogId) continue;
    const tariffs = tariffsByService.get(tariff.serviceCatalogId) ?? [];
    tariffs.push(tariff);
    tariffsByService.set(tariff.serviceCatalogId, tariffs);
  }
  const resolveBucket = async (bucket: Parameters<Parameters<typeof resolveTariff>[1]>[0]) => new Set(
    pricing.tables.filter((table) => isPublishedInBucket(table, { ...bucket, from: date, to: date })).map((table) => table.id),
  );
  const services = await Promise.all(pricing.services.map(async (service) => {
    const gaps: DailyCoverageGap[] = [];
    const tariffs = tariffsByService.get(service.id) ?? [];
    for (const cell of cells) {
      const tariff = await resolveDailyTariff(
        (input) => resolveTariff({
          findApplicable: async (org, id, customer, tables, asOf, mode) =>
            findApplicableTariffIn(tariffs, org, id, customer, tables, asOf ?? date, mode),
        }, resolveBucket, input),
        {
          tenantId,
          dailyServiceCatalogId: service.id,
          scope: application.scope,
          branchId: cell.branchId ?? undefined,
          vehicleCategory: cell.vehicleCategory ?? undefined,
          date,
        },
      );
      if (!tariff) gaps.push({
        ...cell,
        branchName: cell.branchId === null ? null : pricing.branchNames.get(cell.branchId) ?? null,
      });
    }
    return { id: service.id, name: service.name, gaps, eligible: service.isActive && service.status === "active" && gaps.length < cells.length };
  }));
  return services;
}

export async function loadDailyPricing(tx: Prisma.TransactionClient, tenantId: string): Promise<DailyPricing> {
  const [tables, tariffs, yards, branches, services] = await Promise.all([
    tx.priceTable.findMany({ where: { tenant_id: tenantId, status: "published", is_active: true } }),
    tx.tariff.findMany({
      where: {
        tenant_id: tenantId,
        is_active: true,
        billing_mode: "DAILY",
        service_catalog_id: { not: null },
      },
    }),
    tx.yard.findMany({ where: { tenant_id: tenantId }, select: { id: true, branch_id: true } }),
    tx.branch.findMany({ where: { tenant_id: tenantId }, select: { id: true, name: true, yard_id: true, status: true } }),
    tx.serviceCatalog.findMany({ where: { tenant_id: tenantId }, select: { id: true, name: true, is_active: true, status: true }, orderBy: { id: "asc" } }),
  ]);
  const branchByYard = new Map(branches.filter((branch) => branch.yard_id).map((branch) => [branch.yard_id, branch.id]));
  return {
    tables: tables.map((table) => ({
      id: table.id, tenantId: table.tenant_id, status: "published", isActive: table.is_active,
      scope: (table.scope ?? undefined) as PriceTable["scope"], vehicleCategory: table.vehicle_category ?? undefined,
      branchId: table.branch_id ?? undefined, validFrom: table.valid_from ?? undefined, validTo: table.valid_to ?? undefined,
    })),
    tariffs: tariffs.map(mapTariffRecord),
    yards: yards.map((yard) => ({ id: yard.id, branchId: yard.branch_id ?? branchByYard.get(yard.id) ?? null })),
    branchIds: branches.filter((branch) => branch.status === "active").map((branch) => branch.id),
    branchNames: new Map(branches.map(({ id, name }) => [id, name])),
    services: services.map((service) => ({ ...service, isActive: service.is_active })),
  };
}

export async function loadMemoryDailyPricing(tenantId: string): Promise<DailyPricing> {
  const page = { tenantId, limit: Number.MAX_SAFE_INTEGER, offset: 0 };
  const [tables, tariffs, yards, branches, services] = await Promise.all([
    getMemoryPriceTableRepositoryForTests().list({ ...page, status: "published", isActive: true }),
    getMemoryTariffRepositoryForTests().list({ ...page, isActive: true }),
    getMemoryYardRepositoryForTests().listYards(page),
    getMemoryBranchRepositoryForTests().list(page),
    getMemoryServiceCatalogRepositoryForTests().list(page),
  ]);
  const branchByYard = new Map(branches.items.filter((branch) => branch.yardId).map((branch) => [branch.yardId, branch.id]));
  return {
    tables: tables.items,
    tariffs: tariffs.items.filter((tariff) => tariff.billingMode === "DAILY"),
    yards: yards.items.map((yard) => ({ id: yard.id, branchId: yard.branchId ?? branchByYard.get(yard.id) ?? null })),
    branchIds: branches.items.filter((branch) => branch.status === "active").map((branch) => branch.id),
    branchNames: new Map(branches.items.map(({ id, name }) => [id, name])),
    services: services.items,
  };
}
