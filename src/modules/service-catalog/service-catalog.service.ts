import { env } from "../../config/env.js";
import { resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { memoryOrganizationScopeReader, reachesProfile } from "../jurisdiction/jurisdiction.service.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import {
  InMemoryServiceCatalogRepository,
  type ServiceCatalogRepository,
} from "./service-catalog.repository.js";
import type {
  ProfileUsingDailyService,
  ServiceCatalog,
  ServiceCatalogActorContext,
  ListServiceCatalogInput,
  ListServiceCatalogResult,
  UpdateServiceCatalogInput,
} from "./service-catalog.types.js";
import { ServiceCatalogError } from "./service-catalog.types.js";
import {
  parseCustodyProfilePatch,
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalBasePrice,
  parseOptionalCategory,
  parseOptionalCustodyProfileId,
  parseOptionalDescription,
  parseOptionalDurationMinutes,
  parseOptionalQuantityTerm,
  parseOptionalSearch,
  parseOptionalServiceType,
  parseOptionalStatus,
  parseRequiredUuid,
  parseRequiresDestination,
  readOptionalBoolean,
} from "./service-catalog.validators.js";

type RawRecord = Record<string, unknown>;

function completeService(body: RawRecord, current?: ServiceCatalog) {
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
export function assertDailyServiceCanDeactivate(
  profiles: readonly ProfileUsingDailyService[],
  reach: EffectiveUserAccessScope | undefined,
): void {
  if (profiles.length === 0) return;
  const visible = reach
    ? profiles.filter((profile) => reachesProfile(reach, profile)) // NAME_ONLY_REACHED
    : [];
  const otherProfiles = visible.length < profiles.length;
  const visibleMessage = visible.length > 0
    ? `Troque o serviço de diária antes de desativá-lo. Perfis: ${visible.map(({ name }) => name).join(", ")}.`
    : "";
  const hiddenMessage = otherProfiles
    ? "Há perfil fora do seu alcance que usa este serviço. Peça a quem cuida dos cadastros da organização."
    : "";
  throw new ServiceCatalogError(
    409, "SERVICE_CATALOG_CONFLICT", "service_used_as_daily",
    [visibleMessage, hiddenMessage].filter(Boolean).join(" "),
    { profiles: visible.map(({ name, active }) => ({ name, active })), ...(otherProfiles ? { otherProfiles: true } : {}) },
  );
}

export class ServiceCatalogService {
  constructor(private readonly repository: ServiceCatalogRepository, private readonly accessScopes?: UserAccessScopeReader) {}

  async list(actor: ServiceCatalogActorContext, query: RawRecord): Promise<ListServiceCatalogResult> {
    const input: ListServiceCatalogInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      incomplete: readOptionalBoolean(query.incomplete),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    return this.repository.list(input);
  }

  async create(actor: ServiceCatalogActorContext, body: RawRecord): Promise<ServiceCatalog> {
    const complete = completeService(body);
    assertCreationRequirements("serviceCatalog", { category: complete.category, type: complete.serviceType, pricing_mode: complete.pricingMode, is_vehicle_service: complete.isVehicleService });
    const service = await this.repository.create({
      ...complete,
      tenantId: actor.tenantId,
      name: parseName(body.name),
      description: parseOptionalDescription(body.description),
      requiresDestination: parseRequiresDestination(body.requires_destination ?? body.requiresDestination) ?? false,
      estimatedDurationMinutes: parseOptionalDurationMinutes(body.estimated_duration_minutes ?? body.estimatedDurationMinutes),
      freeAllowance: parseOptionalQuantityTerm(body.free_allowance ?? body.freeAllowance, "freeAllowance"),
      quantityCap: parseOptionalQuantityTerm(body.quantity_cap ?? body.quantityCap, "quantityCap"),
      custodyProfileId: parseOptionalCustodyProfileId(body.custody_profile_id ?? body.custodyProfileId),
      status: parseOptionalStatus(body.status) ?? "active",
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });

    return service;
  }

  async get(actor: ServiceCatalogActorContext, serviceId: string): Promise<ServiceCatalog> {
    const service = await this.repository.findById(actor.tenantId, parseRequiredUuid(serviceId, "serviceId"));

    if (!service) {
      throw new ServiceCatalogError(404, "SERVICE_CATALOG_NOT_FOUND", "not_found", "Service was not found.");
    }

    return service;
  }

  async update(actor: ServiceCatalogActorContext, serviceId: string, body: RawRecord): Promise<ServiceCatalog> {
    const current = await this.get(actor, serviceId);
    const isActive = readOptionalBoolean(body.is_active ?? body.isActive);
    const status = parseOptionalStatus(body.status);
    const deactivating = isActive === false || (status !== undefined && status !== "active");
    const onlyDeactivate = (body.is_active === false || body.isActive === false ||
      (typeof body.status === "string" && body.status !== "active")) &&
      Object.keys(body).every((key) => key === "is_active" || key === "isActive" || key === "status");
    const complete = onlyDeactivate ? {} : completeService(body, current);
    const input: UpdateServiceCatalogInput = {
      ...complete,
      tenantId: actor.tenantId,
      serviceId: parseRequiredUuid(serviceId, "serviceId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      description: parseOptionalDescription(body.description),
      requiresDestination: parseRequiresDestination(body.requires_destination ?? body.requiresDestination),
      estimatedDurationMinutes: parseOptionalDurationMinutes(body.estimated_duration_minutes ?? body.estimatedDurationMinutes),
      freeAllowance: parseOptionalQuantityTerm(body.free_allowance ?? body.freeAllowance, "freeAllowance"),
      quantityCap: parseOptionalQuantityTerm(body.quantity_cap ?? body.quantityCap, "quantityCap"),
      custodyProfileId: parseCustodyProfilePatch("custody_profile_id" in body ? body.custody_profile_id : body.custodyProfileId),
      status,
      isActive,
      updatedBy: actor.userId,
      dailyProfileReach: deactivating && this.accessScopes ? await resolveEffectiveActorAccessScope(this.accessScopes, actor) : undefined,
    };
    const updated = await this.repository.update(input);

    if (!updated) {
      throw new ServiceCatalogError(404, "SERVICE_CATALOG_NOT_FOUND", "not_found", "Service was not found.");
    }

    return updated;
  }
}

const memoryRepository = new InMemoryServiceCatalogRepository();
let defaultServicePromise: Promise<ServiceCatalogService> | undefined;

export function createMemoryServiceCatalogService(): ServiceCatalogService {
  return new ServiceCatalogService(memoryRepository, memoryOrganizationScopeReader);
}

export function getMemoryServiceCatalogRepositoryForTests(): InMemoryServiceCatalogRepository {
  return memoryRepository;
}

export async function createDefaultServiceCatalogService(): Promise<ServiceCatalogService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryServiceCatalogService();
  }

  defaultServicePromise ??= createPrismaServiceCatalogService();

  return defaultServicePromise;
}

export function resetServiceCatalogRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaServiceCatalogService(): Promise<ServiceCatalogService> {
  const { createPrismaServiceCatalogRepository } = await import("./service-catalog-prisma.repository.js");
  const { prisma } = await import("../../database/prisma.js");
  const repository = await createPrismaServiceCatalogRepository();

  return new ServiceCatalogService(repository, new RlsUserAccessScopeRepository(prisma));
}
