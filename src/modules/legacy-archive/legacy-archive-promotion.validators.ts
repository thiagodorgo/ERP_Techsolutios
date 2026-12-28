// B-LEG-M14-03P — validação fail-closed do pedido de promoção. Os campos do processo novo reusam os
// MESMOS validadores do domínio vivo (impound), para que a promoção não crie um segundo contrato de
// lançamento: placa/chassi/Renavam normalizados, identidade mínima e perfil/pátio por UUID.
import { localDateStr } from "../../utils/local-calendar.js";
import { ImpoundError } from "../impound/impound.types.js";
import {
  assertIdentity,
  assertNonEmptyString,
  nullableYear,
  optionalString,
  parseChassis,
  parseOptionalUuid,
  parsePlate,
  parseRenavam,
  parseRequiredUuid,
  readOptionalBoolean,
} from "../impound/impound.validators.js";
import { parseOptionalVehicleCategory } from "../price-tables/price-table.validators.js";
import {
  PROMOTION_SCREEN,
  type LegacyIncludeInYardRequest,
  type LegacyPromotionRequest,
  type LegacyPromotionTarget,
} from "./legacy-archive-promotion.types.js";

export function parseLegacyPromotionRequest(body: Record<string, unknown>): LegacyPromotionRequest {
  if (body.mode !== undefined && body.mode !== "closed_record") {
    throw new LegacyArchivePromotionValidationError("mode_invalid");
  }
  return parseLegacyPromotionFields(body);
}

export function parseLegacyIncludeInYardRequest(
  body: Record<string, unknown>,
  { yardTimeZone, now = new Date() }: { readonly yardTimeZone: string; readonly now?: Date },
): LegacyIncludeInYardRequest {
  return {
    ...parseLegacyInclusionFields(body),
    entryDate: parseIncludeInYardEntryDate(body.entry_date, yardTimeZone, now),
  };
}

export function parseLegacyInclusionFields(body: Record<string, unknown>): Omit<LegacyIncludeInYardRequest, "entryDate"> {
  if (body.mode !== "include_in_yard") throw new LegacyArchivePromotionValidationError("mode_invalid");
  const { motivo, target } = parseLegacyPromotionFields(body);
  const { yardId } = target;
  if (!yardId) throw new LegacyArchivePromotionValidationError("yard_id_required");
  if (!target.vehiclePlate && !target.vehicleChassis && !target.vehicleRenavam) {
    throw new LegacyArchivePromotionValidationError("vehicle_identifier_required");
  }

  return { mode: "include_in_yard", motivo, target: { ...target, yardId } };
}

export function parseIncludeInYardEntryDate(value: unknown, yardTimeZone: string, now = new Date()): string {
  const entryDate = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) {
    throw new LegacyArchivePromotionValidationError("entry_date_invalid", 422);
  }
  const calendarDate = new Date(entryDate);
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== entryDate) {
    throw new LegacyArchivePromotionValidationError("entry_date_invalid", 422);
  }
  const today = localDateStr(now, yardTimeZone);
  if (entryDate < "1990-01-01" || entryDate > today) {
    throw new LegacyArchivePromotionValidationError("entry_date_out_of_range", 422);
  }
  return entryDate;
}

function parseLegacyPromotionFields(body: Record<string, unknown>): LegacyPromotionRequest {
  if (body.screen !== PROMOTION_SCREEN) throw new LegacyArchivePromotionValidationError("screen_invalid");
  const motivo = typeof body.motivo === "string" ? body.motivo.trim() : "";
  if (!motivo || motivo.length > 1000) throw new LegacyArchivePromotionValidationError("motivo_required");
  return { motivo, target: parseLegacyPromotionTarget(body.target) };
}

export function parseLegacyPromotionApprovalId(value: unknown): string {
  try {
    // O id vem da FILA DURÁVEL de aprovações: em banco é UUID; no adaptador em memória (dev/teste
    // contract-compatible, `CORE_SAAS_PERSISTENCE=memory`) é `approval_<hex>`. Exigir UUID aqui
    // fecharia um runtime suportado — valida-se presença e tamanho, como o fluxo de exportação trata
    // o próprio `approval_id` (legacy-archive.controller.ts).
    return assertNonEmptyString(value, "approval_id", 128);
  } catch (error) {
    throw promotionValidationFrom(error, "approval_id_invalid");
  }
}

export function parseLegacyPromotionRecordId(value: unknown): string {
  try {
    return parseRequiredUuid(value, "record_id");
  } catch (error) {
    throw promotionValidationFrom(error, "record_id_invalid");
  }
}

export function parseLegacyPromotionTarget(value: unknown): LegacyPromotionTarget {
  if (typeof value !== "object" || value === null) throw new LegacyArchivePromotionValidationError("target_required");
  const raw = value as Record<string, unknown>;
  try {
    const vehicleUnidentified = readOptionalBoolean(raw.vehicle_unidentified) ?? false;
    const vehiclePlate = parsePlate(raw.vehicle_plate);
    const vehicleChassis = parseChassis(raw.vehicle_chassis);
    const vehicleRenavam = parseRenavam(raw.vehicle_renavam);
    const unidentifiedReason = optionalString(raw.unidentified_reason, 500);
    assertIdentity({ vehiclePlate, vehicleChassis, vehicleRenavam, vehicleUnidentified, unidentifiedReason });
    return {
      profileId: parseRequiredUuid(raw.profile_id, "profile_id"),
      yardId: parseOptionalUuid(raw.yard_id, "yard_id"),
      vehiclePlate,
      vehicleChassis,
      vehicleRenavam,
      vehicleBrand: optionalString(raw.vehicle_brand, 80),
      vehicleModel: optionalString(raw.vehicle_model, 80),
      vehicleColor: optionalString(raw.vehicle_color, 40),
      vehicleYear: nullableYear(raw.vehicle_year) ?? undefined,
      vehicleCategory: parseOptionalVehicleCategory(raw.vehicle_category),
      vehicleTypeId: parseOptionalUuid(raw.vehicle_type_id, "vehicle_type_id"),
      vehicleUnidentified,
      unidentifiedReason,
      removalDocumentNumber: optionalString(raw.removal_document_number, 80),
      driverName: optionalString(raw.driver_name, 160),
      ownerName: optionalString(raw.owner_name, 160),
      originAuthority: assertNonEmptyString(raw.origin_authority, "origin_authority", 200),
      originAgentName: optionalString(raw.origin_agent_name, 160),
      authorityCaseNumber: optionalString(raw.authority_case_number, 80),
      incidentReportNumber: optionalString(raw.incident_report_number, 80),
      legalBasis: optionalString(raw.legal_basis, 240),
    };
  } catch (error) {
    throw promotionValidationFrom(error, "target_invalid");
  }
}

export class LegacyArchivePromotionValidationError extends Error {
  readonly code = "LEGACY_ARCHIVE_PROMOTION_INVALID";
  constructor(readonly reason: string, readonly statusCode: 400 | 422 = 400) {
    super("Os dados da promoção do registro antigo são inválidos.");
    this.name = "LegacyArchivePromotionValidationError";
  }
}

// Erros dos validadores do domínio vivo (ImpoundError/PriceTableError) são TRADUZIDOS para o erro do
// arquivo, preservando o reason original — a resposta não mistura os dois contratos.
function promotionValidationFrom(error: unknown, fallbackReason: string): LegacyArchivePromotionValidationError {
  if (error instanceof LegacyArchivePromotionValidationError) return error;
  if (error instanceof ImpoundError) return new LegacyArchivePromotionValidationError(error.reason);
  const reason = typeof error === "object" && error !== null && "reason" in error && typeof (error as { reason: unknown }).reason === "string"
    ? (error as { reason: string }).reason
    : fallbackReason;
  return new LegacyArchivePromotionValidationError(reason);
}
