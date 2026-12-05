import type { PartyActor } from "../party.types.js";

export type ExternalLookupActor = PartyActor;

/** B-LEG-M01-13a1 — as duas consultas pagas compartilham a porta, a cota, a reserva e a tabela de chamadas. */
export type ExternalLookupKind = "OWNER" | "VEHICLE";

export type ExternalOwner = {
  readonly displayName: string;
  readonly documentType: "CPF" | "CNPJ" | "FOREIGN" | "NONE";
  readonly documentKey?: string;
  readonly documentCountry?: string;
  readonly address?: {
    readonly street: string;
    readonly number?: string;
    readonly complement?: string;
    readonly neighborhood?: string;
    readonly city: string;
    readonly state: string;
    readonly postalCode?: string;
    readonly ibgeCode?: string;
  };
  readonly phone?: string;
  readonly email?: string;
};

export type VehicleRegistryLookupResult =
  | { readonly status: "FOUND"; readonly owner: ExternalOwner; readonly opaqueResult: Readonly<Record<string, unknown>> }
  | { readonly status: "NOT_FOUND"; readonly opaqueResult: Readonly<Record<string, unknown>> };

/**
 * B-LEG-M01-13a1 — resultado da consulta de VEÍCULO (placa/BIN) na MESMA porta. O adaptador converte a
 * resposta do provedor e DESCARTA o bruto: não existe campo de resposta crua neste tipo, logo dado de
 * pessoa não tem por onde passar (§3.1). `vehicle` e `restrictions` chegam como registro opaco de
 * propósito: a allowlist de chaves é aplicada pelas funções puras de `external-vehicle-lookup.apply.ts`.
 */
export type VehicleRegistryVehicleResult =
  | {
      readonly status: "FOUND";
      readonly vehicle: Readonly<Record<string, unknown>>;
      readonly restrictions: readonly Readonly<Record<string, unknown>>[];
      readonly observedAt: string | null;
    }
  | { readonly status: "NOT_FOUND" };

/** Porta compartilhada com B-LEG-M01-13: placa e proprietário usam o mesmo provedor e a mesma credencial. */
export interface VehicleRegistryProvider {
  readonly ready: boolean;
  readonly source: string;
  readonly unitCost: string;
  /** B-LEG-M01-13a1 — custo unitário da consulta de VEÍCULO; o de proprietário continua em `unitCost`. */
  readonly vehicleUnitCost: string;
  readonly currency: string;
  lookupOwnerByPlate(plate: string): Promise<VehicleRegistryLookupResult>;
  lookupVehicleByPlate(plate: string): Promise<VehicleRegistryVehicleResult>;
}

export type ExternalLookupContext = {
  readonly processId: string;
  readonly plate: string;
  /** Dimensões operacionais do processo para redução ao UserAccessScope do ator (RBAC_MATRIX.md:93). */
  readonly yardId: string | null;
  readonly authorityId: string | null;
};

export type ExternalLookupReservation = {
  /** Identificador da reserva; a compensação é idempotente por este id (t1-10). */
  readonly id: string;
  readonly remaining: number;
  /** Dia de negócio (America/Sao_Paulo) CONGELADO na reserva; a compensação usa este dia, nunca o atual. */
  readonly usageDate: string;
};

export type ExternalLookupOutcome = {
  readonly id: string;
  readonly status: "FOUND" | "NOT_FOUND" | "FAILED";
  readonly source: string;
  readonly occurredAt: Date;
  readonly partyId?: string;
  readonly partyCreated: boolean;
  readonly contactsAdded: number | null;
  readonly application: ExternalLookupApplication | null;
  /**
   * t1-14 (E-M08-10-achados-do-designer): quando o documento externo NÃO confirma a identidade do
   * proprietário já vinculado, nada é gravado na pessoa e o operador recebe uma SUGESTÃO — sempre
   * mascarada (decisão 3 do M08: máscara comum; dado completo só via parties:read_personal com trilha).
   */
  readonly ownerSuggestion?: ExternalLookupOwnerSuggestion;
};

export type ExternalLookupApplication = "OWNER_CREATED" | "OWNER_LINKED" | "CONTACTS_MERGED" | "SUGGESTION_MISMATCH" | "SUGGESTION_UNCONFIRMED" | "NOT_APPLIED";

/**
 * L1/L3 (B-LEG-M08-10C §3.6, Emenda 2 §E2.1.6). `usedToday` = uso do dia de São Paulo (inclui a reserva
 * ainda não liquidada); `unsettledToday` = reservas RESERVED do dia (busca em andamento ou órfã de queda);
 * `remainingToday` nunca é negativo e é 0 sem teto. A leitura não reserva, não chama o provedor e não escreve.
 */
export type ExternalLookupQuotaState = {
  readonly dailyLimit: number | null;
  readonly usedToday: number;
  readonly unsettledToday: number;
  readonly remainingToday: number;
  readonly businessDate: string;
  readonly resetsAt: Date;
};
export type ExternalLookupLimitItem = ExternalLookupQuotaState & { readonly userId: string; readonly name: string; readonly updatedAt: Date };
export type ExternalLookupPage = { readonly limit: number; readonly cursor?: string };
export type ExternalLookupLimitPage = { readonly businessDate: string; readonly resetsAt: Date; readonly items: readonly ExternalLookupLimitItem[]; readonly nextCursor: string | null };

/** L2 (§3.6): uma chamada do histórico do processo. Nunca carrega resultado privado, custo, moeda nem dado de proprietário. */
export type ExternalLookupCallItem = {
  readonly id: string;
  readonly occurredAt: Date;
  readonly status: "FOUND" | "NOT_FOUND" | "FAILED";
  readonly source: string;
  readonly failureReason: "timeout" | "provider_unavailable" | null;
  readonly application: ExternalLookupApplication | null;
  readonly contactsAdded: number | null;
  readonly partyId: string | null;
  readonly performedBy: { readonly userId: string; readonly name: string };
};
export type ExternalLookupCallPage = { readonly items: readonly ExternalLookupCallItem[]; readonly nextCursor: string | null };

export type ExternalLookupOwnerSuggestion = {
  readonly partyId: string;
  readonly reason: "IDENTITY_MISMATCH" | "IDENTITY_UNCONFIRMED";
  readonly externalDocumentType: "CPF" | "CNPJ" | "FOREIGN" | "NONE";
  readonly externalDocumentMasked: string | null;
  readonly externalDisplayNameMasked: string | null;
};

export type RecordLookupInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly processId: string;
  readonly source: string;
  readonly unitCost: string;
  readonly currency: string;
  /** B-LEG-M01-13a1 — tipo da chamada gravada; ausente = `OWNER` (o padrão da coluna). */
  readonly lookupKind?: ExternalLookupKind;
  readonly reservation: ExternalLookupReservation;
  readonly result: VehicleRegistryLookupResult;
};

export interface ExternalLookupRepository {
  getContext(tenantId: string, processId: string): Promise<ExternalLookupContext | undefined>;
  setDailyLimit(tenantId: string, userId: string, dailyLimit: number | null, actorId: string): Promise<void>;
  reserve(tenantId: string, userId: string, now: Date, processId: string, clientActionId?: string): Promise<ExternalLookupReservation>;
  getQuotaState(tenantId: string, userId: string, now: Date): Promise<ExternalLookupQuotaState>;
  listLimits(tenantId: string, now: Date, page: ExternalLookupPage): Promise<ExternalLookupLimitPage>;
  listCallsByProcess(tenantId: string, processId: string, page: ExternalLookupPage): Promise<ExternalLookupCallPage>;
  recordResult(input: RecordLookupInput): Promise<ExternalLookupOutcome>;
  recordUnappliedResult(input: RecordLookupInput): Promise<ExternalLookupOutcome>;
  recordFailure(input: Omit<RecordLookupInput, "result">, reason: string): Promise<ExternalLookupOutcome>;
}

export class ExternalLookupError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ExternalLookupError";
  }
}

/**
 * Emenda 1 §E1.1.2 item 3 — quem PERDE a transição da reserva em `recordResult`/`recordUnappliedResult`
 * (a reserva já saiu de RESERVED) não grava nada e rejeita 409 `reservation_already_settled`.
 * `settledAs` é interno: o tratador HTTP só emite `code`, `reason` e `message`.
 */
export class ExternalLookupReservationSettledError extends ExternalLookupError {
  constructor(readonly settledAs: "CONSUMED" | "RELEASED") {
    super(409, "EXTERNAL_LOOKUP_RESERVATION_SETTLED", "reservation_already_settled", "The external lookup reservation was already settled.");
    this.name = "ExternalLookupReservationSettledError";
  }
}

/** Falha do provedor gravada no histórico: só os dois motivos conhecidos saem; o resto vira `provider_unavailable`. */
export function publicFailureReason(value: string | null): "timeout" | "provider_unavailable" | null {
  if (value === null) return null;
  return value === "timeout" ? "timeout" : "provider_unavailable";
}
