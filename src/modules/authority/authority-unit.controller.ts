import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toAuthorityUnitDto, toAuthorityUnitListDto } from "./authority-unit.dto.js";
import type { AuthorityUnitService } from "./authority-unit.service.js";
import type { AuthorityUnitActorContext } from "./authority-unit.types.js";
import { parseUnitIdParam, parseUnitListQuery } from "./authority-unit.validators.js";

export type AuthorityUnitServiceResolver = () => Promise<AuthorityUnitService>;

// B-LEG-M09-02 — controller do CRUD de unidades (console /api/v1). O ator vem SEMPRE do contexto de
// tenant autenticado (claims); `tenant_id` no corpo é IGNORADO (A-12). Escritas são auditadas (Ω4C)
// com allowlist §2 item 8: só {kind, isActive} + o id do recurso — nunca nome completo do órgão em
// metadados? O nome da unidade é dado cadastral do console autenticado (não é PII de proprietário);
// ainda assim o metadata fica mínimo: kind/status.
export class AuthorityUnitController {
  constructor(private readonly resolveService: AuthorityUnitServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolve(request);
    const filter = parseUnitListQuery((request.query ?? {}) as Record<string, unknown>);
    const units = await service.list(actor, filter);
    return { body: toAuthorityUnitListDto(units) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolve(request);
    const unit = await service.create(actor, (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: "authority_unit.created",
      resourceType: "authority_unit",
      resourceId: unit.id,
      outcome: "success",
      severity: "info",
      metadata: { kind: unit.kind, isActive: unit.isActive },
    });
    return { status: 201, body: { data: toAuthorityUnitDto(unit) } };
  }

  async listUnitYards(request: Request) {
    const [service, actor] = await this.resolve(request);
    return { data: await service.listUnitYards(actor, request.params.unitId) };
  }

  async replaceUnitYards(request: Request) {
    const [service, actor] = await this.resolve(request);
    return { data: await service.replaceUnitYards(actor, request.params.unitId, request.body) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolve(request);
    const unit = await service.get(actor, parseUnitIdParam(request.params.unitId));
    return { body: { data: toAuthorityUnitDto(unit) } };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolve(request);
    const id = parseUnitIdParam(readRouteParam(request.params.unitId));
    const unit = await service.update(actor, id, (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: "authority_unit.updated",
      resourceType: "authority_unit",
      resourceId: unit.id,
      outcome: "success",
      severity: "info",
      metadata: { kind: unit.kind, isActive: unit.isActive },
    });
    return { body: { data: toAuthorityUnitDto(unit) } };
  }

  private async resolve(request: Request): Promise<readonly [AuthorityUnitService, AuthorityUnitActorContext]> {
    const context = requireTenantContext(request);
    return [await this.resolveService(), { tenantId: context.tenantId, userId: context.userId }] as const;
  }
}
