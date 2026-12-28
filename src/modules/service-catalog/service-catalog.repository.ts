import { randomUUID } from "node:crypto";

import type {
  ServiceCatalog,
  CreateServiceCatalogInput,
  ListServiceCatalogInput,
  ListServiceCatalogResult,
  UpdateServiceCatalogInput,
} from "./service-catalog.types.js";
import { ServiceCatalogError } from "./service-catalog.types.js";

export interface ServiceCatalogRepository {
  create(input: CreateServiceCatalogInput): Promise<ServiceCatalog>;
  list(input: ListServiceCatalogInput): Promise<ListServiceCatalogResult>;
  findById(tenantId: string, serviceId: string): Promise<ServiceCatalog | undefined>;
  update(input: UpdateServiceCatalogInput): Promise<ServiceCatalog | undefined>;
  reset?(): void;
}

export class InMemoryServiceCatalogRepository implements ServiceCatalogRepository {
  private readonly services = new Map<string, ServiceCatalog>();
  private readonly tenantLocks = new Map<string, Promise<void>>();

  async create(input: CreateServiceCatalogInput): Promise<ServiceCatalog> {
    return this.withTenantLock(input.tenantId, () => this.createLocked(input));
  }

  private async createLocked(input: CreateServiceCatalogInput): Promise<ServiceCatalog> {
    if (this.hasName(input.tenantId, input.name)) {
      throw new ServiceCatalogError(409, "SERVICE_CATALOG_CONFLICT", "duplicate_name", "A service with this name already exists.");
    }

    const isActive = input.isActive ?? true;
    let custodyProfileName: string | undefined;
    if (input.custodyProfileId) {
      custodyProfileName = await this.assertCustodyProfileAllowed(input.tenantId, input.custodyProfileId);
      if (isActive) {
        this.assertNoOtherActiveCustodyLink(input.tenantId, undefined);
      }
    }

    const now = new Date();
    const service: ServiceCatalog = {
      ...input,
      custodyProfileId: input.custodyProfileId,
      custodyProfileName,
      id: randomUUID(),
      isActive,
      status: input.status || "active",
      createdAt: now,
      updatedAt: now,
    };

    this.services.set(service.id, service);

    return service;
  }

  async list(input: ListServiceCatalogInput): Promise<ListServiceCatalogResult> {
    const filtered = this.sortedServices()
      .filter((service) => service.tenantId === input.tenantId)
      .filter((service) => input.isActive === undefined || service.isActive === input.isActive)
      .filter((service) => !input.incomplete || isIncomplete(service))
      .filter((service) => matchesSearch(service, input.search));

    return {
      items: await Promise.all(filtered.slice(input.offset, input.offset + input.limit).map((service) => this.withProfileName(service))),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
      hasActiveCustodyLink: this.hasActiveCustodyLink(input.tenantId),
    };
  }

  // Leitura síncrona para a unidade atômica em memória que vincula OS e custódia.
  findForCustodyLink(tenantId: string, serviceId: string): ServiceCatalog | undefined {
    const service = this.services.get(serviceId);
    return service?.tenantId === tenantId ? service : undefined;
  }

  async findById(tenantId: string, serviceId: string): Promise<ServiceCatalog | undefined> {
    const service = this.services.get(serviceId);
    return service?.tenantId === tenantId ? this.withProfileName(service) : undefined;
  }

  async update(input: UpdateServiceCatalogInput): Promise<ServiceCatalog | undefined> {
    return this.withTenantLock(input.tenantId, () => this.updateLocked(input));
  }

  private async updateLocked(input: UpdateServiceCatalogInput): Promise<ServiceCatalog | undefined> {
    const current = await this.findById(input.tenantId, input.serviceId);
    if (!current) return undefined;

    // null = limpar a ligação; undefined = deixar como está; string = ligar ao perfil.
    const nextCustodyProfileId =
      input.custodyProfileId === undefined ? current.custodyProfileId : (input.custodyProfileId ?? undefined);
    const nextIsActive = input.isActive ?? current.isActive;
    if (input.isActive === false || (input.status !== undefined && input.status !== "active")) {
      const { assertDailyServiceCanDeactivate } = await import("./service-catalog.service.js");
      const { getMemoryJurisdictionRepositoryForTests } = await import("../jurisdiction/jurisdiction.service.js");
      assertDailyServiceCanDeactivate(getMemoryJurisdictionRepositoryForTests().profilesUsingDaily(input.tenantId, input.serviceId), input.dailyProfileReach);
    }

    let custodyProfileName = current.custodyProfileName;
    if (nextCustodyProfileId) {
      if (nextCustodyProfileId !== current.custodyProfileId) {
        custodyProfileName = await this.assertCustodyProfileAllowed(input.tenantId, nextCustodyProfileId);
      }
      if (nextIsActive) {
        this.assertNoOtherActiveCustodyLink(input.tenantId, input.serviceId);
      }
    } else {
      custodyProfileName = undefined;
    }

    const updated: ServiceCatalog = {
      ...current,
      name: input.name ?? current.name,
      description: input.description ?? current.description,
      category: input.category ?? current.category,
      serviceType: input.serviceType ?? current.serviceType,
      requiresDestination: input.requiresDestination ?? current.requiresDestination,
      estimatedDurationMinutes: input.estimatedDurationMinutes ?? current.estimatedDurationMinutes,
      basePrice: input.pricingMode === "on_estimate" ? undefined : input.basePrice ?? current.basePrice,
      pricingMode: input.pricingMode ?? current.pricingMode,
      isVehicleService: input.isVehicleService ?? current.isVehicleService,
      freeAllowance: input.freeAllowance ?? current.freeAllowance,
      quantityCap: input.quantityCap ?? current.quantityCap,
      status: input.status ?? current.status,
      isActive: nextIsActive,
      custodyProfileId: nextCustodyProfileId,
      custodyProfileName,
      updatedBy: input.updatedBy ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.services.set(updated.id, updated);

    return updated;
  }

  private async withProfileName(service: ServiceCatalog): Promise<ServiceCatalog> {
    if (!service.custodyProfileId) return service;
    const { getMemoryJurisdictionRepositoryForTests } = await import("../jurisdiction/jurisdiction.service.js");
    const profile = await getMemoryJurisdictionRepositoryForTests().findProfileById(service.tenantId, service.custodyProfileId);
    return { ...service, custodyProfileName: profile?.name };
  }

  async withTenantLock<T>(tenantId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tenantLocks.get(tenantId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    this.tenantLocks.set(tenantId, next);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.tenantLocks.get(tenantId) === next) this.tenantLocks.delete(tenantId);
    }
  }

  reset(): void {
    this.services.clear();
  }

  private hasName(tenantId: string, name: string): boolean {
    return [...this.services.values()].some(
      (service) => service.tenantId === tenantId && service.name === name,
    );
  }

  private sortedServices(): ServiceCatalog[] {
    return [...this.services.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }

  private hasActiveCustodyLink(tenantId: string): boolean {
    return [...this.services.values()].some(
      (service) => service.tenantId === tenantId && service.isActive && Boolean(service.custodyProfileId),
    );
  }

  // Perfil tem de existir NA MESMA organização (findProfileById já filtra outra organização → "inexistente")
  // e estar ATIVO. Devolve o nome para preencher custodyProfileName.
  private async assertCustodyProfileAllowed(tenantId: string, custodyProfileId: string): Promise<string> {
    const { getMemoryJurisdictionRepositoryForTests } = await import("../jurisdiction/jurisdiction.service.js");
    const profile = await getMemoryJurisdictionRepositoryForTests().findProfileById(tenantId, custodyProfileId);

    if (!profile) {
      throw new ServiceCatalogError(404, "CUSTODY_PROFILE_NOT_FOUND", "not_found", "Perfil de custódia inexistente.");
    }
    if (!profile.active) {
      throw new ServiceCatalogError(422, "CUSTODY_PROFILE_INACTIVE", "custody_profile_inactive", "O perfil de custódia está desativado.");
    }

    return profile.name;
  }

  // Só UM serviço ATIVO por organização pode abrir custódia. Recusa nomeando o que já detém a ligação.
  private assertNoOtherActiveCustodyLink(tenantId: string, excludeServiceId: string | undefined): void {
    const existing = [...this.services.values()].find(
      (service) =>
        service.tenantId === tenantId &&
        service.isActive &&
        Boolean(service.custodyProfileId) &&
        service.id !== excludeServiceId,
    );

    if (existing) {
      throw new ServiceCatalogError(
        409,
        "SERVICE_CATALOG_CONFLICT",
        "custody_profile_already_linked",
        `O serviço "${existing.name}" já abre custódia nesta organização.`,
        { existingServiceName: existing.name },
      );
    }
  }
}

function isIncomplete(service: ServiceCatalog): boolean {
  return !service.category?.trim() || !service.serviceType?.trim() || service.isVehicleService === undefined ||
    (service.pricingMode !== "fixed" && service.pricingMode !== "on_estimate") ||
    (service.pricingMode === "fixed" && !(service.basePrice !== undefined && service.basePrice > 0)) ||
    (service.pricingMode === "on_estimate" && service.basePrice !== undefined);
}

function matchesSearch(service: ServiceCatalog, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();

  return [service.name, service.category, service.description]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}