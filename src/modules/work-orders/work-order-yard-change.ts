import type { AuditRequestContext } from "../core-saas/audit/audit-request-context.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { WorkOrderError, type WorkOrder, type WorkOrderStatus } from "./work-order.types.js";

// B-REQUISITOS-DE-CRIACAO (F3) — completar e trocar o pátio da OS é UMA unidade: o pátio novo e a pessoa são travados, depois a
// OS; a conferência, a gravação, o evento e a auditoria ficam todos, ou nada fica. Aqui moram só os tipos e as recusas.

export const WORK_ORDER_YARD_REASON_MAX = 500;

export type ChangeWorkOrderYardUnitInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly actorUserId: string;
  readonly yardId: string;
};

export type WriteWorkOrderYardInput = {
  readonly fromYardId: string | null;
  readonly toYardId: string;
  readonly reason?: string;
  readonly audit: AuditRequestContext;
};

export type ChangeWorkOrderYardUnit = {
  /** A OS sob trava; ausente quando não existe nesta organização. */
  readonly workOrder?: {
    readonly code: string;
    readonly status: WorkOrderStatus;
    readonly yard: { readonly id: string; readonly name: string } | null;
  };
  /** O alcance lido dentro da transação; `undefined` só no servidor em memória, que não o grava. */
  readonly reach?: EffectiveUserAccessScope;
  /** A recusa do pátio novo, guardada: quem não alcança a OS responde 404 antes dela. */
  readonly newYardRefusal?: WorkOrderError;
  /** A OS como está, para o pedido que não muda nada. */
  read(): Promise<WorkOrder>;
  write(input: WriteWorkOrderYardInput): Promise<WorkOrder>;
};

export type ChangeWorkOrderYardResult =
  | { readonly kind: "ok"; readonly workOrder: WorkOrder; readonly changed: boolean }
  | { readonly kind: "yard_changed"; readonly currentYard: { readonly id: string; readonly name: string } | null };

export const WORK_ORDER_YARD_CHANGED_MESSAGE = "O pátio desta ordem de serviço mudou enquanto você editava. Confira e salve de novo.";

export function yardChangeFieldForbiddenError(): WorkOrderError {
  return new WorkOrderError(403, "FORBIDDEN", "work_order_yard_office_only", "Trocar o pátio da ordem de serviço é feito pelo escritório.");
}

export function yardExpectedRequiredError(): WorkOrderError {
  return new WorkOrderError(400, "WORK_ORDER_INVALID", "expected_yard_id_required", "Informe o pátio que você viu antes de salvar.");
}

export function yardChangeReasonError(): WorkOrderError {
  return new WorkOrderError(422, "WORK_ORDER_UNPROCESSABLE", "yard_change_reason_required", "Explique por que o pátio está sendo trocado.");
}

export function yardChangeClosedError(): WorkOrderError {
  return new WorkOrderError(409, "WORK_ORDER_CONFLICT", "yard_change_closed_work_order", "Ordem de serviço encerrada não troca de pátio.");
}

export function yardChangeBusyError(): WorkOrderError {
  return new WorkOrderError(503, "WORK_ORDER_UNAVAILABLE", "work_order_yard_busy", "Não foi possível trocar o pátio agora. Nada foi gravado. Tente de novo.");
}

export function yardFilterForbiddenError(): WorkOrderError {
  return new WorkOrderError(403, "FORBIDDEN", "yard_filter_requires_whole_company", "A lista sem pátio é de quem vê a empresa inteira.");
}
