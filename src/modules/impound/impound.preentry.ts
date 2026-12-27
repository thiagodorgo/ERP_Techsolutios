import { ImpoundError } from "./impound.types.js";
import { normalizePlateKey } from "../portal-shared/portal-crypto.js";

export const SIMPLE_PREENTRY_MODE = "simple_preentry";

// Apenas os campos do contrato da recepção. tenant_id é aceito e ignorado, nunca é autoridade.
const allowed = new Set([
  "entry_mode", "client_action_id", "clientActionId", "tenant_id", "profile_id", "origin_authority", "vehicle_unidentified", "yard_id",
  "vehicle_plate", "vehicle_chassis", "vehicle_renavam", "unidentified_reason", "vehicle_brand",
  "vehicle_model", "vehicle_color", "removal_document_number", "vehicle_year", "vehicle_category",
  "vehicle_type_id", "seal_number", "engine_number", "removal_called_time", "removal_arrival_time",
  "removal_distance_km", "removal_origin_city", "removal_destination_city", "driver_name", "owner_name",
  "owner_postal_code", "owner_street", "owner_number", "owner_complement", "owner_neighborhood",
  "owner_city", "owner_state", "owner_ibge", "branch_id", "uop_id", "origin_agent_name",
  "authority_case_number", "incident_report_number", "legal_basis", "declared_entered_at", "entry_date_reason",
]);
const moneyFields = new Set([
  "charges", "charge_items", "chargeItems", "charge_ids", "chargeIds", "amount", "currency", "tariff_id", "tariffId", "title_id", "titleId",
  "commission", "financial_institution_id", "financialInstitutionId", "unit_amount", "unitAmount", "total",
]);

const REQUIRED_AT_OPENING = ["owner_name", "vehicle_plate", "vehicle_model", "vehicle_color"] as const;

export function assertOpeningRequirements(body: Record<string, unknown>): void {
  const aliases = { owner_name: "ownerName", vehicle_plate: "vehiclePlate", vehicle_model: "vehicleModel", vehicle_color: "vehicleColor" } as const;
  const missing = REQUIRED_AT_OPENING.filter((field) => {
    const value = body[field] ?? body[aliases[field]];
    if (typeof value !== "string") return true;
    const visible = value.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim();
    // A placa só vale com conteúdo na chave normalizada ("---" não identifica o veículo).
    return field === "vehicle_plate" ? normalizePlateKey(visible) === "" : visible === "";
  });
  if (missing.length > 0) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "creation_requirement_missing", "Informe o proprietário, a placa, o modelo e a cor do veículo.", missing[0], { missing });
  }
}

export function normalizeSimplePreentry(body: Record<string, unknown>): Record<string, unknown> {
  for (const key of Object.keys(body)) {
    if (moneyFields.has(key)) {
      throw new ImpoundError(422, "IMPOUND_INVALID", "simple_preentry_money_forbidden", "Campos financeiros não são permitidos na pré-entrada.");
    }
  }
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "unknown_field", "Campo não permitido na pré-entrada.");
    }
  }
  if (typeof body.vehicle_unidentified !== "boolean") {
    throw new ImpoundError(400, "IMPOUND_INVALID", "required_field", "vehicleUnidentified is required.", "vehicleUnidentified");
  }
  // D-DONO-2412-RECIBO-CRITERIOS: o processo só abre com proprietário, placa, modelo e cor. A resposta diz tudo o que falta de uma vez.
  assertOpeningRequirements(body);
  // O parser da entrada existente lê entered_at; esse alias não é aceito na entrada externa.
  const { tenant_id: _ignored, declared_entered_at, ...rest } = body;
  return { ...rest, entered_at: declared_entered_at };
}
