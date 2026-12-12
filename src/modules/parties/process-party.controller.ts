import type { Request } from "express";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toProcessPartyDto } from "./process-party.dto.js";
import type { ProcessPartyService } from "./process-party.service.js";

export type ProcessPartyServiceResolver = () => Promise<ProcessPartyService>;

export class ProcessPartyController {
  constructor(private readonly resolve: ProcessPartyServiceResolver) {}
  private actor(req: Request) { return requireTenantContext(req); }

  async list(req: Request) {
    const s = await this.resolve(), a = this.actor(req);
    const entries = await s.list(a, readRouteParam(req.params.processId));
    const personal = a.permissions.includes("parties:read_personal");
    const names = personal
      ? await s.recordedByNames(a.tenantId, entries.map((entry) => entry.role.createdBy).filter((id): id is string => Boolean(id)))
      : new Map<string, string>();
    return {
      data: entries.map((entry) => toProcessPartyDto(entry, personal, personal ? (entry.role.createdBy ? names.get(entry.role.createdBy) ?? null : null) : null)),
    };
  }

  async insights(req: Request) {
    const s = await this.resolve(), a = this.actor(req);
    return { data: await s.insights(a, readRouteParam(req.params.processId)) };
  }

  async register(req: Request) {
    const s = await this.resolve(), a = this.actor(req);
    const entry = await s.register(a, readRouteParam(req.params.processId), req.body ?? {});
    return { status: 201, data: toProcessPartyDto(entry, a.permissions.includes("parties:read_personal")) };
  }

  async end(req: Request) {
    const s = await this.resolve(), a = this.actor(req);
    const role = await s.end(a, readRouteParam(req.params.processId), readRouteParam(req.params.roleId));
    return { data: { id: role.id, processId: role.processId, partyId: role.partyId, role: role.role, endedAt: role.endedAt?.toISOString() ?? null } };
  }
}
