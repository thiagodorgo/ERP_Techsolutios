import { env } from "../../config/env.js";
import { completeService, parseServiceCatalogCreation } from "./service-catalog-creation.js";
import {
  InMemoryServiceCatalogRepository,
  type ServiceCatalogRepository,
} from "./service-catalog.repository.js";
import type {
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
  parseOptionalDescription,
  parseOptionalDurationMinutes,
  parseOptionalQuantityTerm,
  parseOptionalSearch,
  parseOptionalStatus,
  parseRequiredUuid,
  parseRequiresDestination,
  readOptionalBoolean,
} from "./service-catalog.validators.js";

type RawRecord = Record<string, unknown>;

export class ServiceCatalogService {
  constructor(private readonly repository: ServiceCatalogRepository) {}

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
    return this.repository.create({
      ...parseServiceCatalogCreation(body),
      tenantId: actor.tenantId,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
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
    const onlyDeactivate = (body.is_active === false || body.isActive === false) && Object.keys(body).every((key) => key === "is_active" || key === "isActive");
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
      status: parseOptionalStatus(body.status),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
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
  return new ServiceCatalogService(memoryRepository);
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
  const repository = await createPrismaServiceCatalogRepository();

  return new ServiceCatalogService(repository);
}
