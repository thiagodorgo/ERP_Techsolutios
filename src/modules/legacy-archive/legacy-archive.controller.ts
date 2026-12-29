import type { Request } from "express";

import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { createDefaultTenantSettingService } from "../tenant-settings/tenant-setting.service.js";
import { TenantSettingError } from "../tenant-settings/tenant-setting.types.js";
import { FINANCIAL_ARCHIVE_SCREEN_PARAM } from "../navigation/screen-access.registry.js";
import { toApprovalDto } from "../work-orders/approval.controller.js";
import { createDefaultLegacyArchiveService, type LegacyArchiveService } from "./legacy-archive.service.js";
import { createDefaultLegacyProcessPhotoService, type LegacyProcessPhotoService } from "./legacy-process-photos.js";
import { FINANCE_ARCHIVE_PROJECTED_SOURCES, LegacyArchiveValidationError, parseLegacyArchiveDetailInput, parseLegacyArchiveFilters, parseLegacyArchiveListInput, parseLegacyArchiveSummaryInput, parseLegacyM02MediaCounterQuery } from "./legacy-archive.validators.js";

export type LegacyArchiveServiceResolver = () => Promise<LegacyArchiveService>;
export type LegacyProcessPhotoServiceResolver = () => Promise<LegacyProcessPhotoService>;
export type LegacyArchiveTimezoneResolver = (actor: AuthenticatedActor) => Promise<string>;

export class LegacyArchiveController {
  constructor(
    private readonly resolveService: LegacyArchiveServiceResolver = createDefaultLegacyArchiveService,
    private readonly resolveTimezone: LegacyArchiveTimezoneResolver = resolveOrganizationTimezone,
    private readonly resolveProcessPhotoService: LegacyProcessPhotoServiceResolver = createDefaultLegacyProcessPhotoService,
  ) {}

  async list(request: Request) {
    const [service, actor, timeZone] = await this.resolve(request);
    const financialProjection = request.query.screen === FINANCIAL_ARCHIVE_SCREEN_PARAM;
    const input = parseLegacyArchiveListInput(financialProjection ? { ...request.query, screen: "yard" } : request.query, timeZone);
    if (financialProjection && !FINANCE_ARCHIVE_PROJECTED_SOURCES.has(input.sourceTable)) {
      throw new LegacyArchiveValidationError("source_not_allowed_for_screen");
    }
    const page = await service.list(actor, input);
    return { data: page.records, meta: { next_cursor: page.nextCursor, total: page.total } };
  }

  async summary(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    const financialProjection = request.query.screen === FINANCIAL_ARCHIVE_SCREEN_PARAM;
    const input = parseLegacyArchiveSummaryInput(financialProjection ? { ...request.query, screen: "yard" } : request.query);
    return { data: await service.summary(actor, { ...input, financialProjection }) };
  }

  async get(request: Request) {
    const [service, actor, timeZone] = await this.resolve(request);
    return { data: await service.get(actor, readRouteParam(request.params.recordId), parseLegacyArchiveDetailInput(request.query as Record<string, unknown>, timeZone)) };
  }

  // B-LEG-M02-15b-fix (PR-2) — 13ª rota, sem a chave de tela (query de origem, não de tela).
  async mediaCounters(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    return { data: await service.mediaCounters(actor, parseLegacyM02MediaCounterQuery(request.query as Record<string, unknown>)) };
  }

  // B-LEG-M02-15c — vistorias antigas vinculadas ao processo: somente leitura, allowlist do acervo.
  async listProcessInspections(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    return { data: await service.listProcessInspections(actor, readRouteParam(request.params.processId)) };
  }

  async listProcessMedia(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    return { data: await service.listProcessMedia(actor, readRouteParam(request.params.processId)) };
  }

  async downloadProcessMedia(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();
    return { file: await service.downloadProcessMedia(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.attachmentId),
    ) };
  }

  async listAttachments(request: Request) {
    const [service, actor, timeZone] = await this.resolve(request);
    return { data: await service.listAttachments(actor, readRouteParam(request.params.recordId), parseLegacyArchiveFilters(request.query as Record<string, unknown>, timeZone)) };
  }

  async downloadAttachment(request: Request) {
    const [service, actor, timeZone] = await this.resolve(request);
    return { file: await service.downloadAttachment(
      actor,
      readRouteParam(request.params.recordId),
      readRouteParam(request.params.attachmentId),
      parseLegacyArchiveFilters(request.query as Record<string, unknown>, timeZone),
    ) };
  }

  async listProcessPhotos(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveProcessPhotoService();
    return { data: await service.list(actor, readRouteParam(request.params.processId)) };
  }

  async downloadProcessPhoto(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveProcessPhotoService();
    return { file: await service.open(actor, readRouteParam(request.params.processId), readRouteParam(request.params.photoId)) };
  }

  async requestExportApproval(request: Request) {
    const [service, actor, timeZone] = await this.resolve(request);
    const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
    const result = await service.requestExportApproval(actor, parseLegacyArchiveFilters(body, timeZone), body.purpose);
    return { status: result.approval ? 201 : 200, data: { approval: result.approval ? toApprovalDto(result.approval) : null, record_count: result.recordCount } };
  }

  async export(request: Request) {
    const [service, actor, timeZone] = await this.resolve(request);
    const query = request.query as Record<string, unknown>;
    const approvalId = typeof query.approval_id === "string" ? query.approval_id : undefined;
    const result = await service.export(actor, parseLegacyArchiveFilters(query, timeZone), approvalId);
    return {
      file: {
        body: Buffer.from(JSON.stringify({ data: result.records }), "utf8"),
        fileName: "arquivo-sistema-antigo.json",
      },
    };
  }

  private resolve(request: Request) {
    const actor = requireTenantContext(request);
    return Promise.all([this.resolveService(), Promise.resolve(actor), this.resolveTimezone(actor)]);
  }
}

async function resolveOrganizationTimezone(actor: AuthenticatedActor): Promise<string> {
  const service = await createDefaultTenantSettingService();
  try {
    return (await service.get(actor, "organization.timezone")).value;
  } catch (error) {
    if (error instanceof TenantSettingError && error.statusCode === 404) return BUSINESS_TIMEZONE;
    throw error;
  }
}
