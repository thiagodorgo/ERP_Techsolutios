import { createHash } from "node:crypto";

import { parseOptionalVehicleCategory } from "../price-tables/price-table.validators.js";
import {
  nullableYear,
  optionalString,
  parseChassis,
  parseOptionalClock,
  parseOptionalDistance,
  parseOptionalUuid,
  parsePlate,
  parseRenavam,
  readOptionalBoolean,
} from "./impound.validators.js";

// B-GRV-PROCESSO-ENTRADA-REENVIO — impressão digital do pedido de abertura. O mesmo envio, repetido, tem de dar a mesma
// impressão; qualquer dado diferente, outra. Por isso cada campo passa pelo MESMO validador que `create` usa (espaço,
// maiúscula, `camelCase` e vazio contra ausente não mudam nada) e a lista é fechada: campo novo em `create` sem entrar
// aqui reprova o T-03. Ficam de fora o relógio do servidor, a chave e a confirmação do aviso de placa.

type RawRecord = Record<string, unknown>;

// Os validadores que moram no serviço chegam por parâmetro, para não haver duas cópias da regra nem ciclo de módulos.
export type OpenRequestParsers = {
  readonly enteredAt: (value: unknown) => Date | undefined;
  readonly chargeItems: (value: unknown) => readonly unknown[];
  readonly postalCode: (value: unknown) => string | undefined;
  readonly state: (value: unknown) => string | undefined;
  readonly ibge: (value: unknown) => string | undefined;
};

type FieldParser = (value: unknown, parsers: OpenRequestParsers) => unknown;

const text = (maxLength: number): FieldParser => (value) => optionalString(value, maxLength);
const uuid = (field: string): FieldParser => (value) => parseOptionalUuid(value, field)?.toLowerCase();

// Nome do campo no corpo (snake_case; a forma camelCase é derivada) → validador.
export const OPEN_REQUEST_FIELDS: Readonly<Record<string, FieldParser>> = {
  vehicle_unidentified: (value) => readOptionalBoolean(value) ?? false,
  vehicle_plate: parsePlate,
  vehicle_chassis: parseChassis,
  vehicle_renavam: parseRenavam,
  unidentified_reason: text(500),
  vehicle_brand: text(80),
  vehicle_model: text(80),
  vehicle_color: text(40),
  vehicle_year: (value) => nullableYear(value) ?? undefined,
  vehicle_category: (value) => parseOptionalVehicleCategory(value),
  vehicle_type_id: uuid("vehicleTypeId"),
  profile_id: uuid("profileId"),
  yard_id: uuid("yardId"),
  branch_id: uuid("branchId"),
  uop_id: uuid("uopId"),
  removal_document_number: text(80),
  seal_number: text(80),
  engine_number: text(120),
  removal_called_time: (value) => parseOptionalClock(value, "removalCalledTime"),
  removal_arrival_time: (value) => parseOptionalClock(value, "removalArrivalTime"),
  removal_distance_km: (value) => parseOptionalDistance(value, "removalDistanceKm"),
  removal_origin_city: text(160),
  removal_destination_city: text(160),
  driver_name: text(160),
  owner_name: text(160),
  owner_postal_code: (value, parsers) => parsers.postalCode(value),
  owner_street: text(160),
  owner_number: text(30),
  owner_complement: text(120),
  owner_neighborhood: text(120),
  owner_city: text(120),
  owner_state: (value, parsers) => parsers.state(value),
  owner_ibge: (value, parsers) => parsers.ibge(value),
  origin_authority: text(200),
  origin_agent_name: text(160),
  authority_case_number: text(80),
  incident_report_number: text(80),
  legal_basis: text(240),
  service_order_id: uuid("serviceOrderId"),
  financial_institution_id: uuid("financialInstitutionId"),
  supplier_id: uuid("supplierId"),
  tow_driver_id: uuid("towDriverId"),
  authority_credential_id: uuid("authorityCredentialId"),
  entered_at: (value, parsers) => parsers.enteredAt(value)?.toISOString(),
  entry_date_reason: text(500),
  charge_items: (value, parsers) => parsers.chargeItems(value),
};

// Campos que nasceram depois da chave do envio: ausentes, ficam FORA do resumo, senão a abertura gravada antes deles
// não reconheceria o próprio reenvio. Campo novo em `OPEN_REQUEST_FIELDS` entra também aqui.
const ADDED_AFTER_FIRST_RELEASE: ReadonlySet<string> = new Set(["supplier_id", "tow_driver_id", "authority_credential_id"]);

const camelCase = (field: string): string => field.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

export function impoundOpenRequestHash(body: RawRecord, parsers: OpenRequestParsers): string {
  const normalized = Object.entries(OPEN_REQUEST_FIELDS).flatMap(([field, parse]) => {
    const value = parse(body[field] ?? body[camelCase(field)], parsers) ?? null;
    return value === null && ADDED_AFTER_FIRST_RELEASE.has(field) ? [] : [[field, value]];
  });
  if (body.entry_mode === "simple_preentry") normalized.push(["entry_mode", "simple_preentry"]);
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}
