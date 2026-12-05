import type { ExternalLookupPage, ExternalLookupReservation, VehicleRegistryVehicleResult } from "./external-lookup.types.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-13a1 (§3.1, §3.3, §3.6, §3.7) — tipos da consulta paga de VEÍCULO (placa/BIN).
//
// O alvo da escrita é a FICHA do processo (`impound_processes.vehicle_*`), nunca a identidade
// agregadora de terceiros: este módulo não lê nem escreve as tabelas do módulo de identidades
// (§3.3, A1.6, [V2], [S11], M12).
// -----------------------------------------------------------------------------------------------

/** A ficha do veículo como ela está no processo ANTES da consulta (§3.3). */
export type VehicleFichaCurrent = {
  readonly vehicleUnidentified: boolean;
  readonly vehicleChassis: string | null;
  readonly vehicleRenavam: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly vehicleYear: number | null;
};

/**
 * Contexto lido para os portões do POST (§3.2) e para o preenchimento (§3.3). `plate` já vem
 * normalizada e é `null` quando o processo não tem placa válida (portão 5, `plate_required`).
 */
export type VehicleLookupContext = VehicleFichaCurrent & {
  readonly processId: string;
  readonly plate: string | null;
  /** Dimensões operacionais para redução ao UserAccessScope do ator (RBAC_MATRIX.md:93). */
  readonly yardId: string | null;
  readonly authorityId: string | null;
  readonly status: string;
};

/** O que a consulta fez com a ficha (§3.4). Nulo em `NOT_FOUND` e em `FAILED`. */
export type VehicleLookupApplication = "FILLED" | "NO_EMPTY_FIELD" | "NOT_APPLIED";

/** §3.7 — os seis campos da ficha, cada um valor ou `null`. Chave desconhecida do provedor não entra. */
export type VehicleResultVehicle = {
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly year: number | null;
  readonly chassis: string | null;
  readonly renavam: string | null;
};

export type VehicleResultRestriction = { readonly code: string };

/**
 * O conteúdo privado de `external_lookup_calls.vehicle_result` (só em linha `VEHICLE` + `FOUND`).
 * É também a fonte da leitura (§3.6): sem ele, o dado pago sumiria ao recarregar a página.
 */
export type VehicleResultJson = {
  readonly vehicle: VehicleResultVehicle;
  readonly restrictions: readonly VehicleResultRestriction[];
  readonly observedAt: string | null;
  readonly filledFields: readonly string[];
};

/** §3.7 — allowlist do POST 201 (menos `remainingToday`, que o serviço acrescenta). */
export type VehicleLookupOutcome = {
  readonly id: string;
  readonly status: "FOUND" | "NOT_FOUND" | "FAILED";
  readonly source: string;
  readonly occurredAt: Date;
  readonly vehicleApplication: VehicleLookupApplication | null;
  readonly filledFields: readonly string[];
  readonly vehicle: VehicleResultVehicle | null;
  readonly restrictions: readonly VehicleResultRestriction[] | null;
  readonly observedAt: string | null;
};

/** §3.7 — allowlist de um item do histórico. Nunca carrega custo, moeda, `tenant_id` nem reserva. */
export type VehicleLookupCallItem = {
  readonly id: string;
  readonly occurredAt: Date;
  readonly status: "FOUND" | "NOT_FOUND" | "FAILED";
  readonly source: string;
  readonly failureReason: "timeout" | "provider_unavailable" | null;
  readonly vehicleApplication: VehicleLookupApplication | null;
  readonly filledFields: readonly string[];
  readonly vehicle: VehicleResultVehicle | null;
  readonly restrictions: readonly VehicleResultRestriction[] | null;
  readonly observedAt: string | null;
  readonly performedBy: { readonly userId: string; readonly name: string };
};

export type VehicleLookupCallPage = { readonly items: readonly VehicleLookupCallItem[]; readonly nextCursor: string | null };

export type RecordVehicleLookupInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly processId: string;
  readonly source: string;
  /** Custo unitário da consulta de VEÍCULO (`vehicleUnitCost` da porta) — privado, nunca respondido. */
  readonly unitCost: string;
  readonly currency: string;
  readonly reservation: ExternalLookupReservation;
  readonly result: VehicleRegistryVehicleResult;
};

/**
 * §3.1 — implementada pelas DUAS classes existentes (`InMemoryExternalLookupRepository` e
 * `PrismaExternalLookupRepository`): uma integração, uma credencial, um repositório.
 */
export interface ExternalVehicleLookupRepository {
  getVehicleContext(tenantId: string, processId: string): Promise<VehicleLookupContext | undefined>;
  recordVehicleResult(input: RecordVehicleLookupInput): Promise<VehicleLookupOutcome>;
  recordUnappliedVehicleResult(input: RecordVehicleLookupInput): Promise<VehicleLookupOutcome>;
  listVehicleCallsByProcess(tenantId: string, processId: string, page: ExternalLookupPage): Promise<VehicleLookupCallPage>;
}
