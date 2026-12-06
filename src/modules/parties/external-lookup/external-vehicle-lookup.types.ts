import type { ExternalLookupContext, ExternalLookupReservation, ExternalLookupCallItem, ExternalLookupCallPage, ExternalLookupPage, ExternalLookupQuotaState, ExternalLookupLimitItem, ExternalLookupLimitPage, ExternalLookupRepository } from "./external-lookup.types.js";

// ---- Provider extension (vehicle lookup) ----

export type VehicleRegistryVehicleResult = {
  readonly status: "FOUND";
  readonly vehicle: VehicleRegistryVehicle;
  readonly restrictions: readonly VehicleRegistryRestriction[];
  readonly observedAt: Date;
} | {
  readonly status: "NOT_FOUND";
};

export type VehicleRegistryVehicle = {
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly year: number | null;
  readonly chassis: string | null;
  readonly renavam: string | null;
};

export type VehicleRegistryRestriction = {
  readonly code: string;
  readonly description?: string;
  readonly observedAt?: Date;
};

// ---- Apply types (pure functions) ----

export type VehicleFillPlan = {
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly vehicleYear: number | null;
  readonly vehicleChassis: string | null;
  readonly vehicleRenavam: string | null;
  readonly fields: readonly string[];
};

export type VehicleProcessSnapshot = {
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly vehicleYear: number | null;
  readonly vehicleChassis: string | null;
  readonly vehicleRenavam: string | null;
  readonly vehicleUnidentified: boolean;
};

// ---- Service types ----

export type VehicleLookupInput = {
  readonly processId: string;
  readonly clientActionId: string;
};

export type VehicleLookupOutput = {
  readonly id: string;
  readonly lookupKind: "VEHICLE";
  readonly status: "FOUND" | "NOT_FOUND" | "FAILED";
  readonly source: string;
  readonly occurredAt: Date;
  readonly vehicleApplication: "FILLED" | "NO_EMPTY_FIELD" | "NOT_APPLIED" | null;
  readonly filledFields: readonly string[] | null;
  readonly vehicle: VehicleRegistryVehicle | null;
  readonly restrictions: readonly VehicleRegistryRestriction[] | null;
  readonly observedAt: Date | null;
  readonly remainingToday: number;
};

export type VehicleLookupCallItem = ExternalLookupCallItem & {
  readonly vehicleApplication: "FILLED" | "NO_EMPTY_FIELD" | "NOT_APPLIED" | null;
  readonly filledFields: readonly string[] | null;
  readonly vehicle: VehicleRegistryVehicle | null;
  readonly restrictions: readonly VehicleRegistryRestriction[] | null;
  readonly observedAt: Date | null;
};

export type VehicleLookupCallPage = {
  readonly items: readonly VehicleLookupCallItem[];
  readonly nextCursor: string | null;
};

// ---- Repository extension ----

export type VehicleContext = ExternalLookupContext;

export type RecordVehicleLookupInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly processId: string;
  readonly source: string;
  readonly unitCost: string;
  readonly currency: string;
  readonly reservation: ExternalLookupReservation;
  readonly result: VehicleRegistryVehicleResult;
  readonly clientActionId: string;
};

export type AccountedVehicleCall = {
  readonly id: string;
  readonly status: "FOUND" | "NOT_FOUND" | "FAILED";
  readonly source: string;
  readonly occurredAt: Date;
  readonly vehicleApplication: "FILLED" | "NO_EMPTY_FIELD" | "NOT_APPLIED" | null;
  readonly filledFields: readonly string[] | null;
  readonly vehicle: VehicleRegistryVehicle | null;
  readonly restrictions: readonly VehicleRegistryRestriction[] | null;
  readonly observedAt: Date | null;
  readonly performedBy: { readonly userId: string; readonly name: string };
};

export type AccountedVehicleCallPage = {
  readonly items: readonly AccountedVehicleCall[];
  readonly nextCursor: string | null;
};

export interface ExternalVehicleLookupRepository {
  getVehicleContext(tenantId: string, processId: string): Promise<VehicleContext | undefined>;
  recordVehicleResult(input: RecordVehicleLookupInput): Promise<AccountedVehicleCall>;
  recordUnappliedVehicleResult(input: RecordVehicleLookupInput): Promise<AccountedVehicleCall>;
  listVehicleCallsByProcess(tenantId: string, processId: string, page: ExternalLookupPage): Promise<AccountedVehicleCallPage>;
  reserve(tenantId: string, userId: string, now: Date, processId: string, clientActionId: string): Promise<ExternalLookupReservation>;
  recordFailure(input: Omit<RecordVehicleLookupInput, "result"> & { lookupKind: "VEHICLE" }, reason: string): Promise<AccountedVehicleCall>;
}

export type ExtendedExternalLookupRepository = ExternalLookupRepository & ExternalVehicleLookupRepository;
