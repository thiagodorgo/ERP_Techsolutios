import type { WorkOrderActorContext } from "./work-order.types.js";

export const APPROVAL_ENTITY_TYPES = [
  "work_order",
  "checklist_run",
  "evidence",
  "legacy_archive_export",
  // B-LEG-M14-03P — promoção auditada de registro histórico a trabalho vivo (outro administrador decide).
  "legacy_archive_promotion",
  // B-FROTA-COMPRAS (b)/(c), EMENDA 18/12 — cotação de compra (decisão por quem tem purchase_quotes:approve, com
  // segregação) e pedido de compra (decisão do papel finance OU do administrador da organização; ver
  // requiresFinanceDecision em approval.service.ts).
  "purchase_quote",
  "purchase_order",
] as const;

export const APPROVAL_STATUSES = [
  "pending_approval",
  "approved",
  "rejected",
] as const;

export type ApprovalEntityType = (typeof APPROVAL_ENTITY_TYPES)[number];
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export type ApprovalActorContext = WorkOrderActorContext;

export type OperationalApproval = {
  readonly id: string;
  readonly tenantId: string;
  readonly entityType: ApprovalEntityType;
  readonly entityId: string;
  readonly workOrderId?: string;
  readonly recordNumber?: string;
  readonly status: ApprovalStatus;
  readonly requestedByUserId: string;
  readonly requestedAt: Date;
  readonly pendingReason: string;
  readonly decidedByUserId?: string;
  readonly decidedAt?: Date;
  readonly decisionNote?: string;
  readonly rejectionReason?: string;
};

export type RequestOperationalApprovalInput = {
  readonly tenantId: string;
  readonly entityType: ApprovalEntityType;
  readonly entityId: string;
  readonly workOrderId?: string;
  readonly requestedByUserId: string;
  readonly pendingReason: string;
};

export type DecideOperationalApprovalInput = {
  readonly tenantId: string;
  readonly approvalId: string;
  readonly actorUserId: string;
  readonly decision: "approved" | "rejected";
  readonly note?: string;
  readonly reason?: string;
};

// B-APROVACOES-DURAVEIS (item 67) — o contexto da requisição que acompanha a linha durável de auditoria da decisão e da
// recusa (o mesmo que `extractAuditRequestContext` tira da requisição e que a linha de antes, gravada por fora pelo
// controller, já levava). Nenhum texto livre do usuário entra aqui.
export type ApprovalAuditContext = {
  readonly actorEmail?: string;
  readonly requestId?: string;
  readonly correlationId?: string;
  readonly ipAddress?: string;
  readonly userAgent?: string;
};

// A recusa por segregação de função, gravada pelo repositório antes do 403 (B-APROVACOES-DURAVEIS, plano §3.5).
export type RecordApprovalDeniedInput = {
  readonly approval: OperationalApproval;
  readonly actorUserId: string;
  readonly decision: "approved" | "rejected";
};

export type ApprovalAuditEvent = {
  readonly action:
    | "approval.requested"
    | "approval.approved"
    | "approval.rejected"
    // B-O6R-07a (Ω6R-SEC-002) — a RECUSA por segregação de função deixa rastro. Uma tentativa de
    // autoaprovação recusada em silêncio é indistinguível de "ninguém tentou": o padrão que se quer
    // detectar é justamente a repetição.
    | "approval.self_decision_denied";
  readonly tenantId: string;
  readonly actorId: string;
  readonly approvalId: string;
  readonly entityType: ApprovalEntityType;
  readonly entityId: string;
  // `denied` entra com a recusa de SoD. Continua sendo um enum fechado: o auditor lê o desfecho, não
  // um texto livre.
  readonly outcome: "success" | "denied";
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
};

export class ApprovalError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ApprovalError";
  }
}
