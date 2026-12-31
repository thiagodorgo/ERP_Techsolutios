import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import type {
  ProfileUsingDailyService,
  ServiceCatalog,
  CreateServiceCatalogInput,
  ListServiceCatalogInput,
  ListServiceCatalogResult,
  UpdateServiceCatalogInput,
} from "./service-catalog.types.js";
import { ServiceCatalogError } from "./service-catalog.types.js";
import type { ServiceCatalogRepository } from "./service-catalog.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// D-DONO-2312-CHAMADO-SERVICO-RECIBO — chave NOMINADA da trava que serializa a gravação da ligação
// "abre custódia" por organização. Vive no lar único de pg_advisory (financial-period-lock.ts); o
// guard de varredura reprova pg_advisory fora dele, e a expressão da chave fica AQUI (não no lar):
// colisão de hashtext entre chaves distintas é custo de LIVENESS (espera a mais), nunca de corretude —
// o re-check do estado real de service_catalog decide.
function custodyLinkKey(tenantId: string): string {
  return `service_catalog:custody_link:${tenantId}`;
}

const CUSTODY_PROFILE_SELECT = { active: true, name: true } as const;

type PrismaCatalogCreation = Omit<CreateServiceCatalogInput, "freeAllowance" | "quantityCap"> & {
  readonly freeAllowance?: number | Prisma.Decimal;
  readonly quantityCap?: number | Prisma.Decimal;
};

/** Preserva a transação da origem inclusive se outra escrita disputar o nome após a consulta. */
export async function createImportedCatalogService(tx: Prisma.TransactionClient, input: PrismaCatalogCreation) {
  const existing = await tx.serviceCatalog.findUnique({
    where: { tenant_id_name: { tenant_id: input.tenantId, name: input.name } },
    select: { id: true },
  });
  if (existing) return null;

  await tx.$executeRaw`SAVEPOINT import_m03_catalog_name`;
  let service: ServiceCatalog | null;
  try {
    service = await new PrismaServiceCatalogRepository(tx).create(input);
  } catch (error) {
    if (!(error instanceof ServiceCatalogError) || error.reason !== "duplicate_name") throw error;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT import_m03_catalog_name`;
    service = null;
  }
  await tx.$executeRaw`RELEASE SAVEPOINT import_m03_catalog_name`;
  return service;
}

export class PrismaServiceCatalogRepository implements ServiceCatalogRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: PrismaCatalogCreation): Promise<ServiceCatalog> {
    const custodyProfileId = input.custodyProfileId ?? undefined;
    const isActive = input.isActive ?? true;

    try {
      if (custodyProfileId) {
        await acquireNamedLockExclusive(this.client as Prisma.TransactionClient, custodyLinkKey(input.tenantId));
        await this.assertCustodyProfileAllowed(input.tenantId, custodyProfileId);
        if (isActive) {
          await this.assertNoOtherActiveCustodyLink(input.tenantId, undefined);
        }
      }

      const service = await this.client.serviceCatalog.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          description: input.description ?? null,
          category: input.category ?? null,
          service_type: input.serviceType ?? null,
          requires_destination: input.requiresDestination ?? false,
          estimated_duration_minutes: input.estimatedDurationMinutes ?? null,
          base_price: input.basePrice ?? null,
          ...{ pricing_mode: input.pricingMode ?? null, is_vehicle_service: input.isVehicleService ?? null },
          free_allowance: input.freeAllowance ?? null,
          quantity_cap: input.quantityCap ?? null,
          custody_profile_id: custodyProfileId ?? null,
          status: input.status || "active",
          is_active: isActive,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
        include: { custody_profile: { select: CUSTODY_PROFILE_SELECT } },
      });

      return mapServiceCatalogRecord(service);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ServiceCatalogError(409, "SERVICE_CATALOG_CONFLICT", "duplicate_name", "A service with this name already exists.");
      }
      if (isForeignKeyViolation(error)) {
        throw new ServiceCatalogError(404, "CUSTODY_PROFILE_NOT_FOUND", "not_found", "Perfil de custódia inexistente.");
      }

      throw error;
    }
  }

  async list(input: ListServiceCatalogInput): Promise<ListServiceCatalogResult> {
    const blankIds = input.incomplete ? await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM service_catalog WHERE tenant_id = ${input.tenantId}::uuid
        AND (category ~ '^[[:space:]]*$' OR service_type ~ '^[[:space:]]*$')
    ` : [];
    const where = buildWhere(input, blankIds.map((row) => row.id));
    const [items, total, activeCustodyCount] = await Promise.all([
      this.client.serviceCatalog.findMany({
        where,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
        include: { custody_profile: { select: CUSTODY_PROFILE_SELECT } },
      }),
      this.client.serviceCatalog.count({ where }),
      this.client.serviceCatalog.count({
        where: { tenant_id: input.tenantId, is_active: true, custody_profile_id: { not: null } },
      }),
    ]);

    return {
      items: items.map(mapServiceCatalogRecord),
      total,
      limit: input.limit,
      offset: input.offset,
      hasActiveCustodyLink: activeCustodyCount > 0,
    };
  }

  async findById(tenantId: string, serviceId: string): Promise<ServiceCatalog | undefined> {
    const service = await this.client.serviceCatalog.findFirst({
      where: {
        tenant_id: tenantId,
        id: serviceId,
      },
      include: { custody_profile: { select: CUSTODY_PROFILE_SELECT } },
    });

    return service ? mapServiceCatalogRecord(service) : undefined;
  }

  async update(input: UpdateServiceCatalogInput): Promise<ServiceCatalog | undefined> {
    try {
      // Todas as edições tomam a mesma trava por organização antes da leitura. Inclusive quem
      // omite ou limpa o vínculo pode disputar com a ativação/ligação de outro serviço.
      await acquireNamedLockExclusive(this.client as Prisma.TransactionClient, custodyLinkKey(input.tenantId));
      if (input.isActive === false || (input.status !== undefined && input.status !== "active")) {
        const locked = await this.client.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM service_catalog
          WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.serviceId}::uuid
          FOR UPDATE
        `;
        if (!locked[0]) return undefined;
        const profiles = await this.client.$queryRaw<ProfileUsingDailyService[]>`
          SELECT p.name, p.active, p.applies_to_all_yards AS "appliesToAllYards",
            ARRAY(
              SELECT y.yard_id::text FROM jurisdiction_profile_yards y
              WHERE y.tenant_id = ${input.tenantId}::uuid AND y.profile_id = p.id
            ) AS "yardIds"
          FROM jurisdiction_profiles p
          JOIN service_catalog s ON s.tenant_id = p.tenant_id AND s.id = p.daily_service_catalog_id
          WHERE p.tenant_id = ${input.tenantId}::uuid AND s.id = ${input.serviceId}::uuid
          ORDER BY p.name, p.id
        `;
        const { assertDailyServiceCanDeactivate } = await import("./service-catalog.service.js");
        assertDailyServiceCanDeactivate(profiles, input.dailyProfileReach);
      }
      const current = await this.client.serviceCatalog.findFirst({
        where: { tenant_id: input.tenantId, id: input.serviceId },
        include: { custody_profile: { select: CUSTODY_PROFILE_SELECT } },
      });
      if (!current) return undefined;

      const nextCustodyProfileId =
        input.custodyProfileId === undefined ? (current.custody_profile_id ?? undefined) : input.custodyProfileId;
      const nextIsActive = input.isActive ?? current.is_active;

      if (nextCustodyProfileId) {
        // Só uma ligação nova precisa de perfil ativo; uma ligação existente pode ser
        // mantida ou removida mesmo depois de o perfil ter sido desativado.
        if (nextCustodyProfileId !== current.custody_profile_id) {
          await this.assertCustodyProfileAllowed(input.tenantId, nextCustodyProfileId);
        }
        if (nextIsActive) {
          await this.assertNoOtherActiveCustodyLink(input.tenantId, input.serviceId);
        }
      }

      const updated = await this.client.serviceCatalog.updateManyAndReturn({
        where: {
          tenant_id: input.tenantId,
          id: input.serviceId,
        },
        data: compactRecord({
          name: input.name,
          description: nullable(input.description),
          category: nullable(input.category),
          service_type: nullable(input.serviceType),
          requires_destination: input.requiresDestination,
          estimated_duration_minutes: nullable(input.estimatedDurationMinutes),
          base_price: input.pricingMode === "on_estimate" ? null : nullable(input.basePrice),
          ...{ pricing_mode: input.pricingMode, is_vehicle_service: input.isVehicleService },
          free_allowance: nullable(input.freeAllowance),
          quantity_cap: nullable(input.quantityCap),
          custody_profile_id: nullable(input.custodyProfileId),
          status: input.status,
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
        }),
        include: { custody_profile: { select: CUSTODY_PROFILE_SELECT } },
      });

      return updated[0] ? mapServiceCatalogRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ServiceCatalogError(409, "SERVICE_CATALOG_CONFLICT", "duplicate_name", "A service with this name already exists.");
      }
      if (isForeignKeyViolation(error)) {
        throw new ServiceCatalogError(404, "CUSTODY_PROFILE_NOT_FOUND", "not_found", "Perfil de custódia inexistente.");
      }

      throw error;
    }
  }

  // Perfil tem de existir NA MESMA organização (RLS já filtra outra organização → "inexistente") e estar ATIVO.
  private async assertCustodyProfileAllowed(tenantId: string, custodyProfileId: string): Promise<void> {
    const profile = await this.client.jurisdictionProfile.findFirst({
      where: { tenant_id: tenantId, id: custodyProfileId },
      select: CUSTODY_PROFILE_SELECT,
    });

    if (!profile) {
      throw new ServiceCatalogError(404, "CUSTODY_PROFILE_NOT_FOUND", "not_found", "Perfil de custódia inexistente.");
    }
    if (!profile.active) {
      throw new ServiceCatalogError(422, "CUSTODY_PROFILE_INACTIVE", "custody_profile_inactive", "O perfil de custódia está desativado.");
    }
  }

  // Só UM serviço ATIVO por organização pode abrir custódia. Recusa nomeando o que já detém a ligação.
  private async assertNoOtherActiveCustodyLink(tenantId: string, excludeServiceId: string | undefined): Promise<void> {
    const existing = await this.client.serviceCatalog.findFirst({
      where: {
        tenant_id: tenantId,
        is_active: true,
        custody_profile_id: { not: null },
        ...(excludeServiceId ? { id: { not: excludeServiceId } } : {}),
      },
      select: { name: true },
    });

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

export class RlsPrismaServiceCatalogRepository implements ServiceCatalogRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateServiceCatalogInput): Promise<ServiceCatalog> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaServiceCatalogRepository(tx).create(input));
  }

  list(input: ListServiceCatalogInput): Promise<ListServiceCatalogResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaServiceCatalogRepository(tx).list(input));
  }

  findById(tenantId: string, serviceId: string): Promise<ServiceCatalog | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaServiceCatalogRepository(tx).findById(tenantId, serviceId));
  }

  update(input: UpdateServiceCatalogInput): Promise<ServiceCatalog | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaServiceCatalogRepository(tx).update(input));
  }
}

export async function createPrismaServiceCatalogRepository(): Promise<RlsPrismaServiceCatalogRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaServiceCatalogRepository(prisma);
}

function buildWhere(input: ListServiceCatalogInput, blankIds: string[] = []): Prisma.ServiceCatalogWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.incomplete ? { AND: [{ OR: [
      { category: null }, { category: "" }, { service_type: null }, { service_type: "" }, { id: { in: blankIds } },
      { is_vehicle_service: null }, { pricing_mode: null }, { pricing_mode: { notIn: ["fixed", "on_estimate"] } },
      { AND: [{ pricing_mode: "fixed" }, { OR: [{ base_price: null }, { base_price: { lte: 0 } }] }] },
      { AND: [{ pricing_mode: "on_estimate" }, { base_price: { not: null } }] },
    ] }] } : {}),
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { category: { contains: input.search, mode: "insensitive" } },
            { description: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  } as Prisma.ServiceCatalogWhereInput;
}

type ServiceCatalogRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly category: string | null;
  readonly service_type: string | null;
  readonly requires_destination: boolean;
  readonly estimated_duration_minutes: number | null;
  readonly base_price: Prisma.Decimal | null;
  readonly pricing_mode?: string | null;
  readonly is_vehicle_service?: boolean | null;
  readonly free_allowance: Prisma.Decimal | null;
  readonly quantity_cap: Prisma.Decimal | null;
  readonly custody_profile_id: string | null;
  readonly custody_profile: { readonly name: string } | null;
  readonly status: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapServiceCatalogRecord(record: ServiceCatalogRecord): ServiceCatalog {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    description: record.description ?? undefined,
    category: record.category ?? undefined,
    serviceType: record.service_type ?? undefined,
    requiresDestination: record.requires_destination,
    estimatedDurationMinutes: record.estimated_duration_minutes ?? undefined,
    basePrice: record.base_price == null ? undefined : Number(record.base_price),
    pricingMode: record.pricing_mode === "fixed" || record.pricing_mode === "on_estimate" ? record.pricing_mode : undefined,
    isVehicleService: record.is_vehicle_service ?? undefined,
    freeAllowance: record.free_allowance == null ? undefined : Number(record.free_allowance),
    quantityCap: record.quantity_cap == null ? undefined : Number(record.quantity_cap),
    custodyProfileId: record.custody_profile_id ?? undefined,
    custodyProfileName: record.custody_profile?.name,
    status: record.status,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return isPrismaErrorCode(error, "P2002");
}

function isForeignKeyViolation(error: unknown): boolean {
  return isPrismaErrorCode(error, "P2003");
}

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  );
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
