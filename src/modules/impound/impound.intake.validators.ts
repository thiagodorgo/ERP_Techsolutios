import { ImpoundError } from "./impound.types.js";
import {
  AUXILIARY_PHOTO_POSITIONS,
  ENTRY_PHOTO_POSITIONS,
  EXIT_PHOTO_POSITIONS,
  PHOTO_SET_CODES,
  PHOTO_STAGES,
  SIGNATURE_STATUSES,
  type PhotoPosition,
  type PhotoSetCode,
  type PhotoStage,
  type SignatureStatus,
} from "./impound.intake.types.js";

// SET code da foto — validado NO SERVIDOR (nunca metadata livre do cliente).
export function parsePhotoSetCode(value: unknown): PhotoSetCode {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(PHOTO_SET_CODES as readonly string[]).includes(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_photo_set", `set must be one of: ${PHOTO_SET_CODES.join(", ")}.`);
  }
  return normalized as PhotoSetCode;
}

export function parsePhotoStage(value: unknown): PhotoStage {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(PHOTO_STAGES as readonly string[]).includes(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_photo_stage", `stage must be one of: ${PHOTO_STAGES.join(", ")}.`);
  }
  return normalized as PhotoStage;
}

export function parsePhotoPosition(stage: PhotoStage, value: unknown): PhotoPosition {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  const allowed = stage === "ENTRY"
    ? ENTRY_PHOTO_POSITIONS
    : stage === "EXIT"
      ? EXIT_PHOTO_POSITIONS
      : AUXILIARY_PHOTO_POSITIONS;
  if (!(allowed as readonly string[]).includes(normalized)) {
    throw new ImpoundError(
      400,
      "IMPOUND_INVALID",
      "invalid_photo_position",
      `position is not valid for stage ${stage}.`,
    );
  }
  return normalized as PhotoPosition;
}

export function parseSignatureStatus(value: unknown): SignatureStatus | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(SIGNATURE_STATUSES as readonly string[]).includes(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_signature_status", `signature_status must be one of: ${SIGNATURE_STATUSES.join(", ")}.`);
  }
  return normalized as SignatureStatus;
}

// km Decimal(10,1) — aceita number|string, devolve STRING canônica com 1 casa (nunca number no domínio/payload).
export function parseNullableOdometer(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const numeric = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_odometer", "odometer_km must be a non-negative number.");
  }
  if (numeric > 9_999_999.9) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_odometer", "odometer_km exceeds the allowed range.");
  }
  return numeric.toFixed(1);
}

// ── B-LEG-M02-13a — Ficha de Avaliação: 6 campos OPCIONAIS do veículo ────────────────────────────────────────
// Todos nullable-PATCH (undefined = não mexe; ""/null = limpa). plate_condition/fuel_type são TEXTO LIVRE capado
// a 120 (E-3 da crítica: sem lista fechada no servidor; a lista fechada é decisão futura P-2). fuel_quantity é
// Decimal(10,1) servido como STRING (mesmo invariante do odometer_km; nunca number no domínio/payload).

// Inteiro opcional capado [min, max]; rejeita não-inteiro e fora de faixa com 400.
function parseNullableBoundedInt(value: unknown, field: string, reason: string, min: number, max: number): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const numeric = typeof value === "number" ? value : /^-?[0-9]+$/.test(String(value).trim()) ? Number(String(value).trim()) : NaN;
  if (!Number.isInteger(numeric) || numeric < min || numeric > max) {
    throw new ImpoundError(400, "IMPOUND_INVALID", reason, `${field} must be an integer between ${min} and ${max}.`, field);
  }
  return numeric;
}

// Quantidade de portas: inteiro 0–99.
export function parseNullableDoorCount(value: unknown): number | null | undefined {
  return parseNullableBoundedInt(value, "door_count", "invalid_door_count", 0, 99);
}

// Ano de fabricação: inteiro 1900 … ano corrente + 1.
export function parseNullableManufactureYear(value: unknown): number | null | undefined {
  return parseNullableBoundedInt(value, "manufacture_year", "invalid_manufacture_year", 1900, new Date().getUTCFullYear() + 1);
}

// Texto livre opcional capado a 120 (sem lista fechada — E-3). trim; ""/null = limpa.
function parseNullableCappedText(value: unknown, field: string, reason: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new ImpoundError(400, "IMPOUND_INVALID", reason, `${field} must be a string.`, field);
  }
  const normalized = value.trim();
  if (normalized === "") return null;
  if (normalized.length > 120) {
    throw new ImpoundError(400, "IMPOUND_INVALID", reason, `${field} must be at most 120 characters.`, field);
  }
  return normalized;
}

// Estado da placa: texto livre ≤120 (nome de coluna plate_condition; nunca plate_status).
export function parseNullablePlateCondition(value: unknown): string | null | undefined {
  return parseNullableCappedText(value, "plate_condition", "invalid_plate_condition");
}

// Tipo de combustível: texto livre ≤120.
export function parseNullableFuelType(value: unknown): string | null | undefined {
  return parseNullableCappedText(value, "fuel_type", "invalid_fuel_type");
}

// Quantidade de combustível em litros, Decimal(10,1) STRING com 1 casa (aceita number|string, devolve STRING).
export function parseNullableFuelQuantity(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const numeric = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_fuel_quantity", "fuel_quantity must be a non-negative number.", "fuel_quantity");
  }
  if (numeric > 9_999_999.9) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_fuel_quantity", "fuel_quantity exceeds the allowed range.", "fuel_quantity");
  }
  return numeric.toFixed(1);
}

// Veio com chave: tri-state (não informado = null; aceita boolean, "true"/"false", 1/0).
export function parseNullableHasKey(value: unknown): boolean | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1" || value === 1) return true;
  if (value === "false" || value === "0" || value === 0) return false;
  throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_has_key", "has_key must be a boolean.", "has_key");
}

// Data ISO obrigatória/opcional da vistoria.
export function parseInspectedAt(value: unknown): Date {
  const date = coerceDate(value);
  if (!date) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_inspected_at", "inspected_at must be a valid ISO date.");
  }
  return date;
}

export function parseNullableDate(value: unknown, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const date = coerceDate(value);
  if (!date) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_date", `${field} must be a valid ISO date.`);
  }
  return date;
}

function coerceDate(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

// Conjuntos obrigatórios configurados no perfil (PATCH-friendly): array de SET codes conhecidos.
export function parseRequiredPhotoSets(value: unknown): PhotoSetCode[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_required_photo_sets", "required_photo_sets must be an array of set codes.");
  }
  return value.map((entry) => parsePhotoSetCode(entry));
}
