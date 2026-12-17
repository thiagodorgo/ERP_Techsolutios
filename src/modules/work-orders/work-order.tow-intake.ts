import { createHash } from "node:crypto";

// B-LEG-M10-03b — contrato da ação de pré-entrada pelo app do guincho (ação v1, plano base §4.1).
// O endpoint continua o `mobile/sync/work-order-actions`; esta ação é discriminada por `type` e carrega a
// pré-entrada no `payload` com `version = "tow_intake_v1"`. Tenant, usuário, perfil, dinheiro, título,
// comissão e storage não entram pelo payload (vêm do JWT; o resto é proibido).

export const TOW_INTAKE_ACTION_TYPE = "work_order.tow_complete_with_intake" as const;
export const TOW_INTAKE_VERSION = "tow_intake_v1" as const;

// B-LEG-M10-03b (G-1/R4.2) — o gesto exige AS DUAS chaves em modo `all`: o canal do app e a liberação nominal.
// Régua do servidor: consumida pelo teste G8 (não duplica literal no catálogo de gates do app).
export const TOW_INTAKE_PERMISSIONS = ["mobile:tow:access", "mobile:tow:intake"] as const;

export type TowIntakeVehicle = {
  readonly plate: string;
  readonly brand: string;
  readonly model: string;
  readonly color: string;
  readonly chassis?: string;
  readonly renavam?: string;
};

export type TowIntakePerson = {
  readonly name: string;
  readonly document?: string;
  readonly phone?: string;
};

export type TowIntakeCall = {
  readonly called_at?: string;
  readonly arrival_at?: string;
  readonly origin?: string;
  readonly destination?: string;
  readonly notes?: string;
  readonly latitude?: number;
  readonly longitude?: number;
};

export type TowIntakePayload = {
  readonly work_order_id: string;
  readonly version: typeof TOW_INTAKE_VERSION;
  readonly drv_number: string;
  readonly vehicle: TowIntakeVehicle;
  readonly driver: TowIntakePerson;
  readonly owner: TowIntakePerson;
  readonly call?: TowIntakeCall;
};

export class TowIntakeValidationError extends Error {}

type RawRecord = Record<string, unknown>;

const VEHICLE_KEYS = ["plate", "brand", "model", "color", "chassis", "renavam"] as const;
const PERSON_KEYS = ["name", "document", "phone"] as const;
const CALL_KEYS = [
  "called_at",
  "arrival_at",
  "origin",
  "destination",
  "notes",
  "latitude",
  "longitude",
] as const;
const PAYLOAD_KEYS = ["work_order_id", "version", "drv_number", "vehicle", "driver", "owner", "call"] as const;

// Dinheiro, título, comissão, storage e identidade de tenant/usuário/perfil que chegarem no corpo são recusados.
// O fragmento é propositalmente amplo: a pré-entrada não fala de cobrança, então nada que cheire a isso passa.
const FORBIDDEN_FRAGMENTS = [
  "tenant",
  "user",
  "profile",
  "role",
  "permission",
  "money",
  "currency",
  "amount",
  "charge",
  "price",
  "fee",
  "commission",
  "title",
  "storage",
  "file",
  "binary",
  "path",
  "authorization",
  "token",
  "bearer",
] as const;

function assertSafeKey(key: string): void {
  const normalized = key.toLowerCase();
  if (FORBIDDEN_FRAGMENTS.some((fragment) => normalized.includes(fragment))) {
    throw new Error(`forbidden_intake_key:${key}`);
  }
}

function asRecord(value: unknown, field: string): RawRecord {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as RawRecord;
  }
  throw new Error(`invalid_intake_field:${field}`);
}

function assertKeys(record: RawRecord, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    assertSafeKey(key);
    if (!allowed.includes(key)) {
      throw new Error(`unknown_intake_key:${key}`);
    }
  }
}

function requiredString(record: RawRecord, key: string): string {
  const value = record[key];
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  throw new Error(`required_intake_field:${key}`);
}

function optionalString(record: RawRecord, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw new Error(`invalid_intake_field:${key}`);
}

function optionalNumber(record: RawRecord, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new Error(`invalid_intake_field:${key}`);
}

function pick<K extends string, V>(key: K, value: V): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: V });
}

function parseVehicle(value: unknown): TowIntakeVehicle {
  const record = asRecord(value, "vehicle");
  assertKeys(record, VEHICLE_KEYS);
  return {
    plate: requiredString(record, "plate"),
    brand: requiredString(record, "brand"),
    model: requiredString(record, "model"),
    color: requiredString(record, "color"),
    ...pick("chassis", optionalString(record, "chassis")),
    ...pick("renavam", optionalString(record, "renavam")),
  };
}

function parsePerson(value: unknown, field: string): TowIntakePerson {
  const record = asRecord(value, field);
  assertKeys(record, PERSON_KEYS);
  return {
    name: requiredString(record, "name"),
    ...pick("document", optionalString(record, "document")),
    ...pick("phone", optionalString(record, "phone")),
  };
}

function parseCall(value: unknown): TowIntakeCall | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value, "call");
  assertKeys(record, CALL_KEYS);
  const call: TowIntakeCall = {
    ...pick("called_at", optionalString(record, "called_at")),
    ...pick("arrival_at", optionalString(record, "arrival_at")),
    ...pick("origin", optionalString(record, "origin")),
    ...pick("destination", optionalString(record, "destination")),
    ...pick("notes", optionalString(record, "notes")),
    ...pick("latitude", optionalNumber(record, "latitude")),
    ...pick("longitude", optionalNumber(record, "longitude")),
  };
  return Object.keys(call).length > 0 ? call : undefined;
}

/**
 * Valida e normaliza o payload da ação `work_order.tow_complete_with_intake` (allowlist estrita do §4.1:
 * `work_order_id`, `version`, `vehicle.{plate,brand,model,color,chassis?,renavam?}`, `drv_number`,
 * `driver.{name,document?,phone?}`, `owner.{name,document?,phone?}` e `call.{...opcionais}`). Chave
 * desconhecida/forbidden ou campo faltando → `TowIntakeValidationError` (o sync traduz para item
 * `rejected`, sem escrita).
 */
export function parseTowIntakeV1(value: unknown): TowIntakePayload {
  try {
    return parseTowIntakePayload(asRecord(value, "payload"));
  } catch (error) {
    if (error instanceof TowIntakeValidationError) throw error;
    throw new TowIntakeValidationError(error instanceof Error ? error.message : "invalid_tow_intake");
  }
}

function parseTowIntakePayload(record: RawRecord): TowIntakePayload {
  assertKeys(record, PAYLOAD_KEYS);
  const version = requiredString(record, "version");
  if (version !== TOW_INTAKE_VERSION) {
    throw new TowIntakeValidationError(`unsupported_intake_version:${version}`);
  }
  return {
    work_order_id: requiredString(record, "work_order_id"),
    version: TOW_INTAKE_VERSION,
    drv_number: requiredString(record, "drv_number"),
    vehicle: parseVehicle(record.vehicle),
    driver: parsePerson(record.driver, "driver"),
    owner: parsePerson(record.owner, "owner"),
    ...(record.call !== undefined ? { call: parseCall(record.call) } : {}),
  };
}

// B-LEG-M10-03 (G-1/R4.4) — impressão digital canônica do payload normalizado. A ordem das chaves é
// determinística (recursiva, chaves ordenadas) e campos `undefined` não entram, então a mesma pré-entrada
// reenviada em qualquer ordem produz o mesmo hash. Serve de chave de idempotência do recibo durável.
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) sorted[key] = canonicalValue(entry);
    }
    return sorted;
  }
  return value;
}

export function canonicalTowIntakeHash(input: TowIntakePayload): string {
  return createHash("sha256").update(JSON.stringify(canonicalValue(input))).digest("hex");
}