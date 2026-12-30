// B-LEG-M13-04 04c — Faturamento por veículo. Todo número vem pronto do servidor (`GET /reports/billing`); a tela só mostra.

/** Como a lista agrupa os mesmos valores: o total não muda. */
export type BillingGroup = "vehicle" | "item" | "yard" | "branch";
/** Qual data o período considera. */
export type BillingDateBasis = "payment" | "exit" | "entry";
export type BillingSituation = "settled" | "released" | "auctioned" | "in_custody";

export type BillingFilters = {
  readonly from: string;
  readonly to: string;
  readonly groupBy: BillingGroup;
  readonly orderBy: BillingDateBasis;
  readonly situation?: BillingSituation;
  readonly withAdjustment?: boolean;
  readonly yardId?: string;
  readonly branchId?: string;
  /** Visão "Serviços por veículo": o serviço escolhido. O servidor aí só aceita período, pátio e filial. */
  readonly serviceId?: string;
  /** Visão "Diárias do mês": `AAAA-MM`. O servidor aí só aceita competência, pátio e filial. */
  readonly competence?: string;
  readonly limit: number;
  readonly offset: number;
};

export type BillingLine = {
  readonly plate: string | null;
  readonly description: string | null;
  readonly date: string | null;
  readonly eventKind: "receipt" | "reversal" | null;
  readonly historical: boolean;
  readonly selected: boolean | null;
  readonly quantity: string | null;
  readonly unitAmount: string | null;
  readonly days?: number;
  readonly amount: string;
};

export type BillingItem = {
  readonly key: string;
  readonly processId: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly vehicleTypeName?: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly description: string | null;
  /** Só quando a lista é por item cobrado e o item vem do cadastro de serviços. */
  readonly serviceCatalogId: string | null;
  readonly enteredAt: string | null;
  readonly exitedAt: string | null;
  readonly historical: boolean;
  readonly adjusted: boolean;
  readonly fiscalNumbers: readonly string[];
  readonly removalDocumentNumber?: string | null;
  readonly ownerName?: string | null;
  readonly processCount: number;
  readonly days?: number;
  readonly amount: string;
  readonly lines: readonly BillingLine[];
};

export type BillingTotals = {
  readonly total: string;
  readonly average: string;
  readonly processCount: number;
  readonly adjustedProcessCount: number;
  readonly yardCount: number;
  readonly days?: number;
};

/** `currency` nula: mês sem movimento, ou moeda que o servidor não informou. */
export type BillingMonth = { readonly competence: string; readonly total: string; readonly currency: string | null };

export type BillingReport = {
  readonly items: readonly BillingItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  /** Nula quando não há valor no período: a tela mostra o número sem símbolo, nunca supõe real. */
  readonly currency: string | null;
  readonly totals: BillingTotals;
  readonly pendingReviewCount: number;
  readonly notice: string | null;
  readonly months: readonly BillingMonth[];
};

export type BillingStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
export type BillingOption = { readonly id: string; readonly name: string };
export type BillingScopes = { readonly yards: readonly BillingOption[]; readonly branches: readonly BillingOption[] };
