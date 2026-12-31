import { acquirePricingLock } from "../price-tables/pricing-lock.js";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  beforeBranchResourceLockForTests,
  canWriteBranchResourcesInTx,
  OUT_OF_BRANCH_SCOPE,
  type BranchResourceActor,
} from "../core-saas/access-scope/branch-resource-scope.js";
import { PrismaPriceTableRepository, readableBranchWhere } from "../price-tables/price-table-prisma.repository.js";
import { buildTariffMutationOverlapChecker, type TariffMutationOverlapChecker } from "../price-tables/price-table-resolution.js";
import type {
  Tariff,
  CreateTariffInput,
  ListTariffInput,
  ListTariffResult,
  UpdateTariffInput,
} from "./tariff.types.js";
import { TariffError } from "./tariff.types.js";
import type { TariffRepository } from "./tariff.repository.js";
import { invalidPriceTableReference, pickApplicableTariff, tariffOverlap } from "./tariff.repository.js";

// Escritas usam a transação fornecida pelo chamador. O wrapper RLS abre a transação para o cliente raiz.
export class PrismaTariffRepository implements TariffRepository {
  constructor(private readonly client: Prisma.TransactionClient) {}

  async create(input: Omit<CreateTariffInput, "unitPrice"> & { readonly unitPrice: number | string }): Promise<Tariff> {
    try {
      await acquirePricingLock(this.client, input.tenantId, "exclusive");
      const tariff = await this.client.tariff.create({
        data: {
          tenant_id: input.tenantId,
          price_table_id: input.priceTableId,
          service_catalog_id: input.serviceCatalogId ?? null,
          ...{ applies_to_all_services: input.appliesToAllServices ?? false },
          customer_id: input.customerId ?? null,
          name: input.name ?? null,
          unit_price: input.unitPrice,
          currency: input.currency,
          origin: input.origin,
          rule: input.rule ?? null,
          billing_mode: input.billingMode ?? null,
          valid_from: input.validFrom ?? null,
          valid_to: input.validTo ?? null,
          status: input.status,
          is_active: input.isActive ?? true,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapTariffRecord(tariff);
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  async list(input: ListTariffInput): Promise<ListTariffResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.tariff.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.tariff.count({ where }),
    ]);
    return { items: items.map(mapTariffRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, tariffId: string): Promise<Tariff | undefined> {
    const tariff = await this.client.tariff.findFirst({ where: { tenant_id: tenantId, id: tariffId } });
    return tariff ? mapTariffRecord(tariff) : undefined;
  }

  async findApplicable(
    tenantId: string,
    serviceCatalogId: string,
    customerId: string | undefined,
    publishedPriceTableIds: ReadonlySet<string>,
    asOf?: Date,
    billingMode?: "DAILY",
  ): Promise<Tariff | undefined> {
    if (publishedPriceTableIds.size === 0) return undefined;
    const now = asOf ?? new Date();
    // Busca o conjunto de candidatos e aplica o MESMO desempate em JS (pickApplicableTariff), para
    // paridade exata com o InMemory — a ordem determinística não pode depender do banco (A2).
    const rows = await this.client.tariff.findMany({
      where: {
        tenant_id: tenantId,
        is_active: true,
        price_table_id: { in: [...publishedPriceTableIds] },
        ...(billingMode === "DAILY" ? { billing_mode: "DAILY", service_catalog_id: serviceCatalogId } : {}),
        OR: [{ customer_id: customerId ?? null }, { customer_id: null }],
        AND: [
          { OR: [{ service_catalog_id: serviceCatalogId }, { service_catalog_id: null, ...{ applies_to_all_services: true, legacy_all_services: false } }] },
          { OR: [{ valid_from: null }, { valid_from: { lte: now } }] },
          { OR: [{ valid_to: null }, { valid_to: { gte: now } }] },
        ],
      },
    });
    return pickApplicableTariff(rows.map(mapTariffRecord), customerId);
  }

  async update(input: UpdateTariffInput): Promise<Tariff | undefined> {
    try {
      await acquirePricingLock(this.client, input.tenantId, "exclusive");
      const updated = await this.client.tariff.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.tariffId },
        data: compactRecord({
          service_catalog_id: input.serviceCatalogId,
          applies_to_all_services: input.appliesToAllServices,
          legacy_all_services: input.legacyAllServices,
          name: nullable(input.name),
          unit_price: input.unitPrice,
          currency: input.currency,
          origin: input.origin,
          rule: nullable(input.rule),
          billing_mode: nullable(input.billingMode),
          valid_from: nullable(input.validFrom),
          valid_to: nullable(input.validTo),
          status: input.status,
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapTariffRecord(updated[0]) : undefined;
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }
}

export class RlsPrismaTariffRepository implements TariffRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  createInBranchScope(actor: BranchResourceActor, input: CreateTariffInput): Promise<Tariff | undefined | typeof OUT_OF_BRANCH_SCOPE> {
    return this.writeInBranchScope(actor, input.tenantId, async () => input.priceTableId, async (repository, priceTableId, check) => {
      await this.assertNoOverlap(check, actor.tenantId, priceTableId, input.serviceCatalogId, input.customerId);
      return repository.create(input);
    });
  }

  updateInBranchScope(actor: BranchResourceActor, input: UpdateTariffInput): Promise<Tariff | undefined | typeof OUT_OF_BRANCH_SCOPE> {
    return this.writeInBranchScope(
      actor,
      input.tenantId,
      async (repository) => (await repository.findById(actor.tenantId, input.tariffId))?.priceTableId,
      async (repository, priceTableId, check) => {
        const current = await repository.findById(actor.tenantId, input.tariffId);
        if (!current) return undefined;
        const serviceId = input.serviceCatalogId === null ? undefined : input.serviceCatalogId ?? current.serviceCatalogId;
        await this.assertNoOverlap(check, actor.tenantId, priceTableId, serviceId, current.customerId);
        return repository.update(input);
      },
    );
  }

  private writeInBranchScope(
    actor: BranchResourceActor,
    tenantId: string,
    resolveTableId: (repository: PrismaTariffRepository) => Promise<string | undefined>,
    write: (repository: PrismaTariffRepository, priceTableId: string, check: TariffMutationOverlapChecker) => Promise<Tariff | undefined>,
  ): Promise<Tariff | undefined | typeof OUT_OF_BRANCH_SCOPE> {
    if (tenantId !== actor.tenantId) return Promise.resolve(OUT_OF_BRANCH_SCOPE);
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      await beforeBranchResourceLockForTests(actor);
      // A trava de preços precede a trava de linha e a leitura da filial.
      await acquirePricingLock(tx, actor.tenantId, "exclusive");
      const repository = new PrismaTariffRepository(tx);
      const priceTableId = await resolveTableId(repository);
      if (!priceTableId) return undefined;
      const [table] = await tx.$queryRaw<Array<{ branch_id: string | null }>>`
        SELECT branch_id FROM price_tables
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${priceTableId}::uuid
        FOR SHARE /* segrecorte:F02b tariff-table-lock */
      `;
      if (!table) return undefined;
      const allowed = await canWriteBranchResourcesInTx(tx, actor, [table.branch_id]);
      if (!allowed) return OUT_OF_BRANCH_SCOPE;
      const check = buildTariffMutationOverlapChecker(new PrismaPriceTableRepository(tx), repository);
      return write(repository, priceTableId, check);
    }, { isolationLevel: "ReadCommitted" });
  }

  private async assertNoOverlap(
    check: TariffMutationOverlapChecker,
    tenantId: string,
    priceTableId: string,
    incomingServiceCatalogId?: string,
    incomingCustomerId?: string,
  ): Promise<void> {
    if (await check({ tenantId, priceTableId, incomingServiceCatalogId, incomingCustomerId })) throw tariffOverlap();
  }

  create(input: CreateTariffInput): Promise<Tariff> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTariffRepository(tx).create(input));
  }

  list(input: ListTariffInput): Promise<ListTariffResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTariffRepository(tx).list(input));
  }

  findById(tenantId: string, tariffId: string): Promise<Tariff | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaTariffRepository(tx).findById(tenantId, tariffId));
  }

  findApplicable(
    tenantId: string,
    serviceCatalogId: string,
    customerId: string | undefined,
    publishedPriceTableIds: ReadonlySet<string>,
    asOf?: Date,
    billingMode?: "DAILY",
  ): Promise<Tariff | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaTariffRepository(tx).findApplicable(tenantId, serviceCatalogId, customerId, publishedPriceTableIds, asOf, billingMode),
    );
  }

  update(input: UpdateTariffInput): Promise<Tariff | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTariffRepository(tx).update(input));
  }
}

export async function createPrismaTariffRepository(): Promise<RlsPrismaTariffRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaTariffRepository(prisma);
}

function buildWhere(input: ListTariffInput): Prisma.TariffWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.priceTableId !== undefined ? { price_table_id: input.priceTableId } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    AND: [
      ...(input.readable ? [{ price_table: readableBranchWhere(input.readable) }] : []),
      ...(input.incomplete ? [{ OR: [
        { billing_mode: null }, { valid_from: null },
        { service_catalog_id: null, applies_to_all_services: false },
        { service_catalog_id: { not: null }, applies_to_all_services: true },
      ] }] : []),
    ],
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { origin: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  } as Prisma.TariffWhereInput;
}

export function mapTariffRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly price_table_id: string;
  readonly service_catalog_id: string | null;
  readonly applies_to_all_services?: boolean;
  readonly legacy_all_services?: boolean;
  readonly customer_id: string | null;
  readonly name: string | null;
  readonly unit_price: Prisma.Decimal;
  readonly currency: string;
  readonly origin: string;
  readonly rule: string | null;
  readonly billing_mode: string | null;
  readonly valid_from: Date | null;
  readonly valid_to: Date | null;
  readonly status: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): Tariff {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    priceTableId: record.price_table_id,
    serviceCatalogId: record.service_catalog_id ?? undefined,
    appliesToAllServices: record.applies_to_all_services,
    legacyAllServices: record.legacy_all_services,
    customerId: record.customer_id ?? undefined,
    name: record.name ?? undefined,
    unitPrice: Number(record.unit_price),
    currency: record.currency,
    origin: record.origin,
    rule: record.rule ?? undefined,
    billingMode: record.billing_mode == null ? undefined : (record.billing_mode as Tariff["billingMode"]),
    validFrom: record.valid_from ?? undefined,
    validTo: record.valid_to ?? undefined,
    status: record.status,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// P2002 (índice único natural-key) → 409 duplicate_tariff. P2003 (FK inválida — price_table/
// service_catalog/customer inexistente ou de outro tenant) → 400 com a referência específica.
function translatePersistenceError(error: unknown): unknown {
  if (isPrismaError(error, "P2002")) {
    return new TariffError(409, "TARIFF_CONFLICT", "duplicate_tariff", "A tariff with this natural key already exists.");
  }
  if (isPrismaError(error, "P2003")) {
    const target = foreignKeyTarget(error);
    if (target.includes("price_table")) {
      return invalidPriceTableReference();
    }
    if (target.includes("service_catalog")) {
      return new TariffError(400, "TARIFF_INVALID", "invalid_service_catalog_reference", "The referenced service does not exist for this tenant.");
    }
    if (target.includes("customer")) {
      return new TariffError(400, "TARIFF_INVALID", "invalid_customer_reference", "The referenced customer does not exist for this tenant.");
    }
    return new TariffError(400, "TARIFF_INVALID", "invalid_reference", "A referenced record does not exist for this tenant.");
  }
  return error;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function foreignKeyTarget(error: unknown): string {
  const meta = (error as { readonly meta?: Record<string, unknown> }).meta ?? {};
  return Object.values(meta).map((value) => String(value)).join(" ").toLowerCase();
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
