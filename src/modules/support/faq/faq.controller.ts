import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../../core-saas/routes/http.js";
import { toFaqDto, toFaqListDto } from "./faq.dto.js";
import type { FaqService } from "./faq.service.js";

export type FaqServiceResolver = () => Promise<FaqService>;

export class FaqController {
  constructor(private readonly resolveService: FaqServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toFaqListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "faq.created",
      resourceType: "faq_item",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { topic: item.topic, isGlobal: item.tenantId === null },
    });

    return { status: 201, data: toFaqDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.faqId));
    return { data: toFaqDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.faqId), body);

    await recordRequestAuditBestEffort(request, {
      action: body.is_active === false || body.isActive === false ? "faq.deactivated" : "faq.updated",
      resourceType: "faq_item",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { topic: item.topic, isGlobal: item.tenantId === null },
    });

    return { data: toFaqDto(item) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}