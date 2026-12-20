import { randomUUID } from "node:crypto";

import type {
  CreateYardPriceSheetInput,
  CreateYardPriceSheetItemInput,
  ListYardPriceSheetInput,
  ListYardPriceSheetResult,
  UpdateYardPriceSheetItemInput,
  YardPriceSheet,
  YardPriceSheetItem,
} from "./yard-price-sheet.types.js";
import { YardPriceSheetError } from "./yard-price-sheet.types.js";

export interface YardPriceSheetRepository {
  createSheet(input: CreateYardPriceSheetInput): Promise<YardPriceSheet>;
  listSheets(input: ListYardPriceSheetInput): Promise<ListYardPriceSheetResult>;
  findSheetById(tenantId: string, sheetId: string): Promise<YardPriceSheet | undefined>;
  listItemsBySheet(tenantId: string, sheetId: string): Promise<readonly YardPriceSheetItem[]>;
  createItem(input: CreateYardPriceSheetItemInput): Promise<YardPriceSheetItem>;
  findItemById(tenantId: string, itemId: string): Promise<YardPriceSheetItem | undefined>;
  updateItem(input: UpdateYardPriceSheetItemInput): Promise<YardPriceSheetItem | undefined>;
  reset?(): void;
}

/** Confere se o pátio existe NA organização (o papel da FK composta (tenant_id, yard_id) no Postgres). */
export type YardExistsLookup = (tenantId: string, yardId: string) => Promise<boolean>;

export class InMemoryYardPriceSheetRepository implements YardPriceSheetRepository {
  private readonly sheets = new Map<string, YardPriceSheet>();
  private readonly items = new Map<string, YardPriceSheetItem>();

  // B-LEG-M01-10 (achado 3) — paridade com o Postgres: lá a FK composta recusa planilha com pátio de outra
  // organização (400 invalid_yard_reference); aqui a mesma recusa vem do lookup do pátio na memória.
  constructor(private readonly yardExists?: YardExistsLookup) {}

  async createSheet(input: CreateYardPriceSheetInput): Promise<YardPriceSheet> {
    if (this.yardExists && !(await this.yardExists(input.tenantId, input.yardId))) {
      throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_yard_reference", "The referenced yard does not exist for this tenant.");
    }
    if (this.hasSheetKey(input.tenantId, input.yardId, input.vehicleCategory)) {
      throw new YardPriceSheetError(409, "YARD_PRICE_SHEET_CONFLICT", "duplicate_sheet", "A price sheet already exists for this yard and vehicle category.");
    }
    const now = new Date();
    const sheet: YardPriceSheet = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardId: input.yardId,
      vehicleCategory: input.vehicleCategory,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.sheets.set(sheet.id, sheet);
    return sheet;
  }

  async listSheets(input: ListYardPriceSheetInput): Promise<ListYardPriceSheetResult> {
    const filtered = [...this.sheets.values()]
      .filter((sheet) => sheet.tenantId === input.tenantId)
      .filter((sheet) => input.yardId === undefined || sheet.yardId === input.yardId)
      .filter((sheet) => (input.allowedYardIds ?? [sheet.yardId]).includes(sheet.yardId))
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findSheetById(tenantId: string, sheetId: string): Promise<YardPriceSheet | undefined> {
    const sheet = this.sheets.get(sheetId);
    return sheet?.tenantId === tenantId ? sheet : undefined;
  }

  async listItemsBySheet(tenantId: string, sheetId: string): Promise<readonly YardPriceSheetItem[]> {
    return [...this.items.values()]
      .filter((item) => item.tenantId === tenantId && item.yardPriceSheetId === sheetId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async createItem(input: CreateYardPriceSheetItemInput): Promise<YardPriceSheetItem> {
    const sheet = await this.findSheetById(input.tenantId, input.yardPriceSheetId);
    if (!sheet) {
      throw new YardPriceSheetError(404, "YARD_PRICE_SHEET_NOT_FOUND", "not_found", "Yard price sheet was not found.");
    }
    if (this.hasItemKey(input.tenantId, input.yardPriceSheetId, input.name)) {
      throw new YardPriceSheetError(409, "YARD_PRICE_SHEET_ITEM_CONFLICT", "duplicate_item", "An item with this name already exists in the sheet.");
    }
    const now = new Date();
    const item: YardPriceSheetItem = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardPriceSheetId: input.yardPriceSheetId,
      name: input.name,
      pricingMode: input.pricingMode,
      value: input.value,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(item.id, item);
    return item;
  }

  async findItemById(tenantId: string, itemId: string): Promise<YardPriceSheetItem | undefined> {
    const item = this.items.get(itemId);
    return item?.tenantId === tenantId ? item : undefined;
  }

  async updateItem(input: UpdateYardPriceSheetItemInput): Promise<YardPriceSheetItem | undefined> {
    const current = await this.findItemById(input.tenantId, input.itemId);
    if (!current) return undefined;

    if (input.name !== undefined && input.name !== current.name && this.hasItemKey(input.tenantId, current.yardPriceSheetId, input.name)) {
      throw new YardPriceSheetError(409, "YARD_PRICE_SHEET_ITEM_CONFLICT", "duplicate_item", "An item with this name already exists in the sheet.");
    }

    const updated: YardPriceSheetItem = {
      ...current,
      name: input.name ?? current.name,
      pricingMode: input.pricingMode ?? current.pricingMode,
      value: input.value ?? current.value,
      updatedBy: input.updatedBy ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.items.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.sheets.clear();
    this.items.clear();
  }

  private hasSheetKey(tenantId: string, yardId: string, vehicleCategory: string): boolean {
    return [...this.sheets.values()].some(
      (sheet) => sheet.tenantId === tenantId && sheet.yardId === yardId && sheet.vehicleCategory === vehicleCategory,
    );
  }

  private hasItemKey(tenantId: string, sheetId: string, name: string): boolean {
    return [...this.items.values()].some(
      (item) => item.tenantId === tenantId && item.yardPriceSheetId === sheetId && item.name === name,
    );
  }
}