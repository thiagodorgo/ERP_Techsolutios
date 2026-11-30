import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toYardPriceSheetDto, toYardPriceSheetItemDto, toYardPriceSheetItemListDto, toYardPriceSheetListDto } from "./yard-price-sheet.dto.js";
import type { YardPriceSheetService } from "./yard-price-sheet.service.js";

export type YardPriceSheetServiceResolver = () => Promise<YardPriceSheetService>;

export class YardPriceSheetController {
  constructor(private readonly resolveService: YardPriceSheetServiceResolver) {}

  async listSheets(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.listSheets(actor, request.query as Record<string, unknown>);
    return { body: toYardPriceSheetListDto(result) };
  }

  async createSheet(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const sheet = await service.createSheet(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "yard_price_sheet.created",
      resourceType: "yard_price_sheet",
      resourceId: sheet.id,
      outcome: "success",
      severity: "info",
      metadata: { yardId: sheet.yardId, vehicleCategory: sheet.vehicleCategory },
    });
    return { status: 201, data: toYardPriceSheetDto(sheet) };
  }

  async getSheet(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const sheet = await service.getSheet(actor, readRouteParam(request.params.sheetId));
    return { data: { ...toYardPriceSheetDto(sheet), items: toYardPriceSheetItemListDto(sheet.items).items } };
  }

  async listItems(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const items = await service.listItems(actor, readRouteParam(request.params.sheetId));
    return { body: toYardPriceSheetItemListDto(items) };
  }

  async createItem(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.createItem(actor, readRouteParam(request.params.sheetId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "yard_price_sheet_item.created",
      resourceType: "yard_price_sheet_item",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { yardPriceSheetId: item.yardPriceSheetId, pricingMode: item.pricingMode },
    });
    return { status: 201, data: toYardPriceSheetItemDto(item) };
  }

  async updateItem(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.updateItem(actor, readRouteParam(request.params.itemId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "yard_price_sheet_item.updated",
      resourceType: "yard_price_sheet_item",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { yardPriceSheetId: item.yardPriceSheetId, pricingMode: item.pricingMode },
    });
    return { data: toYardPriceSheetItemDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}