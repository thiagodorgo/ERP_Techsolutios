import type { Request } from "express";

import { applyItemTerms, formatHundredths, toHundredths } from "../charging/charge.item-terms.js";
import { parseInformedQuantity } from "../charging/charge.validators.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { createDefaultServiceCatalogService } from "../service-catalog/service-catalog.service.js";
import { toTariffDto, toTariffListDto } from "./tariff.dto.js";
import type { TariffService } from "./tariff.service.js";
import { TariffError } from "./tariff.types.js";

export type TariffServiceResolver = () => Promise<TariffService>;

export class TariffController {
  constructor(private readonly resolveService: TariffServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toTariffListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "tariff.created",
      resourceType: "tariff",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { priceTableId: item.priceTableId, status: item.status },
    });
    return { status: 201, data: toTariffDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.tariffId));
    const data = toTariffDto(item);
    const rawQuantity = request.query.example_quantity;
    if (rawQuantity === undefined) return { data };

    const informedQuantity = parseInformedQuantity(rawQuantity, "example_quantity");
    if (Number(informedQuantity) <= 0 || (item.billingMode === "UNIT" && !Number.isInteger(Number(informedQuantity)))) {
      throw new TariffError(400, "TARIFF_INVALID", "invalid_quantity", "The example quantity must be positive and a whole number for UNIT.");
    }
    if (!item.serviceCatalogId || !item.billingMode || item.billingMode === "AMOUNT") {
      return { data: { ...data, example: null } };
    }

    const catalog = await createDefaultServiceCatalogService();
    const terms = await catalog.get(actor, item.serviceCatalogId);
    const unitAmount = formatHundredths(toHundredths(item.unitPrice));
    try {
      const { chargedQuantity, franchiseApplied, capApplied, capReached, totalAmount } = applyItemTerms({
        billingMode: item.billingMode,
        informedQuantity,
        franchise: terms.freeAllowance,
        itemCap: terms.quantityCap,
        unitAmount,
        capBase: 0,
      });
      return {
        data: {
          ...data,
          example: { informedQuantity, chargedQuantity, franchiseApplied, capApplied, capReached, unitAmount, totalAmount },
        },
      };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new TariffError(422, "TARIFF_INVALID", "example_amount_out_of_range", "The example amount is out of range.");
    }
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.tariffId), body);
    const deactivating = body.is_active === false || body.isActive === false;
    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "tariff.deactivated" : "tariff.updated",
      resourceType: "tariff",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { priceTableId: item.priceTableId, status: item.status },
    });
    return { data: toTariffDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
