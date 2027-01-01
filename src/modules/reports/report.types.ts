import type { AccrualSuspension } from "../charging/charge.accrual.js";
import type { ProcessCharge } from "../charging/charge.types.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { DailyCap, DailyModel } from "../jurisdiction/jurisdiction.types.js";

export type ReportActor = AuthenticatedActor;
export type ReportDateType = "issue" | "due" | "payment";
export type FinancialReportView = "receivable_open" | "receivable_paid" | "payable_open" | "payable_paid";
export type ReportExportFormat = "csv" | "xlsx";

export type FinancialReportColumnKey =
  | "document"
  | "installment"
  | "dueDate"
  | "paymentDate"
  | "partyName"
  | "description"
  | "amount"
  | "paidAmount"
  | "documentType"
  | "history";

export type FinancialReportColumn = {
  readonly key: FinancialReportColumnKey;
  readonly label: string;
};

export type FinancialViewProfile = {
  readonly title: string;
  readonly dateField: "issueDate" | "dueDate" | "paymentDate";
  readonly totalField: "amount" | "paidAmount";
  readonly columns: readonly FinancialReportColumn[];
};

const PAYABLE_OPEN_COLUMNS = [
  { key: "document", label: "Documento" }, { key: "installment", label: "Parcela" },
  { key: "dueDate", label: "Vencimento" }, { key: "partyName", label: "Fornecedor" },
  { key: "description", label: "Descrição da Despesa" }, { key: "amount", label: "Valor" },
  { key: "documentType", label: "Tipo Documento" }, { key: "history", label: "Histórico" },
] as const satisfies readonly FinancialReportColumn[];
const PAYABLE_PAID_COLUMNS = [
  { key: "document", label: "Documento" }, { key: "installment", label: "Parcela" },
  { key: "paymentDate", label: "Pagamento" }, { key: "partyName", label: "Fornecedor" },
  { key: "description", label: "Descrição" }, { key: "paidAmount", label: "Valor Pago" },
  { key: "documentType", label: "Tipo Documento" }, { key: "history", label: "Histórico" },
] as const satisfies readonly FinancialReportColumn[];
const RECEIVABLE_OPEN_COLUMNS = [
  { key: "document", label: "Documento" }, { key: "installment", label: "Parcela" },
  { key: "dueDate", label: "Vencimento" }, { key: "partyName", label: "Cliente/Parceiro" },
  { key: "amount", label: "Valor" }, { key: "documentType", label: "Tipo Documento" },
  { key: "history", label: "Histórico" },
] as const satisfies readonly FinancialReportColumn[];
const RECEIVABLE_PAID_COLUMNS = [
  { key: "document", label: "Documento" }, { key: "installment", label: "Parcela" },
  { key: "paymentDate", label: "Pagamento" }, { key: "partyName", label: "Cliente/Parceiro" },
  { key: "paidAmount", label: "Valor Pago" }, { key: "documentType", label: "Tipo Documento" },
  { key: "history", label: "Histórico" },
] as const satisfies readonly FinancialReportColumn[];

export const FINANCIAL_VIEW_PROFILES = Object.freeze({
  receivable_open: { title: "Contas a Receber", dateField: "dueDate", totalField: "amount", columns: RECEIVABLE_OPEN_COLUMNS },
  receivable_paid: { columns: RECEIVABLE_PAID_COLUMNS, title: "Contas Recebidas", dateField: "paymentDate", totalField: "paidAmount" },
  payable_open: { totalField: "amount", title: "Contas a Pagar", dateField: "dueDate", columns: PAYABLE_OPEN_COLUMNS },
  payable_paid: { dateField: "paymentDate", title: "Contas Pagas", totalField: "paidAmount", columns: PAYABLE_PAID_COLUMNS },
} as const satisfies Record<FinancialReportView, FinancialViewProfile>);

export type FinancialReportFilters = {
  readonly view: FinancialReportView;
  readonly dateType: ReportDateType;
  readonly from?: Date;
  readonly toExclusive?: Date;
  readonly branchId?: string;
  readonly yardId?: string;
  readonly teamId?: string;
  readonly authorityId?: string;
  readonly partyId?: string;
  readonly documentTypeId?: string;
  readonly historyCategoryId?: string;
  readonly costCenterId?: string;
  readonly originCategoryId?: string;
  readonly accountId?: string;
  readonly search?: string;
};

export type FinancialReportSpec = FinancialReportFilters & {
  readonly searchDocumentOnly?: boolean;
  readonly tenantId: string;
  readonly generatedAt: Date;
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  readonly allowedTeamIds?: readonly string[];
  readonly allowedAuthorityIds?: readonly string[];
  readonly profile: FinancialViewProfile;
};

export type FinancialReportQuery = FinancialReportSpec & {
  readonly spec: FinancialReportSpec;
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
  readonly installment: string;
  readonly documentType: string | null;
  readonly history: string | null;
  readonly costCenter: string | null;
  readonly origin: string | null;
  readonly account: string | null;
  readonly partyId?: string | null;
  readonly documentTypeId?: string | null;
  readonly historyCategoryId?: string | null;
  readonly costCenterId?: string | null;
  readonly originCategoryId?: string | null;
  readonly accountId?: string | null;
  readonly branchId?: string | null;
  readonly yardId?: string | null;
  readonly teamId?: string | null;
  readonly authorityId?: string | null;
  readonly amount: string;
  readonly paidAmount: string;
  readonly currency: string;
  readonly issueDate: Date;
  readonly dueDate: Date;
  readonly paymentDate: Date | null;
};

export type FinancialReportCurrencyTotals = {
  readonly currency: string;
  readonly totalAmount: string;
  readonly totalPaidAmount: string;
};

export type FinancialReportResult = {
  readonly items: readonly FinancialReportRow[];
  readonly total: number;
  readonly currency: string | null;
  readonly totalAmount: string | null;
  readonly totalPaidAmount: string | null;
  readonly totalsByCurrency: readonly FinancialReportCurrencyTotals[];
  readonly pendingReviewCount: number;
  readonly limit: number;
  readonly offset: number;
};

export type ReportScopeOption = { readonly id: string; readonly label: string; readonly kind: string };
export type RemovalScopeOptions = {
  readonly uops: readonly ReportScopeOption[];
  readonly vehicleTypes: readonly ReportScopeOption[];
  readonly origins: readonly ReportScopeOption[];
};
export type ReportScopeOptions = RemovalScopeOptions & {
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
// B-LEG-M13-03 F1 — estoque em custódia com dias e saldo devedor (plano §3.2–§3.4 + Emenda C747 F2/F3/F4).
// Recorte VISÍVEL do velho (M13.md:198): `estoque` é o conjunto da valorização (custódia ativa sem
// furto/roubo/Renajud); `fora_do_estoque` lista os excluídos pelo recorte, sem saldo.
export type StockRecorte = "estoque" | "fora_do_estoque";

// B-LEG-M13-03 F1b (P-EM1249-01 A) — ordenação fechada do estoque; padrão `entered_asc` = ordem da F1.
// Desempate SEMPRE por processId ascendente.
export const STOCK_ORDERS = ["entered_asc", "entered_desc", "days_asc", "days_desc", "plate_asc", "plate_desc", "integral_due_asc", "integral_due_desc"] as const;
export type StockOrder = (typeof STOCK_ORDERS)[number];

export type StockReportFilters = {
  readonly recorte: StockRecorte;
  readonly vehicleTypeId?: string;
  // F1b: filtros opcionais, aplicados ao conjunto JÁ autorizado pelo repositório, antes da página.
  readonly daysMin?: number;
  readonly daysMax?: number;
  readonly yardId?: string;
  readonly plate?: string; // placa normalizada (A–Z0–9, maiúscula); busca por trecho
  readonly order?: StockOrder;
};

export type StockReportQuery = {
  readonly tenantId: string;
  readonly recorte: StockRecorte;
  readonly vehicleTypeId?: string;
  readonly now: Date;
  // Escopo do ator (fail-closed): listas ausentes = organizationWide; presentes e vazias = conjunto vazio.
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
};

// Linha do conjunto com o contexto COMPLETO do motor de diárias (Emenda C747 F2), resolvido pelo
// repositório em UMA consulta (Q1). branchId = COALESCE(process.branch_id, yard.branch_id).
export type StockProcessRow = {
  readonly legacyBasis?: import("../release/release-legacy-billed-period.js").LegacyChargeBasis | null;
  readonly dailyPaidStopAt?: Date;
  readonly processId: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly vehicleTypeId: string | null;
  readonly vehicleTypeName: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly enteredAt: Date;
  readonly frozenAt: Date | null;
  readonly timezone: string;
  readonly dailyModel: DailyModel;
  readonly dailyCap: DailyCap;
  readonly dailyDateMidnightRule: boolean;
  readonly dailyDateOvernightRule: boolean;
  readonly dailyFreeAllowance: number | null;
  readonly dailyItemCap: number | null;
  readonly suspensions: readonly AccrualSuspension[];
  // Marca do recorte já resolvida pelo repositório: false em `estoque`, true em `fora_do_estoque`.
  // Só o booleano — nunca o tipo da restrição nem o caso judicial (A8).
  readonly hasActiveExclusion: boolean;
};

// Semente do repositório em memória (testes): o predicado do recorte é espelhado em JS a partir de
// `status` + `restricted` (restrição THEFT/RENAJUD ativa no `now` da consulta).
export type StockProcessSeed = Omit<StockProcessRow, "hasActiveExclusion"> & {
  readonly status: string;
  readonly restricted?: boolean;
};

export type StockRepositoryResult = {
  readonly processes: readonly StockProcessRow[]; // conjunto inteiro, entered_at ASC, id ASC
  readonly chargesByProcess: ReadonlyMap<string, readonly ProcessCharge[]>; // linhas STORED (vazio em `fora`)
  readonly capDaysSetting: string | null; // valor bruto de tenant_settings (parseStockCapDays no serviço)
  readonly currency: string; // primeira linha de encargo achada no conjunto, senão "BRL" (padrão da guia)
  readonly queryCount: number; // Emenda C747 F4(b): conjunto + totais em ≤ 2 consultas
};

// DTO allowlist (§3.3/A8): NUNCA tenant_id, tarifa, unit_amount, storage key, token, tipo de restrição
// ou caso judicial.
export type StockReportItem = {
  readonly processId: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly vehicleTypeId: string | null;
  readonly vehicleTypeName: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly enteredAt: Date;
  readonly days: number;
  readonly integralDue?: string; // OMITIDO em `fora_do_estoque` (fora da valorização — F3)
  readonly cappedDue?: string; // OMITIDO em `fora_do_estoque` (fora da valorização — F3)
  readonly hasActiveExclusion: boolean;
};

export type StockReportResult = {
  readonly items: readonly StockReportItem[];
  readonly total: number; // contagem do conjunto; 0 em `fora_do_estoque` (totais são do conjunto estoque — F3)
  readonly totalIntegral: string;
  readonly totalCapped: string;
  readonly limit: number;
  readonly offset: number;
  readonly currency: string;
  // F1b: teto de diárias da organização (inteiro de parseStockCapDays) e agregados do conjunto FILTRADO inteiro.
  readonly capDays: number;
  readonly aging: readonly StockAgingBin[]; // 6 faixas fixas da maquete aprovada
  readonly over30: StockAgingTotal; // dias >= 30
  readonly over90: StockAgingTotal; // dias >= 90 (subconjunto de over30; não é partição)
};

export type StockAgingBin = {
  readonly key: string;
  readonly minDays: number;
  readonly maxDays: number | null; // null = sem teto (última faixa)
  readonly count: number;
  readonly integralDue: string;
};

export type StockAgingTotal = { readonly count: number; readonly integralDue: string };

// B-LEG-M04-06a: contrato somente da série; itens detalhados pertencem ao corte seguinte.
export type CashFlowProjectionFilters = {
  readonly from: string; readonly to: string; readonly currency: string;
  readonly branchId?: string; readonly yardId?: string;
};
export type CashFlowProjectionQuery = CashFlowProjectionFilters & {
  readonly tenantId: string; readonly today: string; readonly organizationWide: boolean;
  readonly allowedBranchIds: readonly string[]; readonly allowedYardIds: readonly string[];
};
export type ProjectionYard = { readonly id: string; readonly branchId: string | null };
export type ProjectionAccount = { readonly id: string; readonly currency: string; readonly openingBalance: string; readonly yardIds: readonly (string | null)[] };
export type ProjectionEntry = { readonly id: string; readonly accountId: string; readonly yardId: string | null; readonly occurredAt: Date; readonly direction: string; readonly amount: string; readonly currency: string; readonly description?: string | null };
export type ProjectionTitle = { readonly id: string; readonly yardId: string | null; readonly dueDate: string; readonly direction: string; readonly amount: string; readonly paidAmount: string; readonly abatementAmount?: string; readonly currency: string; readonly status: string; readonly count?: number; readonly description?: string | null; readonly partyName?: string | null };
export type ProjectionData = { readonly yards: readonly ProjectionYard[]; readonly accounts: readonly ProjectionAccount[]; readonly entries: readonly ProjectionEntry[]; readonly titles: readonly ProjectionTitle[] };
export type CashFlowProjectionRepositoryResult = {
  readonly consolidated: boolean; readonly openingConfirmedBalance: string | null;
  readonly entries: readonly ProjectionEntry[]; readonly titles: readonly ProjectionTitle[];
};
export type CashFlowProjectionResult = {
  readonly period: { readonly from: string; readonly to: string; readonly timezone: string };
  readonly currency: string; readonly consolidated: boolean; readonly openingConfirmedBalance: string | null;
  readonly totals: { readonly confirmedIn: string; readonly confirmedOut: string; readonly forecastIn: string; readonly forecastOut: string };
  readonly overdueOpen: { readonly receivable: string; readonly payable: string; readonly count: number };
  readonly days: readonly { readonly date: string; readonly confirmedIn: string; readonly confirmedOut: string; readonly forecastIn: string; readonly forecastOut: string; readonly confirmedBalance: string | null; readonly projectedBalance: string | null }[];
};

// B-LEG-M04-06 (06a, corte dos itens) — detalhe paginado que explica a série: MESMO predicado canônico,
// MESMO recorte de organização/filial/pátio e MESMA janela; `limit`/`offset` valem só aqui (plano §3.2/§3.4).
export type CashFlowProjectionItemsQuery = CashFlowProjectionQuery & { readonly limit: number; readonly offset: number };
// Allowlist pública: sem conta, tenant, documento, token ou chave técnica (plano §3.4).
export type CashFlowProjectionItem = {
  readonly source: "entry" | "title";
  readonly sourceId: string;
  readonly date: string;
  readonly direction: "in" | "out";
  readonly kind: "confirmed" | "forecast";
  readonly amount: string;
  readonly currency: string;
  readonly description: string | null;
  readonly partyName: string | null;
};
export type CashFlowProjectionItemsResult = {
  readonly items: readonly CashFlowProjectionItem[];
  readonly total: number;
  readonly totalAmount: string;
  readonly limit: number;
  readonly offset: number;
};

export type FinancialResultEffect = {
  readonly key: string;
  readonly kind: "removal" | "daily" | "auction" | "cost" | "other_revenue";
  readonly cents: bigint;
  readonly tenantId: string;
  readonly yardId: string;
  readonly branchId?: string;
  readonly competence: string;
  readonly currency: string;
  readonly source: "live" | "historical";
  readonly classificationKey?: string;
  readonly held?: boolean;
};

export type FinancialResultScope = {
  readonly tenantId: string;
  readonly yardIds: ReadonlySet<string>;
  readonly competence: string;
  readonly currency: string;
  readonly branchId?: string;
  readonly reach?: { readonly branchIds: ReadonlySet<string>; readonly yardIds: ReadonlySet<string> };
};

export type FinancialResultFilters = {
  readonly competence: string;
  readonly currency: string;
  readonly branchId?: string;
  readonly yardId?: string;
};

export type FinancialResultQuery = FinancialResultFilters & {
  readonly tenantId: string;
  readonly organizationWide: boolean;
  readonly allowedBranchIds: readonly string[];
  readonly allowedYardIds: readonly string[];
};

/** Produzido pelo predecessor somente após classificação, ponte do leilão, fechamento e reconciliação aprovados.
 * Efeitos e fechamento pertencem à mesma leitura e ao mesmo recorte; o mapa histórico já está consolidado.
 */
export type FinancialResultSnapshot = { readonly ready: false } | {
  readonly ready: true;
  readonly yardIds: readonly string[];
  readonly effects: readonly FinancialResultEffect[];
  readonly policy: FinancialResultPolicy;
  readonly expectedNetCents?: bigint;
};

export type FinancialResultPolicy = {
  readonly classifyCost: (key: string) => { readonly kind: "variable" } | {
    readonly kind: "fixed";
    readonly code: string;
    readonly label: string;
  } | undefined;
  readonly isAuctionReceived: (effectKey: string) => boolean;
};

export type FinancialResultRow = {
  readonly code: string;
  readonly group: "revenue" | "variable_cost" | "gross_result" | "fixed_cost" | "net_result";
  readonly label: string;
  readonly amount: string;
};
