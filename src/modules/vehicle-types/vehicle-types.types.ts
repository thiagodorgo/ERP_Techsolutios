import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type VehicleTypeActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B) — categorias FIXAS do ERP que regem preço e tarifa.
// Fonte única do domínio ("lista única e consistente"): MOTORCYCLE | CAR | TRUCK. O cadastro editável
// de tipos de veículo aponta cada tipo para UMA destas categorias (a lista da vaga/cobrança herda a
// mesma fonte no front). Labels PT-BR ficam aqui e no DTO.
export const VEHICLE_CATEGORIES = ["MOTORCYCLE", "CAR", "TRUCK"] as const;
export type VehicleCategory = (typeof VEHICLE_CATEGORIES)[number];

export const VEHICLE_CATEGORY_LABELS: Readonly<Record<VehicleCategory, string>> = {
  MOTORCYCLE: "Motocicleta",
  CAR: "Automóvel",
  TRUCK: "Caminhão / Pesado",
};

export function isVehicleCategory(value: unknown): value is VehicleCategory {
  return typeof value === "string" && (VEHICLE_CATEGORIES as readonly string[]).includes(value);
}

// Cadastro de tipo de veículo. Chave natural = [tenant_id, name] (409 vehicle_type_name_exists). Desativação
// lógica via is_active=false (sem delete físico): tipo inativo não aparece em lançamento novo mas
// preserva histórico. category aponta para uma categoria FIXA (D-MIG-TIPOS-VEICULO-A-E-B).
export type VehicleType = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly category: VehicleCategory;
  readonly description?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListVehicleTypeInput = {
  readonly tenantId: string;
  readonly isActive?: boolean;
  readonly category?: VehicleCategory;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListVehicleTypeResult = {
  readonly items: readonly VehicleType[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateVehicleTypeInput = Omit<
  VehicleType,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
};

export type UpdateVehicleTypeInput = Partial<
  Pick<
    VehicleType,
    "name" | "category" | "description" | "isActive" | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly vehicleTypeId: string;
};

export class VehicleTypeError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "VehicleTypeError";
  }
}