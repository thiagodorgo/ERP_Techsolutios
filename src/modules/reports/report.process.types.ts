import type { ReportExportFile } from "./report.types.js";

// B-LEG-M13-02 — relatorios de movimentacao de processos e de remocoes e guarda (fatia 02a, servidor).
// Nenhum dado novo de banco: as consultas leem impound_processes/impound_releases/process_charges existentes.

// Situacoes de SAIDA fisica do ERP (medido: docs/migracao-legado/m01/estados.csv e PLANO §3.5).
export const EXIT_STATUSES: readonly string[] = [
  "RELEASED",
  "RELEASED_FOR_REPAIR",
  "AUCTIONED",
  "AUCTION_CLOSED",
  "DIRECT_RECYCLING",
  "CLOSED",
];

// O ERP NAO tem uma situacao "debitos quitados": a quitacao mora em ProcessCharge.settled_at. O ramo
// de pagamento do date_type=auto e definido pela EXISTENCIA de quitacao em processos fora de
// EXIT_STATUSES (PLANO §3.5). Esta constante existe para o ramo dos "demais" manter a disjuncao de
// status do plano; hoje ela e vazia porque nenhuma situacao do ERP significa "quitado".
export const SETTLED_STATUSES: readonly string[] = [];

// Reflexo da fila "Em patio" ja em producao em src/modules/impound/impound.service.ts:186-193.
// A funcao `statusesForQueue` de la NAO e exportada e o PERMITIDO (PLANO §2.3) proibe editar o modulo
// de custodia; por isso esta constante deriva de uma funcao espelho local com o comentario citando a
// fonte. T-06 compara as duas listas (copia fiel, nao lista manuscrita).
export function statusesForQueue(queue: "in_yard" | "released"): readonly string[] {
  switch (queue) {
    case "in_yard":
      return ["ACTIVE_CUSTODY", "RECEPTION", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"];
    case "released":
      return ["RELEASED", "RELEASED_FOR_REPAIR"];
  }
}

export const REPORT_IN_YARD_STATUSES = statusesForQueue("in_yard");

export type ProcessMovementDateType = "auto" | "entry" | "exit" | "payment";
export type ProcessGroup = "entered" | "exited" | "still_in_yard" | "auction_exit";
export type ProcessExportLayout = "processes";
export type ProcessReportSortField = "entered_at" | "released_at" | "vehicle_plate" | "status";
export type ProcessReportSortDir = "asc" | "desc";

export type ProcessReportBase = {
  readonly tenantId: string;
  readonly branchId?: string;
  readonly yardId?: string;
  readonly uopId?: string;
  readonly profileId?: string;
  readonly origin?: string;
  readonly vehicleTypeId?: string;
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  readonly allowedTeamIds?: readonly string[];
  readonly allowedAuthorityIds?: readonly string[];
};

export type ProcessPeriod = {
  readonly from?: Date;
  readonly toExclusive?: Date;
};

export type RemovalsFilters = ProcessPeriod & {
  readonly dateType: ProcessMovementDateType;
  readonly branchId?: string;
  readonly yardId?: string;
  readonly uopId?: string;
  readonly profileId?: string;
  readonly origin?: string;
  readonly vehicleTypeId?: string;
};

export type ProcessMovementFilters = RemovalsFilters & {
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly group?: ProcessGroup;
  readonly status?: string;
  readonly plate?: string;
  readonly sortBy: ProcessReportSortField;
  readonly sortDir: ProcessReportSortDir;
  /** Só na exportação: "processes" é a planilha de Processos, com as 14 colunas do sistema antigo. */
  readonly layout?: ProcessExportLayout;
};

export type ProcessMovementQuery = ProcessReportBase & ProcessMovementFilters & {
  readonly limit: number;
  readonly offset: number;
};

export type RemovalsQuery = ProcessReportBase & RemovalsFilters & {
  readonly limit: number;
  readonly offset: number;
  readonly includeAuthorityTotals?: boolean;
};

export type ProcessMovementRow = {
  readonly id: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly drv: string | null;
  readonly ownerName: string | null;
  readonly status: string;
  readonly statusLabel: string;
  readonly yardName: string | null;
  readonly enteredAt: Date | null;
  readonly releasedAt: Date | null;
  readonly vehicleTypeId: string | null;
  readonly vehicleTypeName: string | null;
  readonly branchName: string | null;
  readonly uopName: string | null;
  readonly profileName: string | null;
  readonly originAuthority: string;
  readonly entryCount: number;
};

/** O que a planilha de Processos acrescenta à linha da movimentação. */
export type ProcessSheetFacts = {
  readonly sealNumber: string | null;
  readonly chassis: string | null;
  readonly entryPhotos: number;
  readonly exitPhotos: number;
  readonly fiscalNumbers: readonly string[];
};

export type RemovalRow = {
  readonly id: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly drv: string | null;
  readonly ownerName: string | null;
  readonly driverName: string | null;
  readonly uopName: string | null;
  readonly yardName: string | null;
  readonly enteredAt: Date | null;
  readonly releasedAt: Date | null;
};

export type GroupCounts = {
  readonly entered: number;
  readonly exited: number;
  readonly still_in_yard: number;
  readonly auction_exit: number;
};

export type VehicleTypeAggregation = {
  readonly vehicleTypeId: string | null;
  readonly name: string;
  readonly quantity: number;
  readonly percent: number | null;
};

export type ProcessMovementRepositoryResult = {
  readonly items: readonly ProcessMovementRow[];
  readonly total: number;
};

export type RemovalsAuthorityTotal = {
  readonly id: string | null;
  readonly label: string;
  readonly total: number;
};

export type RemovalsRepositoryResult = {
  readonly items: readonly RemovalRow[];
  readonly total: number;
  readonly byAuthority?: readonly RemovalsAuthorityTotal[];
};

export type ProcessMovementDto = {
  readonly items: readonly ProcessMovementRow[];
  readonly pagination: { readonly limit: number; readonly offset: number; readonly total: number };
  readonly groups: GroupCounts;
  readonly byVehicleType: readonly VehicleTypeAggregation[];
  readonly totalVehicles: number;
};

export type RemovalsDto = {
  readonly items: readonly RemovalRow[];
  readonly pagination: { readonly limit: number; readonly offset: number; readonly total: number };
  readonly totalVehicles: number;
  readonly byAuthority: readonly RemovalsAuthorityTotal[];
};

export type ProcessExportKind = "process_movements" | "removals";

export type ExpressedExport = {
  readonly status: 200;
  readonly file: ReportExportFile;
} | {
  readonly status: 202;
  readonly jobId: string;
};
