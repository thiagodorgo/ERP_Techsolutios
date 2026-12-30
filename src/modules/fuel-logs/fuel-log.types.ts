import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const FUEL_TYPES = [
  "gasolina",
  "etanol",
  "diesel",
  "diesel_s10",
  "gnv",
  "eletrico",
] as const;

export type FuelType = (typeof FUEL_TYPES)[number];

// Rótulos exibidos na lista de abastecimentos, também usados na busca do servidor.
export const FUEL_TYPE_LABELS: Readonly<Record<FuelType, string>> = {
  gasolina: "Gasolina",
  etanol: "Etanol",
  diesel: "Diesel",
  diesel_s10: "Diesel S10",
  gnv: "GNV",
  eletrico: "Elétrico",
};

export const DEFAULT_FUEL_TYPE: FuelType = "gasolina";

/**
 * Ω4C PR-05 — MARCAÇÃO do posto do abastecimento (enum-app, inglês no código). EXTERNAL = posto/rede
 * de terceiro (exige fornecedor); INTERNAL = tanque próprio da base (fornecedor PROIBIDO; a baixa de
 * estoque interno é DEFERIDA a PR-10/11 — aqui só se MARCA o log). Validado na app (SEM CHECK no banco).
 */
export const STATION_TYPES = ["internal", "external"] as const;

export type StationType = (typeof STATION_TYPES)[number];

export const FUEL_PAYMENT_MODES = ["on_account", "paid_now", "fleet_card", "internal", "expense_report", "not_informed"] as const;
export type FuelPaymentMode = (typeof FUEL_PAYMENT_MODES)[number];

export const DEFAULT_STATION_TYPE: StationType = "external";

/** Labels PT-BR de apresentação — nunca vaze o termo técnico (internal/external) para a UI (§3). */
export const STATION_TYPE_LABELS: Record<StationType, string> = {
  internal: "INTERNO",
  external: "EXTERNO",
};

export type FuelLogActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type FuelLog = {
  readonly id: string;
  readonly tenantId: string;
  readonly vehicleId: string;
  readonly operatorId?: string;
  readonly workOrderId?: string;
  readonly fueledAt: Date;
  readonly fuelType: FuelType;
  readonly liters: number;
  readonly totalValue: number;
  readonly odometer: number;
  readonly station?: string;
  readonly stationType: StationType;
  readonly paymentMode?: FuelPaymentMode;
  readonly paymentDueDate?: string;
  /** B-FROTA-INTERLIGADA F3 — cartão da frota em que a compra caiu. Ausente: outro meio, ou compra no cartão anterior ao cadastro. */
  readonly fleetCardId?: string;
  readonly supplierId?: string;
  /**
   * Ω4C PR-08b — item de estoque baixado no abastecimento INTERNO (nullable; externo/legado ficam NULL). A baixa
   * em si é EFEITO DE DOMÍNIO (stock_movements type=`saida`, custódia BASE) disparado pelo seam — não há saldo aqui.
   */
  readonly stockItemId?: string;
  /** B-FROTA-INTERLIGADA F0a — chave do pedido e impressão digital dele (quem + conteúdo). Nunca vão na resposta. */
  readonly clientActionId?: string;
  readonly clientActionFingerprint?: string;
  readonly notes?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * Derived fuel-efficiency for a single log (R1.1). NEVER stored: computed at read
 * time from the vehicle's ordered fuel log history. All fields are null for a
 * vehicle's first log. Elapsed time is independent of the odometer.
 */
export type FuelLogEfficiency = {
  readonly kmPerLiter: number | null;
  readonly distanceKm: number | null;
  readonly elapsedHours: number | null;
};

export type FuelLogWithEfficiency = FuelLogEfficiency & {
  readonly fuelLog: FuelLog;
  readonly accountingPosting?: { readonly incurredPeriod: string; readonly postedPeriod: string };
  /**
   * Ω4C PR-05 — nome do fornecedor como LABEL derivado (§2.8): resolvido do módulo suppliers do
   * tenant no read; nunca persistido no fuel_log e nunca expõe dado sensível do fornecedor.
   */
  readonly supplierName?: string;
};

/** B-FROTA-INTERLIGADA F0a — o gravado agora, ou o já gravado pelo mesmo pedido (`replayed`). */
export type CreateFuelLogOutcome = {
  readonly entry: FuelLogWithEfficiency;
  readonly replayed: boolean;
};

export type FuelLogFilters = {
  readonly tenantId: string;
  /** B-FROTA-INTERLIGADA F0a — uso interno (o abastecimento gravado por um pedido); a rota não aceita este filtro. */
  readonly clientActionId?: string;
  /** B-FROTA-INTERLIGADA F3 — quem lê: só entram as viaturas sem base, as dos pátios da pessoa e o que ela mesma lançou. */
  readonly visibleTo?: string;
  readonly vehicleId?: string;
  readonly station?: string;
  readonly paymentMode?: FuelPaymentMode;
  readonly from?: Date;
  readonly to?: Date;
  readonly isActive?: boolean;
  readonly search?: string;
};

export type ListFuelLogsInput = FuelLogFilters & {
  readonly limit: number;
  readonly offset: number;
};

export type FuelLogTotals = {
  readonly totalValueCents: number;
  readonly liters: number;
  readonly averagePricePerLiter: number | null;
};

export type FuelLogSummary = FuelLogTotals & {
  readonly byMonth: readonly (FuelLogTotals & { readonly month: string })[];
  readonly byVehicle: readonly (FuelLogTotals & { readonly vehicleId: string })[];
  readonly byStation: readonly (FuelLogTotals & { readonly station: string | null })[];
  readonly byPaymentMode: readonly (FuelLogTotals & { readonly paymentMode: FuelPaymentMode })[];
};

export type ListFuelLogsResult = {
  readonly items: readonly FuelLog[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type ListFuelLogsWithEfficiencyResult = {
  readonly items: readonly FuelLogWithEfficiency[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateFuelLogInput = Omit<
  FuelLog,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
  /**
   * Ω4C PR-08b — id PRÉ-GERADO pelo service: é a origem (source_id) da baixa de estoque do abastecimento INTERNO.
   * Ausente → id do repositório.
   */
  readonly id?: string;
};

export type UpdateFuelLogInput = Partial<
  Pick<
    FuelLog,
    | "operatorId"
    | "workOrderId"
    | "fuelType"
    | "fueledAt"
    | "liters"
    | "totalValue"
    | "odometer"
    | "station"
    | "stationType"
    | "paymentMode"
    | "paymentDueDate"
    | "notes"
    | "isActive"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly fuelLogId: string;
  // `null` = limpar o fornecedor (ex.: transição EXTERNO -> INTERNO); `undefined` = manter.
  readonly supplierId?: string | null;
  // Ω4C PR-08b — `null` = limpar o item de estoque; `undefined` = manter (a baixa só é editável desbloqueando).
  readonly stockItemId?: string | null;
  // `null` = a compra deixou de ser no cartão; `undefined` = manter.
  readonly fleetCardId?: string | null;
};

export class FuelLogError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "FuelLogError";
  }
}

/** Outro pedido com a MESMA chave gravou primeiro; o ato deste foi desfeito inteiro. Interno: vira repetição ou 409. */
export class FuelLogActionTakenError extends Error {
  constructor() {
    super("Another request with the same client_action_id was recorded first.");
    this.name = "FuelLogActionTakenError";
  }
}
