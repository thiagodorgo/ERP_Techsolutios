import type { Request } from "express";

import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { resolveUserNames, type UserNameResolver } from "../core-saas/users/user-name-resolver.js";
import { extractAuditRequestContext } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { ApprovalService } from "./approval.service.js";
import { createDefaultApprovalService } from "./approval.service.js";
import type { ApprovalActorContext, ApprovalAuditContext, OperationalApproval } from "./approval.types.js";

export type ApprovalServiceResolver = () => Promise<ApprovalService>;

export class ApprovalController {
  constructor(
    private readonly resolveService: ApprovalServiceResolver = createDefaultApprovalService,
    private readonly resolveUserName?: UserNameResolver,
  ) {}

  async listPending(request: Request) {
    const [service, actor] = await this.resolveWithActor(request);
    const approvals = await service.listPending(actor, request.query as Record<string, unknown>);
    return { data: await this.toDtos(actor, approvals) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveWithActor(request);
    const approval = await service.get(actor, readRouteParam(request.params.approvalId));
    const [data] = await this.toDtos(actor, [approval]);
    return { data };
  }

  async approve(request: Request) {
    const [service, actor] = await this.resolveWithActor(request);
    const approval = await service.approve(
      actor,
      readRouteParam(request.params.approvalId),
      request.body ?? {},
      auditContextOf(request),
    );
    const [data] = await this.toDtos(actor, [approval]);
    return { data };
  }

  async reject(request: Request) {
    const [service, actor] = await this.resolveWithActor(request);
    const approval = await service.reject(
      actor,
      readRouteParam(request.params.approvalId),
      request.body ?? {},
      auditContextOf(request),
    );
    const [data] = await this.toDtos(actor, [approval]);
    return { data };
  }

  private async toDtos(actor: ApprovalActorContext, approvals: readonly OperationalApproval[]) {
    const names = await this.readVisibleNames(actor, approvals);
    return approvals.map((approval) => toApprovalDto(approval, names));
  }

  private async readVisibleNames(actor: ApprovalActorContext, approvals: readonly OperationalApproval[]) {
    if (!this.resolveUserName || !actor.permissions.includes("users.read") || approvals.length === 0) {
      return new Map<string, string>();
    }
    const userIds = [...new Set(approvals.flatMap(({ requestedByUserId, decidedByUserId }) =>
      decidedByUserId ? [requestedByUserId, decidedByUserId] : [requestedByUserId],
    ))];
    try {
      const reach = await resolveUsersReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds });
      const visibleIds = userIds.filter((id) =>
        canReadUserTarget(reach.actorScope, reach.scopeOf(id), isSamePerson(id, actor.userId)),
      );
      return await resolveUserNames(this.resolveUserName, actor.tenantId, visibleIds);
    } catch {
      // A projeção é opcional. Uma falha de alcance omite os nomes, inclusive na resposta de uma decisão já gravada.
      return new Map<string, string>();
    }
  }

  private resolveWithActor(request: Request) {
    return Promise.all([this.resolveService(), Promise.resolve(requireTenantContext(request))]);
  }

}

// B-APROVACOES-DURAVEIS (plano §3.5) — a auditoria da decisão e da recusa deixou de ser gravada aqui, por fora e depois do
// fato: ela nasce na transação da decisão (ou, na recusa, numa transação própria antes do 403). O controller só entrega o
// contexto da requisição, os mesmos campos que a linha de antes levava.
function auditContextOf(request: Request): ApprovalAuditContext {
  const context = extractAuditRequestContext(request);
  return {
    actorEmail: context.actorEmail,
    requestId: context.requestId,
    correlationId: context.correlationId,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
  };
}

export function toApprovalDto(approval: OperationalApproval, names?: ReadonlyMap<string, string>) {
  return {
    id: approval.id,
    entity_type: approval.entityType,
    entity_id: approval.entityId,
    work_order_id: approval.workOrderId ?? null,
    status: approval.status,
    requested_by: approval.requestedByUserId,
    requested_by_name: names?.get(approval.requestedByUserId) ?? null,
    record_number: approval.recordNumber ?? null,
    requested_at: approval.requestedAt.toISOString(),
    pending_reason: approval.pendingReason,
    decided_by: approval.decidedByUserId ?? null,
    decided_by_name: approval.decidedByUserId ? names?.get(approval.decidedByUserId) ?? null : null,
    decided_at: approval.decidedAt?.toISOString() ?? null,
    note: approval.decisionNote ?? null,
    reason: approval.rejectionReason ?? null,
    safe_message:
      approval.status === "pending_approval"
        ? "Aprovação pendente."
        : approval.status === "approved"
          ? "Aprovação registrada."
          : "Reprovação registrada.",
  };
}
