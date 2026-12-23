// B-LEG-M13-03 F2 — Estoque em custódia. Todo número vem pronto do servidor (`GET /reports/stock`); a tela só mostra.

/** `estoque` = o que entra na valorização; `fora_do_estoque` = veículo no pátio que o recorte deixa de fora, sem saldo. */
export type StockRecorte = "estoque" | "fora_do_estoque";

export type StockOrder =
  | "entered_asc" | "entered_desc" | "days_asc" | "days_desc" | "plate_asc" | "plate_desc" | "integral_due_asc" | "integral_due_desc";

export type StockFilters = {
  readonly recorte: StockRecorte;
  readonly daysMin?: number;
  readonly daysMax?: number;
  readonly yardId?: string;
  readonly vehicleTypeId?: string;
  readonly plate?: string;
  readonly order?: StockOrder;
  readonly limit: number;
  readonly offset: number;
};

export type StockItem = {
  readonly processId: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly vehicleTypeName: string | null;
  readonly yardName: string | null;
  readonly branchName: string | null;
  readonly enteredAt: string | null;
  readonly days: number;
  /** Ausente quando o servidor não manda (fora da valorização, ou perfil sem valores): a tela mostra "—", nunca R$ 0,00. */
  readonly integralDue?: string;
  readonly cappedDue?: string;
};

export type StockAgingTotal = { readonly count: number; readonly integralDue?: string };
export type StockAgingBin = StockAgingTotal & { readonly key: string; readonly minDays: number; readonly maxDays: number | null };

export type StockReport = {
  readonly items: readonly StockItem[];
  readonly total: number;
  readonly totalIntegral?: string;
  readonly totalCapped?: string;
  readonly limit: number;
  readonly offset: number;
  readonly currency: string;
  readonly capDays: number;
  readonly aging: readonly StockAgingBin[];
  readonly over30: StockAgingTotal;
  readonly over90: StockAgingTotal;
};

export type StockStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
export type StockOption = { readonly id: string; readonly name: string };
