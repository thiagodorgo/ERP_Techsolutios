import type { Request } from "express";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toProcessNotificationDto } from "./impound.notifications.dto.js";
import type { PresentationService } from "./impound.presentation.service.js";
import { toPresentationDetailDto, toPresentationDto, toPresentationHistoryDto, toPresentationListDto } from "./impound.presentation.dto.js";

export type PresentationServiceResolver = () => Promise<PresentationService>;
export class PresentationController {
  constructor(private readonly resolveService: PresentationServiceResolver) {}
  async list(request: Request) {
    const [service, actor] = await this.resolve(request);
    return { body: toPresentationListDto(await service.list(actor, request.query as Record<string, unknown>)) };
  }
  async detail(request: Request) {
    return { data: toPresentationDetailDto(await this.readEvidence(request)) };
  }
  async history(request: Request) {
    return { data: toPresentationHistoryDto(await this.readEvidence(request)) };
  }
  private async readEvidence(request: Request) {
    const [service, actor] = await this.resolve(request);
    return service.history(actor, readRouteParam(request.params.processId), readRouteParam(request.params.presentationId));
  }
  async create(request: Request) {
    const [service, actor] = await this.resolve(request);
    const result = await service.create(actor, readRouteParam(request.params.processId));
    await this.audit(request, "impound.presentation.created", result.id, result.processId);
    return { status: 201, data: toPresentationDto(result) };
  }
  async complete(request: Request) {
    const [service, actor] = await this.resolve(request);
    const result = await service.complete(actor, readRouteParam(request.params.processId), readRouteParam(request.params.presentationId), request.body ?? {});
    await this.audit(request, "impound.presentation.completed", result.id, result.processId);
    return { data: toPresentationDto(result) };
  }
  async correct(request: Request) {
    const [service, actor] = await this.resolve(request);
    const body = request.body ?? {};
    const createsVersion = request.method === "POST";
    const result = await service.correct(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.presentationId),
      createsVersion ? { ...body, patch: body.patch } : body,
    );
    await recordRequestAuditBestEffort(request, {
      action: "impound.presentation.corrected",
      resourceType: "impound_presentation",
      resourceId: result.id,
      outcome: "success",
      severity: "info",
      metadata: {
        processId: result.processId,
        presentationId: result.id,
        version: result.version,
        ...(createsVersion ? { changedFields: Object.keys(body.patch) } : { previousVersion: result.version - 1 }),
      },
    });
    return { data: toPresentationDto(result) };
  }
  async notify(request: Request) {
    const [service, actor] = await this.resolve(request);
    const notification = await service.notify(actor, readRouteParam(request.params.processId),
      readRouteParam(request.params.presentationId), request.body ?? {});
    return { data: toProcessNotificationDto(notification) };
  }
  async void(request: Request) {
    const [service, actor] = await this.resolve(request);
    const result = await service.void(actor, readRouteParam(request.params.processId), readRouteParam(request.params.presentationId), request.body ?? {});
    await this.audit(request, "impound.presentation.voided", result.id, result.processId);
    return { data: toPresentationDto(result) };
  }
  private async resolve(request: Request) { return [await this.resolveService(), requireTenantContext(request)] as const; }
  private audit(request: Request, action: string, resourceId: string, processId: string) {
    return recordRequestAuditBestEffort(request, { action, resourceType: "impound_presentation", resourceId, outcome: "success", severity: "info", metadata: { processId } });
  }
}
