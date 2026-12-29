import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toServiceQuoteDto, toServiceQuoteListDto } from "./service-quote.dto.js";
import type { ServiceQuoteService } from "./service-quote.service.js";

export type ServiceQuoteServiceResolver = () => Promise<ServiceQuoteService>;

export class ServiceQuoteController {
  constructor(private readonly resolveService: ServiceQuoteServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toServiceQuoteListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const { quote: item, replayed } = await service.createOnce(actor, request.body ?? {});
    if (replayed) return { status: 200, data: toServiceQuoteDto(item) };
    // Auditoria: só rastreabilidade não-sensível (nunca o valor bruto? total é dado de negócio, não PII —
    // registramos status/priceSource/total para trilha financeira, sem tokens/paths/tenant externo).
    await recordRequestAuditBestEffort(request, {
      action: "service_quote.created",
      resourceType: "service_quote",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { status: item.status, priceSource: item.priceSource, serviceCatalogId: item.serviceCatalogId },
    });
    return { status: 201, data: toServiceQuoteDto(item) };
  }

  async workOrderYard(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.workOrderYard(actor, request.query as Record<string, unknown>) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.serviceQuoteId));
    return { data: toServiceQuoteDto(await service.forDisplay(actor, item)) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.update(actor, readRouteParam(request.params.serviceQuoteId), (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: "service_quote.updated",
      resourceType: "service_quote",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { status: item.status, priceSource: item.priceSource },
    });
    return { data: toServiceQuoteDto(item) };
  }

  async updateStatus(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.updateStatus(actor, readRouteParam(request.params.serviceQuoteId), (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: `service_quote.${item.status}`,
      resourceType: "service_quote",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { status: item.status },
    });
    return { data: toServiceQuoteDto(item) };
  }

  // Ω3F-4b — aprovar orçamento → cria OS (idempotente). Audita a aprovação (nunca o token de share).
  async approve(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const { quote, workOrderId } = await service.approve(
      actor,
      readRouteParam(request.params.serviceQuoteId),
      (request.body ?? {}) as Record<string, unknown>,
    );
    await recordRequestAuditBestEffort(request, {
      action: "service_quote.approved",
      resourceType: "service_quote",
      resourceId: quote.id,
      outcome: "success",
      severity: "info",
      metadata: { status: quote.status, workOrderId },
    });
    return { data: { ...toServiceQuoteDto(quote), workOrderId } };
  }

  async reject(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.reject(actor, readRouteParam(request.params.serviceQuoteId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "service_quote.rejected",
      resourceType: "service_quote",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { status: item.status },
    });
    return { data: toServiceQuoteDto(item) };
  }

  // Ω3F-4b — compartilhar orçamento: devolve o link ao dono. §2.8: o token NUNCA vai para a auditoria.
  async share(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.share(actor, readRouteParam(request.params.serviceQuoteId));
    await recordRequestAuditBestEffort(request, {
      action: "service_quote.shared",
      resourceType: "service_quote",
      resourceId: readRouteParam(request.params.serviceQuoteId),
      outcome: "success",
      severity: "info",
      metadata: {},
    });
    return { data: { shareToken: result.shareToken, sharePath: result.sharePath } };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
