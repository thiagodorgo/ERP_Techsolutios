import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toApprovalDto } from "../work-orders/approval.controller.js";
import { createDefaultLegacyArchiveService, type LegacyArchiveService } from "./legacy-archive.service.js";
import { parseLegacyArchiveFilters, parseLegacyArchiveListInput } from "./legacy-archive.validators.js";

export type LegacyArchiveServiceResolver = () => Promise<LegacyArchiveService>;

export class LegacyArchiveController {
  constructor(private readonly resolveService: LegacyArchiveServiceResolver = createDefaultLegacyArchiveService) {}

  async list(request: Request) {
    const [service, actor] = await this.resolve(request);
    const page = await service.list(actor, parseLegacyArchiveListInput(request.query as Record<string, unknown>));
    return { data: page.records, meta: { next_cursor: page.nextCursor } };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolve(request);
    return { data: await service.get(actor, readRouteParam(request.params.recordId), parseLegacyArchiveFilters(request.query as Record<string, unknown>)) };
  }

  async listAttachments(request: Request) {
    const [service, actor] = await this.resolve(request);
    return { data: await service.listAttachments(actor, readRouteParam(request.params.recordId), parseLegacyArchiveFilters(request.query as Record<string, unknown>)) };
  }

  async downloadAttachment(request: Request) {
    const [service, actor] = await this.resolve(request);
    return { file: await service.downloadAttachment(
      actor,
      readRouteParam(request.params.recordId),
      readRouteParam(request.params.attachmentId),
      parseLegacyArchiveFilters(request.query as Record<string, unknown>),
    ) };
  }

  async requestExportApproval(request: Request) {
    const [service, actor] = await this.resolve(request);
    const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
    const result = await service.requestExportApproval(actor, parseLegacyArchiveFilters(body), body.purpose);
    return { status: result.approval ? 201 : 200, data: { approval: result.approval ? toApprovalDto(result.approval) : null, record_count: result.recordCount } };
  }

  async export(request: Request) {
    const [service, actor] = await this.resolve(request);
    const query = request.query as Record<string, unknown>;
    const approvalId = typeof query.approval_id === "string" ? query.approval_id : undefined;
    const result = await service.export(actor, parseLegacyArchiveFilters(query), approvalId);
    return {
      file: {
        body: Buffer.from(JSON.stringify({ data: result.records }), "utf8"),
        fileName: "arquivo-sistema-antigo.json",
      },
    };
  }

  private resolve(request: Request) {
    return Promise.all([this.resolveService(), Promise.resolve(requireTenantContext(request))]);
  }
}
