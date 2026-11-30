import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { YardPriceSheetRepository } from "./yard-price-sheet.repository.js";
import type {
  CreateYardPriceSheetInput,
  CreateYardPriceSheetItemInput,
  ListYardPriceSheetInput,
  ListYardPriceSheetResult,
  PricingMode,
  UpdateYardPriceSheetItemInput,
  YardPriceSheet,
  YardPriceSheetItem,
} from "./yard-price-sheet.types.js";
import { YardPriceSheetError } from "./yard-price-sheet.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaYardPriceSheetRepository implements YardPriceSheetRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async createSheet(input: CreateYardPriceSheetInput): Promise<YardPriceSheet> {
    try {
      const created = await this.client.yardPriceSheet.create({
        data: {
          tenant_id: input.tenantId,
          yard_id: input.yardId,
          vehicle_category: input.vehicleCategory,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapSheet(created);
    } catch (error) {
      throw translateSheetError(error);
    }
  }

  async listSheets(input: ListYardPriceSheetInput): Promise<ListYardPriceSheetResult> {
    const where: Prisma.YardPriceSheetWhereInput = {
      tenant_id: input.tenantId,
      ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}),
    };
    const [items, total] = await Promise.all([
      this.client.yardPriceSheet.findMany({ where, orderBy: [{ created_at: "desc" }], take: input.limit, skip: input.offset }),
      this.client.yardPriceSheet.count({ where }),
    ]);
    return { items: items.map(mapSheet), total, limit: input.limit, offset: input.offset };
  }

  async findSheetById(tenantId: string, sheetId: string): Promise<YardPriceSheet | undefined> {
    const sheet = await this.client.yardPriceSheet.findFirst({ where: { tenant_id: tenantId, id: sheetId } });
    return sheet ? mapSheet(sheet) : undefined;
  }

  async listItemsBySheet(tenantId: string, sheetId: string): Promise<readonly YardPriceSheetItem[]> {
    const rows = await this.client.yardPriceSheetItem.findMany({
      where: { tenant_id: tenantId, yard_price_sheet_id: sheetId },
      orderBy: [{ created_at: "asc" }],
    });
    return rows.map(mapItem);
  }

  async createItem(input: CreateYardPriceSheetItemInput): Promise<YardPriceSheetItem> {
    try {
      const created = await this.client.yardPriceSheetItem.create({
        data: {
          tenant_id: input.tenantId,
          yard_price_sheet_id: input.yardPriceSheetId,
          name: input.name,
          pricing_mode: input.pricingMode,
          value: input.value,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapItem(created);
    } catch (error) {
      throw translateItemError(error);
    }
  }

  async findItemById(tenantId: string, itemId: string): Promise<YardPriceSheetItem | undefined> {
    const item = await this.client.yardPriceSheetItem.findFirst({ where: { tenant_id: tenantId, id: itemId } });
    return item ? mapItem(item) : undefined;
  }

  async updateItem(input: UpdateYardPriceSheetItemInput): Promise<YardPriceSheetItem | undefined> {
    try {
      const updated = await this.client.yardPriceSheetItem.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.itemId },
        data: compact({
          name: input.name,
          pricing_mode: input.pricingMode,
          value: input.value,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapItem(updated[0]) : undefined;
    } catch (error) {
      throw translateItemError(error);
    }
  }
}

export class RlsPrismaYardPriceSheetRepository implements YardPriceSheetRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  createSheet(input: CreateYardPriceSheetInput): Promise<YardPriceSheet> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).createSheet(input));
  }

  listSheets(input: ListYardPriceSheetInput): Promise<ListYardPriceSheetResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).listSheets(input));
  }

  findSheetById(tenantId: string, sheetId: string): Promise<YardPriceSheet | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).findSheetById(tenantId, sheetId));
  }

  listItemsBySheet(tenantId: string, sheetId: string): Promise<readonly YardPriceSheetItem[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).listItemsBySheet(tenantId, sheetId));
  }

  createItem(input: CreateYardPriceSheetItemInput): Promise<YardPriceSheetItem> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).createItem(input));
  }

  findItemById(tenantId: string, itemId: string): Promise<YardPriceSheetItem | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).findItemById(tenantId, itemId));
  }

  updateItem(input: UpdateYardPriceSheetItemInput): Promise<YardPriceSheetItem | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).updateItem(input));
  }
}

export async function createPrismaYardPriceSheetRepository(): Promise<RlsPrismaYardPriceSheetRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaYardPriceSheetRepository(prisma);
}

function mapSheet(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_id: string;
  readonly vehicle_category: string;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): YardPriceSheet {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    yardId: record.yard_id,
    vehicleCategory: record.vehicle_category,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapItem(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_price_sheet_id: string;
  readonly name: string;
  readonly pricing_mode: string;
  readonly value: Prisma.Decimal;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): YardPriceSheetItem {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    yardPriceSheetId: record.yard_price_sheet_id,
    name: record.name,
    pricingMode: record.pricing_mode as PricingMode,
    value: Number(record.value),
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function translateSheetError(error: unknown): unknown {
  if (isUniqueViolation(error)) {
    return new YardPriceSheetError(409, "YARD_PRICE_SHEET_CONFLICT", "duplicate_sheet", "A price sheet already exists for this yard and vehicle category.");
  }
  if (isForeignKeyViolation(error)) {
    return new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_yard_reference", "The referenced yard does not exist for this tenant.");
  }
  return error;
}

function translateItemError(error: unknown): unknown {
  if (isUniqueViolation(error)) {
    return new YardPriceSheetError(409, "YARD_PRICE_SHEET_ITEM_CONFLICT", "duplicate_item", "An item with this name already exists in the sheet.");
  }
  if (isForeignKeyViolation(error)) {
    return new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_sheet_reference", "The referenced sheet does not exist for this tenant.");
  }
  return error;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2003";
}

function compact<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}