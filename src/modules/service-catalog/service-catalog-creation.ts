// Regra de criação do serviço sem dependência de ambiente: a carga do legado usa a mesma régua da tela.
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import type { ServiceCatalog } from "./service-catalog.types.js";
import { ServiceCatalogError } from "./service-catalog.types.js";
import {
  parseName,
  parseOptionalBasePrice,
  parseOptionalCategory,
  parseOptionalCustodyProfileId,
  parseOptionalDescription,
  parseOptionalDurationMinutes,
  parseOptionalQuantityTerm,
  parseOptionalServiceType,
  parseOptionalStatus,
  parseRequiresDestination,
  readOptionalBoolean,
} from "./service-catalog.validators.js";

type RawRecord = Record<string, unknown>;

export function completeService(body: RawRecord, current?: ServiceCatalog) {
  const category = body.category === undefined ? current?.category : parseOptionalCategory(body.category);
  const serviceType = body.service_type === undefined && body.serviceType === undefined ? current?.serviceType : parseOptionalServiceType(body.service_type ?? body.serviceType);
  const pricingMode = body.pricing_mode ?? body.pricingMode ?? current?.pricingMode;
  const priceInput = body.base_price !== undefined ? body.base_price : body.basePrice;
  const basePrice = priceInput === undefined ? current?.basePrice : parseOptionalBasePrice(priceInput);
  const vehicle = body.is_vehicle_service ?? body.isVehicleService ?? current?.isVehicleService;
  for (const [field, value] of [["category", category], ["service_type", serviceType], ["pricing_mode", pricingMode]] as const) {
    if (!value) throw new ServiceCatalogError(422, "SERVICE_CATALOG_INVALID", "service_incomplete", `${field} is required.`);
  }
  if ((pricingMode !== "fixed" && pricingMode !== "on_estimate") || (pricingMode === "fixed" && !(basePrice !== undefined && basePrice > 0)) || (pricingMode === "on_estimate" && basePrice !== undefined)) {
    throw new ServiceCatalogError(422, "SERVICE_CATALOG_INVALID", "service_incomplete", "pricing_mode and base_price are inconsistent.");
  }
  if (typeof vehicle !== "boolean") {
    throw new ServiceCatalogError(422, "SERVICE_CATALOG_INVALID", "service_is_vehicle_required", "is_vehicle_service must be declared as true or false.");
  }
  return { category, serviceType, pricingMode, basePrice, isVehicleService: vehicle } as const;
}
export function parseServiceCatalogCreation(body: RawRecord) {
  const complete = completeService(body);
  assertCreationRequirements("serviceCatalog", { category: complete.category, type: complete.serviceType, pricing_mode: complete.pricingMode, is_vehicle_service: complete.isVehicleService });
  return {
    ...complete,
    name: parseName(body.name),
    description: parseOptionalDescription(body.description),
    requiresDestination: parseRequiresDestination(body.requires_destination ?? body.requiresDestination) ?? false,
    estimatedDurationMinutes: parseOptionalDurationMinutes(body.estimated_duration_minutes ?? body.estimatedDurationMinutes),
    freeAllowance: parseOptionalQuantityTerm(body.free_allowance ?? body.freeAllowance, "freeAllowance"),
    quantityCap: parseOptionalQuantityTerm(body.quantity_cap ?? body.quantityCap, "quantityCap"),
    custodyProfileId: parseOptionalCustodyProfileId(body.custody_profile_id ?? body.custodyProfileId),
    status: parseOptionalStatus(body.status) ?? "active",
    isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
  };
}
