import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import type { FinancialYardStampService } from "./financial-yard-stamp.service.js";
import type { StampActor } from "./financial-yard-stamp.types.js";

export type FinancialYardStampServiceResolver = () => Promise<FinancialYardStampService>;

export class FinancialYardStampController {
  constructor(private readonly resolveService: FinancialYardStampServiceResolver) {}

  private async actor(request: Request): Promise<StampActor> {
    const context = requireTenantContext(request);
    return { tenantId: context.tenantId, userId: context.userId, permissions: context.permissions };
  }

  async pending(request: Request) {
    const service = await this.resolveService();
    const actor = await this.actor(request);
    const data = request.query.view === "records"
      ? await service.listPendingRecords(actor, request.query)
      : await service.listPending(actor, request.query.type, request.query.account_id);
    return { status: 200, data };
  }

  async list(request: Request) {
    const service = await this.resolveService();
    return { status: 200, data: await service.listAppliedBatches(await this.actor(request), request.query) };
  }

  async create(request: Request) {
    const service = await this.resolveService();
    const result = await service.createBatch(await this.actor(request), (request.body ?? {}) as Record<string, unknown>);
    return { status: 201, data: result };
  }

  async get(request: Request) {
    const service = await this.resolveService();
    const batch = await service.getBatch(await this.actor(request), String(request.params.batchId ?? ""));
    return { status: 200, data: batch };
  }

  async exclude(request: Request) {
    const service = await this.resolveService();
    const result = await service.exclude(await this.actor(request), String(request.params.batchId ?? ""), (request.body ?? {}) as Record<string, unknown>);
    return { status: 200, data: result };
  }

  async apply(request: Request) {
    const service = await this.resolveService();
    const result = await service.apply(await this.actor(request), String(request.params.batchId ?? ""), (request.body ?? {}) as Record<string, unknown>);
    return { status: 200, data: result };
  }

  async undo(request: Request) {
    const service = await this.resolveService();
    const result = await service.undo(await this.actor(request), String(request.params.batchId ?? ""), (request.body ?? {}) as Record<string, unknown>);
    return { status: 200, data: result };
  }
}
