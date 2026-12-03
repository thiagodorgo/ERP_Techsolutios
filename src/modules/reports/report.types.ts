import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";

export type ReportActor = AuthenticatedActor;
export type ReportDateType = "issue" | "due" | "payment";
export type FinancialReportView = "receivable_open" | "receivable_paid" | "payable_open" | "payable_paid";
export type ReportExportFormat = "csv" | "xlsx";

export type FinancialReportFilters = {
  readonly view: FinancialReportView;
  readonly dateType: ReportDateType;
  readonly from?: Date;
  readonly toExclusive?: Date;
  readonly branchId?: string;
  readonly yardId?: string;
};

export type FinancialReportQuery = FinancialReportFilters & {
  readonly tenantId: string;
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  readonly allowedTeamIds?: readonly string[];
  readonly limit: number;
  readonly offset: number;
};

export type FinancialReportRow = {
  readonly id: string;
  readonly direction: string;
  readonly status: string;
  readonly partyName: string;
  readonly document: string | null;
  readonly category: string | null;
  readonly description: string | null;
  readonly amount: string;
  readonly paidAmount: string;
  readonly currency: string;
  readonly issueDate: Date;
  readonly dueDate: Date;
  readonly paymentDate: Date | null;
};

export type FinancialReportResult = {
  readonly items: readonly FinancialReportRow[];
  readonly total: number;
  readonly totalAmount: string;
  readonly totalPaidAmount: string;
  readonly limit: number;
  readonly offset: number;
};

export type ReportScopeOption = { readonly id: string; readonly label: string; readonly kind: string };
export type ReportScopeOptions = {
  readonly organizationWide: boolean;
  readonly branches: readonly ReportScopeOption[];
  readonly yards: readonly ReportScopeOption[];
  readonly authorities: readonly ReportScopeOption[];
};

export type ReportExportFile = {
  readonly body: Buffer;
  readonly contentType: string;
  readonly fileName: string;
  readonly rowCount: number;
};

export class ReportError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ReportError";
  }
}
