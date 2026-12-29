// B-LEG-M06-08 08g (conserto d16leofix) — decisão PURO da aprovação, sem banco, para o teste unitário.
// A identidade de quem pediu vive no evento da custódia (actor_id gravado pelo SERVIDOR); aqui só se compara.
import { ImpoundError } from "./impound.types.js";
import type { LegacySaleRegularizationAction } from "./legacy-sale-regularization.types.js";

export type RegularizationRequestEvent = {
  readonly tenantId: string;
  readonly processId: string;
  readonly seq: number;
  readonly action: LegacySaleRegularizationAction;
  readonly requesterId: string; // actor_id do evento REQUESTED (nunca vem do corpo)
  readonly reason: string;
  readonly documentReference: string | null;
};

export type RegularizationApprovalEvent = {
  readonly tenantId: string;
  readonly processId: string;
  readonly requestSeq: number; // seq do REQUESTED que o APPROVED consumiu
};

export type ApproveDecision =
  | { readonly outcome: "approved"; readonly request: RegularizationRequestEvent }
  | { readonly outcome: "refused"; readonly error: ImpoundError };

function refuse(statusCode: number, reason: string, message: string): ApproveDecision {
  return { outcome: "refused", error: new ImpoundError(statusCode, "IMPOUND_CONFLICT", reason, message) };
}

function refuseNotFound(reason: string, message: string): ApproveDecision {
  return { outcome: "refused", error: new ImpoundError(404, "IMPOUND_NOT_FOUND", reason, message) };
}

/**
 * Decide a APROVAÇÃO de uma regularização a partir dos eventos gravados (nunca do corpo).
 * Regras (recusas 404): sem pedido aberto, pedido já usado, pedido de outra ação, pedido de outra
 * organização. Self-approval (quem pediu == quem aprova) é 409 `self_approval_forbidden`.
 */
export function decideApprove(input: {
  readonly actorTenantId: string;
  readonly actorUserId: string;
  readonly processId: string;
  readonly action: LegacySaleRegularizationAction;
  readonly requests: readonly RegularizationRequestEvent[];
  readonly approvals: readonly RegularizationApprovalEvent[];
}): ApproveDecision {
  const mine = input.requests.filter((r) => r.tenantId === input.actorTenantId && r.processId === input.processId);
  const foreign = input.requests.filter((r) => r.tenantId !== input.actorTenantId && r.processId === input.processId);

  if (mine.length === 0) {
    if (foreign.length > 0) {
      return refuseNotFound("other_organization", "A regularização pedida pertence a outra organização.");
    }
    return refuseNotFound("no_open_request", "Não há pedido de regularização aberto para este processo.");
  }

  const consumed = new Set(input.approvals.filter((a) => a.tenantId === input.actorTenantId).map((a) => a.requestSeq));
  const open = mine
    .filter((r) => !consumed.has(r.seq))
    .sort((a, b) => b.seq - a.seq)[0];

  if (!open) {
    return refuseNotFound("request_already_used", "O pedido de regularização já foi usado.");
  }
  if (open.action !== input.action) {
    return refuseNotFound("request_action_mismatch", "A ação da aprovação difere da ação do pedido aberto.");
  }
  if (open.requesterId.toLowerCase() === input.actorUserId.toLowerCase()) {
    return refuse(409, "self_approval_forbidden", "Pedido e aprovação exigem administradores distintos.");
  }
  return { outcome: "approved", request: open };
}