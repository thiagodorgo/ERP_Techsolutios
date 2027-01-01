import type { Request } from "express";

import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { resolveUserNames, type UserNameResolver } from "../core-saas/users/user-name-resolver.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toFieldDispatchDetailDto,
  toFieldDispatchDto,
  toFieldDispatchEventDto,
  toFieldDispatchListDto,
} from "./field-dispatch.dto.js";
import type { FieldDispatchService } from "./field-dispatch.service.js";
import { FieldDispatchVehicleChoiceError } from "./field-dispatch.types.js";

export type FieldDispatchServiceResolver = () => Promise<FieldDispatchService>;

export class FieldDispatchController {
  constructor(
    private readonly resolveService: FieldDispatchServiceResolver,
    private readonly resolveUserName?: UserNameResolver,
  ) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);

    const names = await this.readOperatorNames(actor, result.items.map((item) => item.operatorUserId));
    return { body: toFieldDispatchListDto({ ...result, items: await service.decorateTowVehicles(actor, result.items) }, names) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const { dispatch, replayed } = await service.createOrReplay(actor, request.body ?? {});

    // B-O6R-09 (P3) — a repetição pela mesma chave devolve o despacho já criado com 200 e SEM nova auditoria de criação
    // (a original foi gravada no primeiro pedido).
    if (replayed) {
      return {
        status: 200,
        data: toFieldDispatchDto((await service.decorateTowVehicles(actor, [dispatch]))[0]!),
      };
    }

    await recordRequestAuditBestEffort(request, {
      action: "field_dispatch.created",
      resourceType: "field_dispatch",
      resourceId: dispatch.id,
      outcome: "success",
      severity: "info",
      metadata: {
        workOrderId: dispatch.workOrderId,
        operatorUserId: dispatch.operatorUserId,
        status: dispatch.status,
      },
    });

    return {
      status: 201,
      data: toFieldDispatchDto((await service.decorateTowVehicles(actor, [dispatch]))[0]!),
    };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // B-WO-LEITURA — o detalhe pela porta de leitura: o papel de campo lê só o despacho que o tem como alvo e cuja OS
    // ainda é dele; o resto é o 404 do inexistente.
    const dispatch = await service.getForRead(actor, readRouteParam(request.params.dispatchId));
    const timeline = await service.timeline(actor, dispatch.id);
    const trackingStatus = await service.getOwnTrackingStatus(actor, dispatch);
    const names = await this.readOperatorNames(actor, [
      dispatch.operatorUserId,
      ...timeline.flatMap((event) => (event.actorUserId ? [event.actorUserId] : [])),
    ]);

    return {
      data: {
        ...toFieldDispatchDetailDto((await service.decorateTowVehicles(actor, [dispatch]))[0]!, timeline, names.get(dispatch.operatorUserId), names),
        ...(trackingStatus === undefined ? {} : { trackingStatus }),
      },
    };
  }

  async changeStatus(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const { dispatch, changed } = await service.changeStatusOrNoop(actor, readRouteParam(request.params.dispatchId), request.body ?? {});

    // PRE537-01 — o mesmo status sem texto não mudou nada (no-op do serviço): sem auditoria de mudança de status.
    if (!changed) return { data: toFieldDispatchDto((await service.decorateTowVehicles(actor, [dispatch]))[0]!) };

    await recordRequestAuditBestEffort(request, {
      action: dispatch.status === "cancelled" ? "field_dispatch.cancelled" : "field_dispatch.status_changed",
      resourceType: "field_dispatch",
      resourceId: dispatch.id,
      outcome: "success",
      severity: "info",
      metadata: {
        workOrderId: dispatch.workOrderId,
        operatorUserId: dispatch.operatorUserId,
        status: dispatch.status,
      },
    });

    return {
      data: toFieldDispatchDto((await service.decorateTowVehicles(actor, [dispatch]))[0]!),
    };
  }

  async reassign(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    let dispatch;
    try { dispatch = await service.reassign(actor, readRouteParam(request.params.dispatchId), request.body ?? {}); }
    catch (error) {
      if (error instanceof FieldDispatchVehicleChoiceError) return { status: 409, body: { error: { code: error.code, reason: error.reason, message: error.message, vehicleChoice: error.vehicleChoice } } };
      throw error;
    }

    await recordRequestAuditBestEffort(request, {
      action: "field_dispatch.reassigned",
      resourceType: "field_dispatch",
      resourceId: dispatch.id,
      outcome: "success",
      severity: "info",
      metadata: {
        workOrderId: dispatch.workOrderId,
        operatorUserId: dispatch.operatorUserId,
        status: dispatch.status,
      },
    });

    return {
      data: toFieldDispatchDto((await service.decorateTowVehicles(actor, [dispatch]))[0]!),
    };
  }

  // Ω3-b (R5) — timeline do despacho como rota dedicada (o service.timeline já existia sem rota).
  // Espelha WorkOrderController.timeline; o DTO não vaza tenant_id (field-dispatch.dto.ts).
  async timeline(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // B-WO-LEITURA — a porta de leitura antes da linha do tempo (a mesma do detalhe).
    const dispatch = await service.getForRead(actor, readRouteParam(request.params.dispatchId));
    const events = await service.timeline(actor, dispatch.id);

    return {
      data: events.map(toFieldDispatchEventDto),
    };
  }

  private async readOperatorNames(actor: ReturnType<typeof requireTenantContext>, operatorIds: readonly string[]) {
    // Quem reatribui precisa ver quem está com o despacho; só o nome, e dentro do mesmo alcance.
    const mayName = actor.permissions.includes("users.read") || actor.permissions.includes("field_dispatch:reassign");
    if (!this.resolveUserName || !mayName || operatorIds.length === 0) {
      return new Map<string, string>();
    }
    const userIds = [...new Set(operatorIds)];
    try {
      const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds });
      return await resolveUserNames(this.resolveUserName, actor.tenantId, userIds.filter(
        (id) => canReadUserTarget(reach.actorScope, reach.scopeOf(id), isSamePerson(id, actor.userId)),
      ));
    } catch {
      return new Map<string, string>();
    }
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
