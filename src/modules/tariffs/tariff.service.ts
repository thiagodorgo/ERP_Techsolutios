import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import {
  canReadBranchResource,
  canWriteBranchResource,
  OUT_OF_BRANCH_SCOPE,
  resolveReadableBranchResourceScope,
  RlsYardBranchReader,
  type ReadableBranchResourceScope,
  type YardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import {
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaPriceTableRepository } from "../price-tables/price-table-prisma.repository.js";
import type { PriceTableRepository } from "../price-tables/price-table.repository.js";
import { buildTariffMutationOverlapChecker, type TariffMutationOverlapChecker } from "../price-tables/price-table-resolution.js";
import { getMemoryPriceTableRepositoryForTests } from "../price-tables/price-table.service.js";
import { RlsPrismaTariffRepository } from "./tariff-prisma.repository.js";
import {
  InMemoryTariffRepository,
  invalidPriceTableReference,
  tariffOverlap,
  type TariffRepository,
} from "./tariff.repository.js";
import type {
  CreateTariffInput,
  Tariff,
  TariffActorContext,
  ListTariffInput,
  ListTariffResult,
  UpdateTariffInput,
} from "./tariff.types.js";
import { TariffError } from "./tariff.types.js";
import {
  parseCurrency,
  parseLimit,
  parseOffset,
  parseOptionalDate,
  parseOptionalBillingMode,
  parseOptionalName,
  parseOptionalRule,
  parseOptionalSearch,
  parseOptionalStatus,
  parseOptionalUnitPrice,
  parseOptionalUuid,
  parseOrigin,
  parseRequiredUuid,
  parseUnitPrice,
  readOptionalBoolean,
} from "./tariff.validators.js";

type RawRecord = Record<string, unknown>;

type TariffReachReaders = {
  readonly priceTables: Pick<PriceTableRepository, "findById">;
  readonly accessScopes: UserAccessScopeReader;
  readonly yardBranches?: YardBranchReader;
};

type TariffReach = {
  readonly scope: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
  readonly priceTables: TariffReachReaders["priceTables"];
};

export type { TariffMutationOverlapChecker as TariffMutationOverlapCheck } from "../price-tables/price-table-resolution.js";

export class TariffService {
  constructor(
    private readonly repository: TariffRepository,
    private readonly overlapCheck?: TariffMutationOverlapChecker,
    private readonly reachReaders?: TariffReachReaders,
  ) {}

  private async assertNoOverlap(
    tenantId: string,
    priceTableId: string,
    incomingServiceCatalogId?: string,
    incomingCustomerId?: string,
  ): Promise<void> {
    if (await this.overlapCheck?.({ tenantId, priceTableId, incomingServiceCatalogId, incomingCustomerId })) {
      throw tariffOverlap();
    }
  }

  async list(actor: TariffActorContext, query: RawRecord): Promise<ListTariffResult> {
    const input: ListTariffInput = {
      tenantId: actor.tenantId,
      readable: (await this.resolveReach(actor)).readable,
      priceTableId: parseOptionalUuid(query.price_table_id ?? query.priceTableId, "priceTableId"),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      incomplete: readOptionalBoolean(query.incomplete),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: TariffActorContext, body: RawRecord): Promise<Tariff> {
    if (!this.reachReaders || (!(this.repository instanceof InMemoryTariffRepository) && !this.repository.createInBranchScope)) {
      throw scopeReaderUnavailable();
    }
    const priceTableId = parseRequiredUuid(body.price_table_id ?? body.priceTableId, "priceTableId");
    const billingMode = parseOptionalBillingMode(body.billing_mode ?? body.billingMode);
    if (!billingMode) {
      throw new TariffError(422, "TARIFF_INVALID", "billing_mode_required_on_create", "billingMode is required.");
    }
    const validFrom = parseOptionalDate(body.valid_from ?? body.validFrom, "validFrom");
    if (!validFrom) {
      throw new TariffError(422, "TARIFF_INVALID", "tariff_incomplete", "validFrom is required.");
    }
    const serviceCatalogId = parseOptionalUuid(body.service_catalog_id ?? body.serviceCatalogId, "serviceCatalogId");
    const appliesToAllServices = readOptionalBoolean(body.applies_to_all_services ?? body.appliesToAllServices) ?? false;
    if ((!serviceCatalogId && !appliesToAllServices) || (serviceCatalogId && appliesToAllServices)) {
      throw new TariffError(422, "TARIFF_INVALID", "tariff_incomplete", "Choose a service or explicitly select all services.");
    }
    assertCreationRequirements("tariff", { price_table_id: priceTableId, billing_mode: billingMode, valid_from: validFrom, service_scope: serviceCatalogId ?? appliesToAllServices });
    const customerId = parseOptionalUuid(body.customer_id ?? body.customerId, "customerId");
    const input: CreateTariffInput = {
      tenantId: actor.tenantId,
      priceTableId,
      serviceCatalogId,
      appliesToAllServices,
      customerId,
      name: parseOptionalName(body.name),
      unitPrice: parseUnitPrice(body.unit_price ?? body.unitPrice),
      currency: parseCurrency(body.currency),
      origin: parseOrigin(body.origin),
      rule: parseOptionalRule(body.rule),
      billingMode,
      validFrom,
      validTo: parseOptionalDate(body.valid_to ?? body.validTo, "validTo"),
      // Sem máquina de estado (RN-CAD-009): status é campo livre; default "active".
      status: parseOptionalStatus(body.status) ?? "active",
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    const reach = await this.resolveReach(actor);
    const branchId = await this.readableTableBranch(actor, priceTableId, reach);
    if (branchId === undefined) throw invalidPriceTableReference();
    const writable = canWriteBranchResource(reach.scope, branchId); // segrecorte:F02b:create predicate
    if (!writable) throw branchWriteForbidden();

    if (this.repository instanceof InMemoryTariffRepository) {
      await this.assertNoOverlap(actor.tenantId, priceTableId, serviceCatalogId, customerId);
      return this.repository.create(input);
    }
    const created = await this.repository.createInBranchScope?.(actor, input);
    if (created === OUT_OF_BRANCH_SCOPE) {
      const latest = await this.resolveReach(actor);
      if (await this.readableTableBranch(actor, priceTableId, latest) === undefined) throw invalidPriceTableReference();
      throw branchWriteForbidden();
    }
    if (!created) throw invalidPriceTableReference();
    return created;
  }

  async get(actor: TariffActorContext, tariffId: string): Promise<Tariff> {
    return (await this.findReadable(actor, tariffId)).tariff;
  }

  async update(actor: TariffActorContext, tariffId: string, body: RawRecord): Promise<Tariff> {
    if (!(this.repository instanceof InMemoryTariffRepository) && !this.repository.updateInBranchScope) {
      throw scopeReaderUnavailable();
    }
    const { tariff: current, scope, branchId } = await this.findReadable(actor, tariffId);
    const writable = canWriteBranchResource(scope, branchId); // segrecorte:F02b:update predicate
    if (!writable) throw branchWriteForbidden();
    const onlyDeactivate = (body.is_active === false || body.isActive === false) && Object.keys(body).every((key) => key === "is_active" || key === "isActive");
    const billingMode = parseOptionalBillingMode(body.billing_mode ?? body.billingMode) ?? current.billingMode;
    const validFrom = parseOptionalDate(body.valid_from ?? body.validFrom, "validFrom") ?? current.validFrom;
    if ((!onlyDeactivate || current.legacyAllServices) && (!billingMode || !validFrom)) {
      throw new TariffError(422, "TARIFF_INVALID", "tariff_incomplete", "billingMode and validFrom are required.");
    }

    const selectedService = parseOptionalUuid(body.service_catalog_id ?? body.serviceCatalogId, "serviceCatalogId");
    const selectedAll = readOptionalBoolean(body.applies_to_all_services ?? body.appliesToAllServices);
    const changingScope = selectedService !== undefined || selectedAll !== undefined;
    if (current.legacyAllServices && !changingScope) {
      throw new TariffError(422, "TARIFF_INVALID", "tariff_incomplete", "Choose a service or explicitly select all services.");
    }
    if (changingScope && ((!selectedService && selectedAll !== true) || (selectedService && selectedAll === true))) {
      throw new TariffError(422, "TARIFF_INVALID", "tariff_incomplete", "Choose a service or explicitly select all services.");
    }

    const input: UpdateTariffInput = {
      tenantId: actor.tenantId,
      tariffId: parseRequiredUuid(tariffId, "tariffId"),
      ...(changingScope ? { serviceCatalogId: selectedService ?? null, appliesToAllServices: selectedAll === true, legacyAllServices: false } : {}),
      name: body.name === undefined ? undefined : parseOptionalName(body.name),
      unitPrice: parseOptionalUnitPrice(body.unit_price ?? body.unitPrice),
      currency: body.currency === undefined ? undefined : parseCurrency(body.currency),
      origin: body.origin === undefined ? undefined : parseOrigin(body.origin),
      rule: parseOptionalRule(body.rule),
      billingMode: parseOptionalBillingMode(body.billing_mode ?? body.billingMode),
      validFrom: parseOptionalDate(body.valid_from ?? body.validFrom, "validFrom"),
      validTo: parseOptionalDate(body.valid_to ?? body.validTo, "validTo"),
      status: parseOptionalStatus(body.status),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    if (this.repository instanceof InMemoryTariffRepository) {
      await this.assertNoOverlap(actor.tenantId, current.priceTableId, changingScope ? selectedService : current.serviceCatalogId, current.customerId);
      const updated = await this.repository.update(input);
      if (!updated) throw tariffNotFound();
      return updated;
    }
    const updated = await this.repository.updateInBranchScope?.(actor, input);
    if (updated === OUT_OF_BRANCH_SCOPE) {
      await this.findReadable(actor, tariffId);
      throw branchWriteForbidden();
    }
    if (!updated) throw tariffNotFound();
    return updated;
  }

  private async resolveReach(actor: TariffActorContext): Promise<TariffReach> {
    if (!this.reachReaders) throw scopeReaderUnavailable();
    const { priceTables, accessScopes, yardBranches } = this.reachReaders;
    const scope = await resolveActorAccessScope(accessScopes, actor);
    if (scope.organizationWide) {
      return { scope, priceTables, readable: { organizationWide: true, branchIds: new Set(), includesGlobal: true } };
    }
    if (!yardBranches) throw scopeReaderUnavailable();
    const readable = await resolveReadableBranchResourceScope(scope, yardBranches, actor.tenantId);
    return { scope, readable, priceTables };
  }

  private async findReadable(actor: TariffActorContext, tariffId: string) {
    const reach = await this.resolveReach(actor);
    const tariff = await this.repository.findById(actor.tenantId, parseRequiredUuid(tariffId, "tariffId"));
    if (!tariff) throw tariffNotFound();
    const branchId = await this.readableTableBranch(actor, tariff.priceTableId, reach);
    if (branchId === undefined) throw tariffNotFound(); // segrecorte:F02b:get predicate
    return { tariff, branchId, scope: reach.scope };
  }

  private async readableTableBranch(actor: TariffActorContext, priceTableId: string, reach: TariffReach) {
    const table = await reach.priceTables.findById(actor.tenantId, priceTableId);
    if (!table) return undefined;
    const branchId = table.branchId ?? null;
    return canReadBranchResource(reach.readable, branchId) ? branchId : undefined;
  }
}

function tariffNotFound(): TariffError {
  return new TariffError(404, "TARIFF_NOT_FOUND", "not_found", "Tariff was not found.");
}

function branchWriteForbidden(): TariffError {
  return new TariffError(403, "FORBIDDEN", "branch_scope_forbidden", "The actor cannot change tariffs of this branch.");
}

function scopeReaderUnavailable(): TariffError {
  return new TariffError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}

const memoryRepository = new InMemoryTariffRepository(async (tenantId, priceTableId) => {
  const table = await getMemoryPriceTableRepositoryForTests().findById(tenantId, priceTableId);
  return table && (table.branchId ?? null);
});
const memoryOrganizationScopes: UserAccessScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
};
let defaultServicePromise: Promise<TariffService> | undefined;

export function createMemoryTariffService(): TariffService {
  const priceTables = getMemoryPriceTableRepositoryForTests();
  const overlapCheck = buildTariffMutationOverlapChecker(priceTables, memoryRepository);
  return new TariffService(memoryRepository, overlapCheck, { priceTables, accessScopes: memoryOrganizationScopes });
}

export function getMemoryTariffRepositoryForTests(): InMemoryTariffRepository {
  return memoryRepository;
}

export async function createDefaultTariffService(): Promise<TariffService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryTariffService();
  }
  defaultServicePromise ??= createPrismaTariffService();
  return defaultServicePromise;
}

export function resetTariffRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

export function buildPrismaTariffService(client: PrismaClient): TariffService {
  return new TariffService(new RlsPrismaTariffRepository(client), undefined, {
    priceTables: new RlsPrismaPriceTableRepository(client),
    accessScopes: new RlsUserAccessScopeRepository(client),
    yardBranches: new RlsYardBranchReader(client),
  });
}

async function createPrismaTariffService(): Promise<TariffService> {
  const { prisma } = await import("../../database/prisma.js");
  return buildPrismaTariffService(prisma);
}
