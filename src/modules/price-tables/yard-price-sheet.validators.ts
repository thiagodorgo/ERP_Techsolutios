import { PRICING_MODES, YardPriceSheetError, type PricingMode } from "./yard-price-sheet.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

export function parseVehicleCategory(value: unknown): string {
  const normalized = assertNonEmptyString(value, "vehicleCategory", 40).toUpperCase();
  if (!/^[A-Z0-9_]+$/.test(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_vehicle_category", "vehicleCategory must contain only letters, digits and underscore.");
  }
  return normalized;
}

export function parseItemName(value: unknown): string {
  return assertNonEmptyString(value, "name", 160);
}

export function parseOptionalItemName(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  return parseItemName(normalized);
}

export function parsePricingMode(value: unknown): PricingMode {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(PRICING_MODES as readonly string[]).includes(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_pricing_mode", `pricingMode must be one of: ${PRICING_MODES.join(", ")}.`);
  }
  return normalized as PricingMode;
}

export function parseOptionalPricingMode(value: unknown): PricingMode | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  return parsePricingMode(normalized);
}

export function parseSheetItemValue(value: unknown): number {
  if (value === undefined || value === null || value === "") {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "required_field", "value is required.");
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_value", "value must be a number greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSheetItemValue(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseSheetItemValue(value);
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (!uuidPattern.test(normalized)) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new YardPriceSheetError(400, "YARD_PRICE_SHEET_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

