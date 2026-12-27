import type { Request } from "express";

import {
  isMultipartAttachmentRequest,
  parseMultipartAttachmentRequest,
} from "../attachments/attachment.storage.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toBranchDto, toBranchListDto } from "./branch.dto.js";
import type { BranchService } from "./branch.service.js";
import { BranchError } from "./branch.types.js";
import { SAFE_SVG_MIME_TYPE } from "../evidence/safe-svg.js";

export type BranchServiceResolver = () => Promise<BranchService>;

export class BranchController {
  constructor(private readonly resolveService: BranchServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toBranchListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.create(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "branch.created",
      resourceType: "branch",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, code: item.code, kind: item.kind, status: item.status },
    });
    return { status: 201, data: toBranchDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.branchId));
    return { data: toBranchDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.update(actor, readRouteParam(request.params.branchId), body);
    const deactivating = body.status === "inactive";
    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "branch.deactivated" : "branch.updated",
      resourceType: "branch",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { name: item.name, code: item.code, kind: item.kind, status: item.status },
    });
    return { data: toBranchDto(item) };
  }

  // ---------------------------------------------------------------- B-LEG-M12-11b (logo da filial)

  async uploadLogo(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    if (!isMultipartAttachmentRequest(request)) {
      throw new BranchError(400, "BRANCH_INVALID", "multipart_required", "Logo upload must be a multipart/form-data request with a file field.");
    }
    // SVG é declarável SÓ nesta via; o conteúdo continua decidido pela guarda e pelo gate único.
    const upload = await parseMultipartAttachmentRequest(request, { extraDeclaredMimeTypes: [SAFE_SVG_MIME_TYPE] });
    const { branch, attachment } = await service.uploadLogo(actor, readRouteParam(request.params.branchId), upload);
    // Auditoria com metadados CURADOS (§2.8): nunca storage_key/checksum/file_url/path/base64/binário.
    await recordRequestAuditBestEffort(request, {
      action: "branch.logo_uploaded",
      resourceType: "branch",
      resourceId: branch.id,
      outcome: "success",
      severity: "info",
      metadata: { attachmentId: attachment.id, contentType: attachment.contentType, sizeBytes: attachment.sizeBytes },
    });
    return { data: toBranchDto(branch) };
  }

  async downloadLogo(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const file = await service.getLogoDownload(actor, readRouteParam(request.params.branchId), request.query.attachmentId);
    return { file };
  }

  async downloadLogoByYard(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const file = await service.getLogoDownloadByYard(actor, readRouteParam(request.params.yardId));
    return { file };
  }

  async removeLogo(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const branch = await service.removeLogo(actor, readRouteParam(request.params.branchId));
    await recordRequestAuditBestEffort(request, {
      action: "branch.logo_removed",
      resourceType: "branch",
      resourceId: branch.id,
      outcome: "success",
      severity: "info",
      metadata: {},
    });
    // 200 + DTO (não 204): o client compartilhado (`apiRequest`) sempre faz `response.json()`,
    // e devolver a filial atualizada deixa o front sincronizar `logoAttachmentId` com o servidor.
    return { data: toBranchDto(branch) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
