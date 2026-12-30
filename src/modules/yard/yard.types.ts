import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { TermTemplate } from "../branches/branch.types.js";
import { VEHICLE_CATEGORIES } from "../vehicle-types/vehicle-types.types.js";

export type YardActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Ω5P PR-01 — enums em INGLÊS validados na APP (sem CHECK de enum no banco). Labels PT-BR ficam no DTO.
export const YARD_AREA_KINDS = ["BLOCK", "CORRIDOR", "ROW"] as const;
export type YardAreaKind = (typeof YARD_AREA_KINDS)[number];

// B-LEG-M12-06 — lista única: vaga/entrada herdam o MESMO domínio fixo do bloco de tipos de veículo
// (MOTORCYCLE|CAR|TRUCK), mais ANY = "qualquer veículo" (ANY não é categoria de preço/tarifa).
// HEAVY legado deixa de existir (→ TRUCK na migração aditiva de dados).
export const VEHICLE_CLASSES = ["ANY", ...VEHICLE_CATEGORIES] as const;
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];

export const SPOT_STATUSES = ["FREE", "OCCUPIED", "BLOCKED"] as const;
export type SpotStatus = (typeof SPOT_STATUSES)[number];

// Pátio físico (local de guarda). A capacidade REAL é COUNT(spots); capacityHint é advisory.
export type Yard = {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId?: string;
  readonly yardGroupId?: string;
  readonly name: string;
  readonly address: string;
  readonly capacityHint?: number;
  readonly timezone: string;
  readonly active: boolean;
  // B-LEG-IMPRESSOS-F2d — só vale para o termo quando o pátio não tem filial (senão vale o da filial).
  readonly termTemplate: TermTemplate;
  readonly policeStationId?: string;
  readonly financialAccountId?: string;
  readonly document?: string;
  readonly legalName?: string;
  readonly tradeName?: string;
  readonly cityIbgeCode?: string;
  readonly street?: string;
  readonly addressNumber?: string;
  readonly addressComplement?: string;
  readonly addressNeighborhood?: string;
  readonly addressCity?: string;
  readonly addressState?: string;
  readonly zipCode?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly managerName?: string;
  readonly managerDocument?: string;
  readonly bankCode?: string;
  readonly bankAgency?: string;
  readonly bankAgencyDigit?: string;
  readonly bankAccount?: string;
  readonly bankAccountDigit?: string;
  readonly bankAccountType?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Área hierárquica (quadra→corredor→fileira).
export type YardArea = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string;
  readonly parentId?: string;
  readonly kind: YardAreaKind;
  readonly name: string;
  readonly covered: boolean;
  readonly vehicleClass: VehicleClass;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Vaga — a unidade de ocupação (I1). currentProcessId sem FK dura em PR-01.
export type YardSpot = {
  readonly id: string;
  readonly tenantId: string;
  readonly areaId: string;
  readonly code: string;
  readonly covered: boolean;
  readonly vehicleClass: VehicleClass;
  readonly status: SpotStatus;
  readonly currentProcessId?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// B-GRV-PATIO-CONTA-ALHEIA — quem liga a conta ao pátio e se confirmou dividir a conta com outro pátio. O serviço
// manda sempre que a conta vem no corpo; o repositório de produção recusa a conta sem isto.
export type YardAccountLink = {
  readonly actorUserId: string;
  readonly confirmShared: boolean;
};

export type CreateYardInput = {
  readonly tenantId: string;
  // B-PATIO-FILIAL-OBRIGATORIA — todo pátio tem filial (D-DONO-1812 PATIO-SEMPRE-COM-FILIAL).
  readonly branchId: string;
  // B-CADASTROS-COMPLETOS (F3) — todo pátio tem grupo (Obrigatório via POST /yards; o repositório Prisma exige).
  readonly yardGroupId?: string;
  readonly name: string;
  readonly address: string;
  readonly capacityHint?: number;
  readonly timezone: string;
  readonly active?: boolean;
  readonly termTemplate?: TermTemplate;
  readonly policeStationId?: string;
  readonly financialAccountId?: string;
  readonly accountLink?: YardAccountLink;
  readonly document?: string;
  readonly legalName?: string;
  readonly tradeName?: string;
  readonly cityIbgeCode?: string;
  readonly street?: string;
  readonly addressNumber?: string;
  readonly addressComplement?: string;
  readonly addressNeighborhood?: string;
  readonly addressCity?: string;
  readonly addressState?: string;
  readonly zipCode?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly managerName?: string;
  readonly managerDocument?: string;
  readonly bankCode?: string;
  readonly bankAgency?: string;
  readonly bankAgencyDigit?: string;
  readonly bankAccount?: string;
  readonly bankAccountDigit?: string;
  readonly bankAccountType?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateYardInput = {
  readonly tenantId: string;
  readonly yardId: string;
  // B-PATIO-FILIAL-OBRIGATORIA — a filial só troca, nunca sai: sem `null`.
  readonly branchId?: string;
  // Só grava a filial se a origem ainda for a que o serviço autorizou.
  readonly expectedBranchId?: string;
  // B-CADASTROS-COMPLETOS (F3) — mover pátio de grupo (só empresa inteira); sem `null` (grupo nunca sai).
  readonly yardGroupId?: string;
  readonly name?: string;
  readonly address?: string;
  readonly capacityHint?: number | null;
  readonly timezone?: string;
  readonly active?: boolean;
  readonly termTemplate?: TermTemplate;
  readonly policeStationId?: string | null;
  readonly financialAccountId?: string | null;
  readonly accountLink?: YardAccountLink;
  readonly document?: string | null;
  readonly legalName?: string | null;
  readonly tradeName?: string | null;
  readonly cityIbgeCode?: string | null;
  readonly street?: string | null;
  readonly addressNumber?: string | null;
  readonly addressComplement?: string | null;
  readonly addressNeighborhood?: string | null;
  readonly addressCity?: string | null;
  readonly addressState?: string | null;
  readonly zipCode?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly managerName?: string | null;
  readonly managerDocument?: string | null;
  readonly bankCode?: string | null;
  readonly bankAgency?: string | null;
  readonly bankAgencyDigit?: string | null;
  readonly bankAccount?: string | null;
  readonly bankAccountDigit?: string | null;
  readonly bankAccountType?: string | null;
  readonly latitude?: number | null;
  readonly longitude?: number | null;
  readonly updatedBy?: string;
};

export type ListYardInput = {
  readonly tenantId: string;
  readonly branchId?: string;
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  readonly active?: boolean;
  readonly search?: string;
  readonly missingFiscal?: boolean;
  readonly missingComplete?: boolean;
  readonly limit: number;
  readonly offset: number;
};

export type ListYardResult = {
  readonly items: readonly Yard[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateYardAreaInput = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly parentId?: string;
  readonly kind: YardAreaKind;
  readonly name: string;
  readonly covered?: boolean;
  readonly vehicleClass?: VehicleClass;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateYardAreaInput = {
  readonly tenantId: string;
  readonly areaId: string;
  readonly name?: string;
  readonly covered?: boolean;
  readonly vehicleClass?: VehicleClass;
  readonly updatedBy?: string;
};

export type ListYardAreaInput = {
  readonly tenantId: string;
  readonly yardId: string;
};

export type CreateYardSpotInput = {
  readonly tenantId: string;
  readonly areaId: string;
  readonly code: string;
  readonly covered?: boolean;
  readonly vehicleClass?: VehicleClass;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateYardSpotInput = {
  readonly tenantId: string;
  readonly spotId: string;
  readonly code?: string;
  readonly covered?: boolean;
  readonly vehicleClass?: VehicleClass;
  // Bloqueio operacional FREE⇄BLOCKED (sem processo). Alocação/liberação = OccupancyService.
  readonly status?: Extract<SpotStatus, "FREE" | "BLOCKED">;
  readonly updatedBy?: string;
};

export type ListYardSpotInput = {
  readonly tenantId: string;
  readonly areaId: string;
};

export type ListYardSpotByYardInput = {
  readonly tenantId: string;
  readonly yardId: string;
};

// Ocupação (I1) — insumos dos métodos do OccupancyService (exercitados por teste em PR-01; HTTP = PR-06).
export type AllocateSpotInput = {
  readonly tenantId: string;
  readonly actorId?: string;
  readonly spotId: string;
  readonly processId: string;
};

export type VacateSpotInput = {
  readonly tenantId: string;
  readonly actorId?: string;
  readonly spotId: string;
  // Obrigatório dizer (sem `?`): o veículo que quem chama julga estar na vaga; `undefined` só para quem não tem processo.
  readonly expectedProcessId: string | undefined;
};

export type MoveSpotInput = {
  readonly tenantId: string;
  readonly actorId?: string;
  readonly fromSpotId: string;
  readonly toSpotId: string;
  readonly expectedProcessId: string | undefined;
};

/** B-PATIO-FILIAL-OBRIGATORIA — o mínimo da filial que o serviço do pátio lê para validar o vínculo. */
export type YardBranchRef = {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
};

/**
 * Aviso da conta dividida. `yardNames` só traz pátio que a pessoa alcança; se há outro fora do alcance dela, sai apenas
 * `hasYardsOutOfReach`, sem nome nem quantidade. `yardCount` só vai para quem vê a organização inteira.
 */
export type YardSharedAccountDetails = {
  readonly yardNames: readonly string[];
  readonly hasYardsOutOfReach?: true;
  readonly yardCount?: number;
};

export class YardError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly details?: YardSharedAccountDetails,
  ) {
    super(message);
    this.name = "YardError";
  }
}

/** A vaga informada está com outro veículo: mover ou esvaziar por ela mexeria no veículo errado. */
export function spotProcessMismatchError(): YardError {
  return new YardError(409, "SPOT_PROCESS_MISMATCH", "spot_process_mismatch", "Esta vaga está ocupada por outro veículo. Atualize a tela e tente de novo.");
}
