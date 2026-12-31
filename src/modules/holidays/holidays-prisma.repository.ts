import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  HolidayDate,
  CreateHolidayInput,
  ListHolidayInput,
  ListHolidayResult,
  UpdateHolidayInput,
} from "./holidays.types.js";
import { HolidayError, isHolidayScope } from "./holidays.types.js";
import type { HolidayRepository } from "./holidays.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaHolidayRepository implements HolidayRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateHolidayInput): Promise<HolidayDate> {
    try {
      const record = await this.client.holidayDate.create({
        data: {
          tenant_id: input.tenantId,
          month: input.month,
          day: input.day,
          name: input.name,
          scope: input.scope,
          is_active: input.isActive ?? true,
          created_by: input.createdBy,
          updated_by: input.updatedBy,
        },
      });
      return mapHolidayRecord(record);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HolidayError(409, "HOLIDAY_CONFLICT", "holiday_exists", "Já existe feriado ativo nesta data e abrangência.");
      }
      throw error;
    }
  }

  async list(input: ListHolidayInput): Promise<ListHolidayResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.holidayDate.findMany({ where, orderBy: [{ month: "asc" }, { day: "asc" }, { created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.holidayDate.count({ where }),
    ]);
    return { items: items.map(mapHolidayRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, holidayId: string): Promise<HolidayDate | undefined> {
    const record = await this.client.holidayDate.findFirst({
      where: { id: holidayId, OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
    });
    return record ? mapHolidayRecord(record) : undefined;
  }

  async update(input: UpdateHolidayInput): Promise<HolidayDate | undefined> {
    try {
      const updated = await this.client.holidayDate.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.holidayId },
        data: compactRecord({
          month: input.month,
          day: input.day,
          name: input.name,
          scope: input.scope,
          is_active: input.isActive,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapHolidayRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HolidayError(409, "HOLIDAY_CONFLICT", "holiday_exists", "Já existe feriado ativo nesta data e abrangência.");
      }
      throw error;
    }
  }
}

export class RlsPrismaHolidayRepository implements HolidayRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateHolidayInput): Promise<HolidayDate> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaHolidayRepository(tx).create(input));
  }

  list(input: ListHolidayInput): Promise<ListHolidayResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaHolidayRepository(tx).list(input));
  }

  findById(tenantId: string, holidayId: string): Promise<HolidayDate | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaHolidayRepository(tx).findById(tenantId, holidayId));
  }

  update(input: UpdateHolidayInput): Promise<HolidayDate | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaHolidayRepository(tx).update(input));
  }
}

export async function createPrismaHolidayRepository(): Promise<RlsPrismaHolidayRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaHolidayRepository(prisma);
}

function buildWhere(input: ListHolidayInput): Prisma.HolidayDateWhereInput {
  return {
    OR: [{ tenant_id: null }, { tenant_id: input.tenantId }],
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
  };
}

function mapHolidayRecord(record: {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly month: number;
  readonly day: number;
  readonly name: string;
  readonly scope: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): HolidayDate {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    month: record.month,
    day: record.day,
    name: record.name,
    scope: isHolidayScope(record.scope) ? record.scope : "MUNICIPAL",
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function compactRecord<T extends Record<string, unknown>>(input: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}