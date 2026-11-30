import { env } from "../../config/env.js";
import { InMemoryYardPriceSheetRepository, type YardPriceSheetRepository } from "./yard-price-sheet.repository.js";
import type {
  ListYardPriceSheetResult,
  YardPriceSheet,
  YardPriceSheetActorContext,
  YardPriceSheetItem,
} from "./yard-price-sheet.types.js";
import { YardPriceSheetError } from "./yard-price-sheet.types.js";
import {
  parseItemName,
  parseLimit,
  parseOffset,
  parseOptionalItemName,
  parseOptionalPricingMode,
  parseOptionalSheetItemValue,
  parseOptionalUuid,
  parsePricingMode,
  parseRequiredUuid,
  parseSheetItemValue,
  parseVehicleCategory,
} from "./yard-price-sheet.validators.js";

type RawRecord = Record<string, unknown>;

export type YardPriceSheetWithItems = YardPriceSheet & { readonly items: readonly YardPriceSheetItem[] };

export class YardPriceSheetService {
  constructor(private readonly repository: YardPriceSheetRepository) {}

  async listSheets(actor: YardPriceSheetActorContext, query: RawRecord): Promise<ListYardPriceSheetResult> {
    return this.repository.listSheets({
      tenantId: actor.tenantId,
      yardId: parseOptionalUuid(query.yard_id ?? query.yardId, "yardId"),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async createSheet(actor: YardPriceSheetActorContext, body: RawRecord): Promise<YardPriceSheet> {
    return this.repository.createSheet({
      tenantId: actor.tenantId,
      yardId: parseRequiredUuid(body.yard_id ?? body.yardId, "yardId"),
      vehicleCategory: parseVehicleCategory(body.vehicle_category ?? body.vehicleCategory),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async getSheet(actor: YardPriceSheetActorContext, sheetId: string): Promise<YardPriceSheetWithItems> {
    const sheet = await this.findSheet(actor, sheetId);
    const items = await this.repository.listItemsBySheet(actor.tenantId, sheet.id);
    return { ...sheet, items };
  }

  async listItems(actor: YardPriceSheetActorContext, sheetId: string): Promise<readonly YardPriceSheetItem[]> {
    const sheet = await this.findSheet(actor, sheetId);
    return this.repository.listItemsBySheet(actor.tenantId, sheet.id);
  }

  async createItem(actor: YardPriceSheetActorContext, sheetId: string, body: RawRecord): Promise<YardPriceSheetItem> {
    const sheet = await this.findSheet(actor, sheetId);
    return this.repository.createItem({
      tenantId: actor.tenantId,
      yardPriceSheetId: sheet.id,
      name: parseItemName(body.name),
      pricingMode: parsePricingMode(body.pricing_mode ?? body.pricingMode),
      value: parseSheetItemValue(body.value),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async updateItem(actor: YardPriceSheetActorContext, itemId: string, body: RawRecord): Promise<YardPriceSheetItem> {
    const current = await this.repository.findItemById(actor.tenantId, parseRequiredUuid(itemId, "itemId"));
    if (!current) {
      throw new YardPriceSheetError(404, "YARD_PRICE_SHEET_ITEM_NOT_FOUND", "not_found", "Yard price sheet item was not found.");
    }
    const updated = await this.repository.updateItem({
      tenantId: actor.tenantId,
      itemId: current.id,
      name: parseOptionalItemName(body.name),
      pricingMode: parseOptionalPricingMode(body.pricing_mode ?? body.pricingMode),
      value: parseOptionalSheetItemValue(body.value),
      updatedBy: actor.userId,
    });
    if (!updated) {
      throw new YardPriceSheetError(404, "YARD_PRICE_SHEET_ITEM_NOT_FOUND", "not_found", "Yard price sheet item was not found.");
    }
    return updated;
  }

  private async findSheet(actor: YardPriceSheetActorContext, sheetId: string): Promise<YardPriceSheet> {
    const sheet = await this.repository.findSheetById(actor.tenantId, parseRequiredUuid(sheetId, "sheetId"));
    if (!sheet) {
      throw new YardPriceSheetError(404, "YARD_PRICE_SHEET_NOT_FOUND", "not_found", "Yard price sheet was not found.");
    }
    return sheet;
  }
}

const memoryRepository = new InMemoryYardPriceSheetRepository();
let defaultServicePromise: Promise<YardPriceSheetService> | undefined;

export function createMemoryYardPriceSheetService(): YardPriceSheetService {
  return new YardPriceSheetService(memoryRepository);
}

export function getMemoryYardPriceSheetRepositoryForTests(): InMemoryYardPriceSheetRepository {
  return memoryRepository;
}

export async function createDefaultYardPriceSheetService(): Promise<YardPriceSheetService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryYardPriceSheetService();
  }
  defaultServicePromise ??= createPrismaYardPriceSheetService();
  return defaultServicePromise;
}

export function resetYardPriceSheetRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaYardPriceSheetService(): Promise<YardPriceSheetService> {
  const { createPrismaYardPriceSheetRepository } = await import("./yard-price-sheet-prisma.repository.js");
  return new YardPriceSheetService(await createPrismaYardPriceSheetRepository());
}