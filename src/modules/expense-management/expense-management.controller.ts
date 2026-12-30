import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toExpenseCategoryDto,
  toExpenseItemDto,
  toExpensePolicyDto,
  toExpenseReportDto,
  toExpenseReviewDto,
  toOwnReportSituationDto,
  toListDto,
  toSyncExpenseActionsDto,
} from "./expense-management.dto.js";
import type { ExpenseManagementService } from "./expense-management.service.js";

export type ExpenseManagementServiceResolver = () => Promise<ExpenseManagementService>;

export class ExpenseManagementController {
  constructor(private readonly resolveService: ExpenseManagementServiceResolver) {}

  async listPolicies(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return {
      body: toListDto(await service.listPolicies(actor, request.query as Record<string, unknown>), toExpensePolicyDto),
    };
  }

  async writePolicy(request: Request, previousId?: string) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const policy = await service.writePolicy(actor, request.body ?? {}, previousId);
    await recordRequestAuditBestEffort(request, {
      action: previousId ? "expense_policy.versioned" : "expense_policy.created",
      resourceType: "expense_policy", resourceId: policy.id, outcome: "success", severity: "info",
    });
    return { status: 201, data: toExpensePolicyDto(policy) };
  }

  async listCategories(request: Request) {
    const [service] = await this.resolveServiceWithActor(request);
    return {
      body: toListDto(service.listCategories(), toExpenseCategoryDto),
    };
  }

  async listReports(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const query = request.query as Record<string, unknown>;
    if (query.view === "own") {
      return { body: toListDto(await service.listOwnReportSituations(actor, query), toOwnReportSituationDto) };
    }
    if (query.view === "field") {
      const result = await service.listFuelExpenses(actor, query);
      return {
        body: {
          ...toListDto(result, (row) => ({ ...row, spentAt: row.spentAt.toISOString() })),
          summary: result.summary,
        },
      };
    }
    if (query.view === "fuel") {
      const result = await service.listFuelExpenses(actor, query);
      return {
        body: toListDto(result, ({ id, reportId, spentAt, amount, currency, yardId }) => ({
          id, reportId, spentAt: spentAt.toISOString(), amount, currency, yardId,
        })),
      };
    }
    return {
      body: toListDto(await service.listReports(actor, query), toExpenseReportDto),
    };
  }

  async createReport(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const report = await service.createReport(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "expense_report.created",
      resourceType: "expense_report",
      resourceId: report.id,
      outcome: "success",
      severity: "info",
      metadata: { status: report.status },
    });

    return { status: 201, data: toExpenseReportDto(report) };
  }

  async getReport(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    if (request.query.view === "review") {
      return { data: toExpenseReviewDto(await service.reviewReport(actor, readRouteParam(request.params.reportId))) };
    }
    return {
      data: toExpenseReportDto(await service.getReport(actor, readRouteParam(request.params.reportId))),
    };
  }

  async updateReport(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const report = await service.updateReport(actor, readRouteParam(request.params.reportId), request.body ?? {});
    return { data: toExpenseReportDto(report) };
  }

  async addItem(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.addItem(actor, readRouteParam(request.params.reportId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "expense_item.created",
      resourceType: "expense_item",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { reportId: item.reportId, categoryKey: item.categoryKey },
    });

    return { status: 201, data: toExpenseItemDto(item) };
  }

  async submitReport(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const report = await service.submitReport(actor, readRouteParam(request.params.reportId));
    await recordRequestAuditBestEffort(request, {
      action: "expense_report.submitted",
      resourceType: "expense_report",
      resourceId: report.id,
      outcome: "success",
      severity: "info",
      metadata: { status: report.status },
    });

    return { data: toExpenseReportDto(report) };
  }

  async approveReportAsManager(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const report = await service.approveReportAsManager(actor, readRouteParam(request.params.reportId));
    await recordRequestAuditBestEffort(request, {
      action: "expense_report.approved_manager", resourceType: "expense_report", resourceId: report.id,
      outcome: "success", severity: "info", metadata: { status: report.status },
    });
    return { data: toExpenseReportDto(report) };
  }

  async decideReport(request: Request, decision: "return" | "reject" | "approve_finance") {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const review = await service.decideReport(actor, readRouteParam(request.params.reportId), decision, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: `expense_report.${review.report.status}`, resourceType: "expense_report", resourceId: review.report.id,
      outcome: "success", severity: "info", metadata: { status: review.report.status },
    });
    return { data: toExpenseReviewDto(review) };
  }

  async syncExpenseActions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.syncExpenseActions(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "expense_report.synced_from_mobile",
      resourceType: "mobile_action_receipts",
      resourceId: "batch",
      outcome: "success",
      severity: "info",
      metadata: { count: result.results.length },
    });
    for (const { type, status, replayed, resultRef } of result.results) {
      if (type !== "expense_item.withdraw" || status !== "processed" || replayed || !resultRef) continue;
      await recordRequestAuditBestEffort(request, {
        action: "expense_item.withdrawn", resourceType: "expense_item", resourceId: resultRef,
        outcome: "success", severity: "warning", metadata: { status: "withdrawn" },
      });
    }

    return { data: toSyncExpenseActionsDto(result) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
