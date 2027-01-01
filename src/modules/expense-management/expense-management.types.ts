import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const EXPENSE_REPORT_STATUSES = [
  "draft",
  "sync_pending",
  "ready_to_submit",
  "submitted",
  "under_review",
  "returned",
  "approved_manager",
  "approved_finance",
  "rejected",
  "scheduled_for_payment",
  "paid",
  "cancelled",
] as const;

export const EXPENSE_POLICY_STATUSES = ["draft", "active", "paused", "archived"] as const;
export const EXPENSE_RECEIPT_UPLOAD_STATUSES = ["local", "pending_upload", "uploading", "uploaded", "failed"] as const;
export const MOBILE_ACTION_RECEIPT_STATUSES = ["processed", "failed", "conflict"] as const;

export type ExpenseReportStatus = (typeof EXPENSE_REPORT_STATUSES)[number];
export type ExpensePolicyStatus = (typeof EXPENSE_POLICY_STATUSES)[number];
export type ExpenseReceiptUploadStatus = (typeof EXPENSE_RECEIPT_UPLOAD_STATUSES)[number];
export type MobileActionReceiptStatus = (typeof MOBILE_ACTION_RECEIPT_STATUSES)[number];
export type ExpenseJsonRecord = Record<string, unknown>;

export type ExpenseActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type ExpensePolicy = {
  readonly id: string;
  readonly tenantId: string;
  readonly version: string;
  readonly name: string;
  readonly status: ExpensePolicyStatus;
  readonly categoryRules: ExpenseJsonRecord;
  readonly limits: ExpenseJsonRecord;
  readonly approvalRules: ExpenseJsonRecord;
  readonly receiptRules: ExpenseJsonRecord;
  readonly effectiveFrom: Date;
  readonly effectiveTo?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type WriteExpensePolicyInput = {
  readonly tenantId: string;
  readonly previousId?: string;
  readonly name: string;
  readonly categoryRules: ExpenseJsonRecord;
  readonly limits: ExpenseJsonRecord;
};

export type ExpenseCategory = {
  readonly key: string;
  readonly label: string;
  readonly receiptRequired: boolean;
  readonly defaultLimit?: number;
};

export type ExpenseReport = {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeUserId: string;
  readonly status: ExpenseReportStatus;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly origin: string;
  readonly workOrderId?: string;
  readonly projectId?: string;
  readonly costCenter?: string;
  readonly city?: string;
  readonly advanceAmount: number;
  readonly totalAmount: number;
  readonly reimbursementAmount: number;
  readonly currency: string;
  readonly policyVersion?: string;
  readonly createdBy: string;
  readonly submittedAt?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** Só os gastos que valem. Total, envio, avaliação e conta leem daqui. */
  readonly items: readonly ExpenseItem[];
  /** Gastos que o autor retirou depois de uma devolução: histórico, fora de toda soma. */
  readonly withdrawnItems: readonly ExpenseItem[];
};

export function expenseReportBalance(totalAmount: number, advanceAmount: number) {
  // Os valores do RDV têm a escala NUMERIC(20, 6) no banco.
  const balance = Number((totalAmount - advanceAmount).toFixed(6));
  return {
    reimbursementAmount: Math.max(0, balance),
    advanceReturnAmount: Math.max(0, -balance),
  };
}

export type ExpenseItem = {
  readonly id: string;
  readonly tenantId: string;
  readonly reportId: string;
  readonly categoryKey: string;
  readonly spentAt: Date;
  readonly city?: string;
  readonly vendorName?: string;
  readonly amount: number;
  readonly currency: string;
  readonly km?: number;
  readonly notes?: string;
  readonly policyFlags?: ExpenseJsonRecord;
  readonly vehicleId?: string;
  readonly fuelLiters?: string;
  readonly odometerKm?: string;
  readonly damageDescription?: string;
  readonly maintenanceDescription?: string;
  readonly fleetEffectKind?: "fuel_log" | "damage" | "maintenance_order";
  readonly fleetEffectId?: string;
  readonly withdrawal?: { readonly withdrawnAt: Date; readonly withdrawnBy: string; readonly reason: string };
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type WithdrawExpenseItemInput = {
  readonly tenantId: string;
  readonly reportId: string;
  readonly itemId: string;
  readonly actorUserId: string;
  readonly reason: string;
  readonly withdrawnAt: Date;
  readonly financeEnabled: boolean;
};

export type ExpenseEvent = {
  readonly id: string;
  readonly tenantId: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly payloadHash: string;
  readonly actorUserId?: string;
  readonly createdAt: Date;
};

export type MobileActionReceipt = {
  readonly tenantId: string;
  readonly clientActionId: string;
  readonly actorUserId: string;
  readonly actionType: string;
  readonly status: MobileActionReceiptStatus;
  readonly resultRef?: string;
  readonly processedAt?: Date;
  readonly createdAt: Date;
};

// B-RDV-COMPROVANTE — o comprovante persistido (modelo `ExpenseReceipt`, schema.prisma:2927; nenhuma
// migração: `file_key` e `upload_status` já existem). `fileKey` é a storage key INTERNA — nunca sai
// em resposta pública nem em metadado de auditoria (allowlist §2.8).
export type ExpenseReceiptRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly itemId: string;
  readonly localHash: string;
  readonly mimeType: string;
  readonly uploadStatus: string;
  readonly fileKey?: string;
  readonly createdAt: Date;
};

export type CreateExpenseReceiptInput = {
  readonly tenantId: string;
  readonly actorUserId?: string;
  readonly itemId: string;
  readonly localHash: string;
  readonly mimeType: string;
  readonly uploadStatus: string;
  readonly fileKey?: string;
};

export type ListResult<T> = {
  readonly items: readonly T[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

/** `other` reúne as categorias sem tela própria (refeição, pedágio, hospedagem…). */
export const FIELD_EXPENSE_CATEGORIES = ["fuel", "maintenance", "damage", "other"] as const;
export type FieldExpenseCategory = (typeof FIELD_EXPENSE_CATEGORIES)[number];
export function fieldExpenseCategory(categoryKey: string): FieldExpenseCategory {
  return categoryKey === "fuel" || categoryKey === "maintenance" || categoryKey === "damage" ? categoryKey : "other";
}
export const FIELD_EXPENSE_ORIGINS: readonly string[] = ["field", "mobile"];

/** Situações que a lista de gastos de campo separa para quem avalia. */
export const FIELD_EXPENSE_REVIEW_STATUSES = ["submitted", "approved_manager", "approved_finance", "returned", "rejected"] as const;
export type FieldExpenseReviewStatus = (typeof FIELD_EXPENSE_REVIEW_STATUSES)[number];
export type FieldExpenseSummary = Readonly<Record<FieldExpenseReviewStatus, number>>;

export type ExpenseReviewAction = "approve_manager" | "approve_finance" | "return" | "reject";

/** Quem decide e o que ele alcança, lidos na transação da decisão. `undefined` em `yardScope` só existe na memória. */
export type ExpenseReviewContext = {
  readonly employeeName: string;
  readonly yardId?: string;
  readonly financeEnabled: boolean;
  readonly yardScope?: EffectiveUserAccessScope;
};

export type ExpenseReportDecision = { readonly decision: string; readonly reason?: string; readonly actorName?: string; readonly decidedAt?: Date };
export type ExpenseReimbursement = { readonly titleId: string; readonly amount: number; readonly dueDate: Date; readonly status: string };

/** O relatório como o avaliador o vê: o gasto inteiro, a última decisão, a conta e o que ele pode fazer agora. */
export type ExpenseReportReview = {
  readonly report: ExpenseReport;
  readonly employeeName: string;
  readonly lastDecision?: ExpenseReportDecision;
  readonly reimbursement?: ExpenseReimbursement;
  readonly actions: readonly ExpenseReviewAction[];
};

export type ListFuelExpensesInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly yardId?: string;
  readonly fieldCategories?: readonly string[];
  readonly fieldItemId?: string;
  readonly fieldMaintenanceOrderId?: string;
  readonly fieldDateOrder?: "asc" | "desc";
  readonly fieldReportStatus?: FieldExpenseReviewStatus;
  readonly limit: number;
  readonly offset: number;
};

export type FuelExpenseRow = {
  readonly id: string;
  readonly reportId: string;
  readonly spentAt: Date;
  readonly amount: number;
  readonly currency: string;
  readonly yardId: string | null;
  readonly category: FieldExpenseCategory;
  readonly plate: string | null;
  readonly employeeName: string | null;
  readonly reportStatus: string;
  readonly hasReceipt: boolean;
};

export type ListOwnReportSituationsInput = {
  readonly tenantId: string;
  readonly employeeUserId: string;
  readonly reportIds?: readonly string[];
  readonly limit: number;
  readonly offset: number;
};

/** O que o autor acompanha do próprio relatório: a situação e a última decisão, sem o nome de quem decidiu. */
export type OwnReportSituation = Pick<ExpenseReport, "id" | "status" | "submittedAt" | "updatedAt"> & {
  readonly lastDecision?: Omit<ExpenseReportDecision, "actorName">;
};

export type ListExpenseReportsInput = {
  readonly tenantId: string;
  readonly missingCostCenter?: boolean;
  readonly employeeUserId?: string;
  readonly status?: ExpenseReportStatus;
  readonly limit: number;
  readonly offset: number;
};

export type CreateExpenseReportInput = {
  readonly tenantId: string;
  readonly employeeUserId: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly origin: string;
  readonly workOrderId?: string;
  readonly projectId?: string;
  readonly costCenter?: string;
  readonly city?: string;
  readonly advanceAmount: number;
  readonly currency: string;
  readonly policyVersion?: string;
  readonly createdBy: string;
};

export type UpdateExpenseReportInput = {
  readonly tenantId: string;
  readonly reportId: string;
  readonly periodStart?: Date;
  readonly periodEnd?: Date;
  readonly origin?: string;
  readonly workOrderId?: string;
  readonly projectId?: string;
  readonly costCenter?: string;
  readonly city?: string;
  readonly advanceAmount?: number;
  readonly policyVersion?: string;
};

export type CreateExpenseItemInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly reportId: string;
  readonly categoryKey: string;
  readonly spentAt: Date;
  readonly city?: string;
  readonly vendorName?: string;
  readonly amount: number;
  readonly currency: string;
  readonly km?: number;
  readonly notes?: string;
  readonly policyFlags?: ExpenseJsonRecord;
  readonly vehicleId?: string;
  readonly fuelLiters?: string;
  readonly odometerKm?: string;
  readonly damageDescription?: string;
  readonly maintenanceDescription?: string;
};

export type CreateExpenseEventInput = {
  readonly tenantId: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly payloadHash: string;
  readonly actorUserId?: string;
};

// B-O6R-03a — a prova de replay é buscada com o ATOR obrigatório no predicado (v2 §2.2, M10).
export type FindExpenseEventInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly payloadHash: string;
};

export type CountExpenseEventsInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly aggregateId: string;
  readonly eventType: string;
};

export type CompleteMobileActionReceiptInput = {
  readonly resultRef: string;
  readonly processedAt: Date;
};

/** Status por ação no lote de sync (v2 §4.2). Conflito é a resposta da TENTATIVA, nunca o estado gravado do recibo. */
export type SyncExpenseActionStatus = "processed" | "conflict";

export type SyncExpenseActionResult = {
  readonly clientActionId: string;
  readonly type: string;
  readonly status: SyncExpenseActionStatus;
  readonly resultRef?: string;
  readonly replayed: boolean;
  /** `null` no sucesso; senão, um dos `EXPENSE_SYNC_CONFLICT_CODES` de `expense-sync.ts`. */
  readonly errorCode: string | null;
};

export type SyncExpenseActionsResult = {
  readonly results: readonly SyncExpenseActionResult[];
};

export class ExpenseManagementError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "ExpenseManagementError";
  }
}

/** Viatura de outro pátio: para quem pede, igual a inexistente. No sync, a recusa fica na ação e não derruba o lote. */
export class ExpenseVehicleOutOfReachError extends ExpenseManagementError {
  constructor() {
    super(404, "EXPENSE_NOT_FOUND", "not_found", "Expense resource was not found.");
  }
}
