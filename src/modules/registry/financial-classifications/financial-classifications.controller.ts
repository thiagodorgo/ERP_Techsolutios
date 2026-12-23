import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../../core-saas/audit/audit-request-context.js";
import { readDeniedPermissions } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../../core-saas/routes/http.js";
import {
  toClassificationSuggestionDto,
  toClassificationUsageReportDto,
  toCostCenterDto,
  toCostCenterListDto,
  toFinancialCategoryDto,
  toFinancialCategoryListDto,
} from "./financial-classifications.dto.js";
import type { FinancialClassificationService } from "./financial-classifications.service.js";

export type FinancialClassificationServiceResolver = () => Promise<FinancialClassificationService>;

export class FinancialClassificationController {
  constructor(private readonly resolveService: FinancialClassificationServiceResolver) {}

  async listCostCenters(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { body: toCostCenterListDto(await service.listCostCenters(actor, request.query as Record<string, unknown>)) };
  }

  async createCostCenter(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.createCostCenter(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "cost_center.created",
      resourceType: "cost_center",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name },
    });
    return { status: 201, data: toCostCenterDto(item) };
  }

  async getCostCenter(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: toCostCenterDto(await service.getCostCenter(actor, readRouteParam(request.params.costCenterId))) };
  }

  async updateCostCenter(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.updateCostCenter(actor, readRouteParam(request.params.costCenterId), (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: "cost_center.updated",
      resourceType: "cost_center",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, isActive: item.isActive },
    });
    return { data: toCostCenterDto(item) };
  }

  async listCategories(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { body: toFinancialCategoryListDto(await service.listCategories(actor, request.query as Record<string, unknown>)) };
  }

  async createCategory(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.createCategory(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "financial_category.created",
      resourceType: "financial_category",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, kind: item.kind },
    });
    return { status: 201, data: toFinancialCategoryDto(item) };
  }

  async getCategory(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: toFinancialCategoryDto(await service.getCategory(actor, readRouteParam(request.params.financialCategoryId))) };
  }

  async updateCategory(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.updateCategory(actor, readRouteParam(request.params.financialCategoryId), (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: "financial_category.updated",
      resourceType: "financial_category",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, kind: item.kind, isActive: item.isActive },
    });
    return { data: toFinancialCategoryDto(item) };
  }

  // B-LEG-M12-08b-a — leituras agregadas e sugestão (só leitura; sem auditoria de escrita).
  async costCenterUsage(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: toClassificationUsageReportDto(await service.aggregateCostCenterUsage(actor, request.query as Record<string, unknown>)) };
  }

  async originUsage(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: toClassificationUsageReportDto(await service.aggregateOriginUsage(actor, request.query as Record<string, unknown>)) };
  }

  async suggestClassification(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: toClassificationSuggestionDto(await service.suggestClassification(actor, request.query as Record<string, unknown>)) };
  }

  private async resolveServiceWithActor(request: Request) {
    const context = requireTenantContext(request);
    // VOLTA-823 (02a) — o ator leva as negações vigentes para a regra por lado do serviço, como no
    // controller de títulos (financial-title.controller.ts).
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    return [await this.resolveService(), actor] as const;
  }
}