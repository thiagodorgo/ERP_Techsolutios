export type ProcessReportStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
export type ProcessReportKind = "movements" | "removals";
export type ProcessGroup = "entered" | "exited" | "still_in_yard" | "auction_exit";

export type ProcessReportPagination = { readonly limit: number; readonly offset: number; readonly total: number };

export type ProcessReportRow = {
  readonly id: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly drv: string | null;
  readonly ownerName: string | null;
  readonly status: string;
  readonly yardName: string | null;
  readonly enteredAt: string | null;
  readonly exitedAt: string | null;
  readonly vehicleTypeId?: string | null;
  readonly vehicleTypeName?: string | null;
  readonly sectorName?: string | null;
  readonly uopName?: string | null;
  readonly authorityName?: string | null;
  readonly origin?: string | null;
  readonly entriesInPeriod?: number;
  readonly driverName?: string | null;
};

export type VehicleTypeSummary = { readonly vehicleTypeId: string | null; readonly name: string; readonly quantity: number; readonly percent: number | null };

export type ProcessMovementsReport = {
  readonly items: readonly ProcessReportRow[];
  readonly pagination: ProcessReportPagination;
  readonly groups: Readonly<Record<ProcessGroup, number>>;
  readonly byVehicleType: readonly VehicleTypeSummary[];
  readonly totalVehicles: number;
};

/** Total de cada delegacia no recorte, contado no servidor. `id: null` = remoção sem delegacia informada. */
export type RemovalAuthorityTotal = { readonly id: string | null; readonly label: string; readonly total: number };

export type RemovalsReport = {
  readonly byAuthority?: readonly RemovalAuthorityTotal[];
  readonly items: readonly ProcessReportRow[];
  readonly pagination: ProcessReportPagination;
  readonly totalVehicles: number;
};

export type ProcessMovementFilters = {
  readonly from?: string; readonly to?: string; readonly dateType?: string; readonly group?: string; readonly status?: string;
  readonly plate?: string; readonly branchId?: string; readonly yardId?: string; readonly uopId?: string; readonly profileId?: string;
  readonly supplierId?: string; readonly towDriverId?: string;
  readonly vehicleTypeId?: string; readonly origin?: string; readonly sortBy?: string; readonly sortDir?: string;
  readonly limit: number; readonly offset: number;
};

export type ReportScopeOption = { readonly id: string; readonly name: string };
/** Setores, UOPs e pátios que a pessoa pode filtrar: o servidor já recorta pelo acesso dela. */
export type ReportScopes = { readonly sectors: readonly ReportScopeOption[]; readonly uops: readonly ReportScopeOption[]; readonly yards: readonly ReportScopeOption[] };
/** Onde e em que situação: os campos do Filtrar que vão junto do período. */
export type ReportPlace = Pick<ProcessMovementFilters, "branchId" | "yardId" | "uopId" | "status" | "supplierId" | "towDriverId">;

export type RemovalFilters = Omit<ProcessMovementFilters, "group" | "status" | "plate" | "supplierId" | "towDriverId">;

/** Listas do servidor para os filtros das Remoções, já no alcance de quem consulta. */
export type ReportScopeChoice = { readonly id: string; readonly label: string };
export type RemovalScopeLists = { readonly branches: readonly ReportScopeChoice[]; readonly yards: readonly ReportScopeChoice[]; readonly authorities: readonly ReportScopeChoice[];
  readonly uops: readonly ReportScopeChoice[]; readonly vehicleTypes: readonly ReportScopeChoice[]; readonly origins: readonly ReportScopeChoice[];
  /** `false` = o servidor conta só os pátios liberados para a pessoa; `null` = ele não disse. */
  readonly organizationWide: boolean | null;
};
/** Setor e pátio não vão juntos: o servidor recusa os dois na mesma consulta. */
export type RemovalScope = { readonly branchId: string | null; readonly yardId: string | null; readonly profileId: string | null; readonly uopId: string | null; readonly vehicleTypeId: string | null; readonly origin: string | null };
/** Comparação entre as delegacias: as barras que filtram e, à parte, o que não tem delegacia para filtrar. */
export type AuthorityComparison = { readonly items: readonly (ReportScopeChoice & { readonly total: number | null })[]; readonly unassigned: number };

/** Período do relatório: atalho do cabeçalho (referência A) ou intervalo escolhido no Filtrar. Dias civis `YYYY-MM-DD`. */
export type PeriodPreset = "30d" | "7d" | "month" | "lastMonth" | "custom";
export type ReportPeriod = { readonly preset: PeriodPreset; readonly from: string; readonly to: string; readonly dateType: string };

/** Estado de uma ação de arquivo (Exportar ou Imprimir): ocupada enquanto busca no servidor; erro com o texto para a tela. */
export type ReportActionState = { readonly busy: boolean; readonly error: string | null };
