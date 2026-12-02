import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import type {
  GeographicCode,
  CreateGeographicCodeInput,
  ListGeographicCodeInput,
  ListGeographicCodeResult,
  UpdateGeographicCodeInput,
} from "./geographic-code.types.js";
import { GeographicCodeError } from "./geographic-code.types.js";
import type { GeographicCodeRepository } from "./geographic-code.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaGeographicCodeRepository implements GeographicCodeRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateGeographicCodeInput): Promise<GeographicCode> {
    try {
      const code = await this.client.geographicCode.create({
        data: {
          tenant_id: input.tenantId,
          kind: input.kind,
          code: input.code,
          name: input.name,
          uf: input.uf ?? null,
          version: input.version,
          is_attended: input.isAttended ?? true,
        },
      });
      return mapGeographicCode(code);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new GeographicCodeError(409, "GEO_CONFLICT", "duplicate_code", "A geographic code with this kind/code/version already exists.");
      }
      throw error;
    }
  }

  async createBatch(inputs: readonly CreateGeographicCodeInput[]): Promise<readonly GeographicCode[]> {
    if (inputs.length === 0) return [];
    try {
      const codes = await this.client.geographicCode.createManyAndReturn({
        data: inputs.map((input) => ({
          tenant_id: input.tenantId,
          kind: input.kind,
          code: input.code,
          name: input.name,
          uf: input.uf ?? null,
          version: input.version,
          is_attended: input.isAttended ?? true,
        })),
      });
      return codes.map(mapGeographicCode);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new GeographicCodeError(409, "GEO_CONFLICT", "duplicate_code", "A geographic code with this kind/code/version already exists.");
      }
      throw error;
    }
  }

  async list(input: ListGeographicCodeInput): Promise<ListGeographicCodeResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.geographicCode.findMany({
        where,
        orderBy: [{ name: "asc" }, { code: "asc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.geographicCode.count({ where }),
    ]);
    return { items: items.map(mapGeographicCode), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, codeId: string): Promise<GeographicCode | undefined> {
    const code = await this.client.geographicCode.findFirst({
      where: { id: codeId, OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
    });
    return code ? mapGeographicCode(code) : undefined;
  }

  async update(input: UpdateGeographicCodeInput): Promise<GeographicCode | undefined> {
    try {
      const updated = await this.client.geographicCode.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.codeId },
        data: compactRecord({
          name: input.name,
          uf: nullable(input.uf),
          is_attended: input.isAttended,
        }),
      });
      return updated[0] ? mapGeographicCode(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new GeographicCodeError(409, "GEO_CONFLICT", "duplicate_code", "A geographic code with this kind/code/version already exists.");
      }
      throw error;
    }
  }
}

export class RlsPrismaGeographicCodeRepository implements GeographicCodeRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateGeographicCodeInput): Promise<GeographicCode> {
    // Inclusive o catálogo global roda sob um contexto de organização autenticado. A política permite
    // tenant_id NULL; a autorização de platform_admin é feita pelo serviço antes desta fronteira.
    return withTenantRls(this.prismaClient, input.rlsTenantId, (tx) => new PrismaGeographicCodeRepository(tx).create(input));
  }

  createBatch(inputs: readonly CreateGeographicCodeInput[]): Promise<readonly GeographicCode[]> {
    if (inputs.length === 0) return Promise.resolve([]);
    const rlsTenantId = inputs[0]!.rlsTenantId;
    if (inputs.some((input) => input.rlsTenantId !== rlsTenantId)) {
      return Promise.reject(new Error("Geographic catalog batch requires a single RLS tenant context."));
    }
    return withTenantRls(this.prismaClient, rlsTenantId, (tx) =>
      new PrismaGeographicCodeRepository(tx).createBatch(inputs),
    );
  }

  list(input: ListGeographicCodeInput): Promise<ListGeographicCodeResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaGeographicCodeRepository(tx).list(input));
  }

  findById(tenantId: string, codeId: string): Promise<GeographicCode | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaGeographicCodeRepository(tx).findById(tenantId, codeId));
  }

  update(input: UpdateGeographicCodeInput): Promise<GeographicCode | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaGeographicCodeRepository(tx).update(input));
  }
}

export async function createPrismaGeographicCodeRepository(): Promise<RlsPrismaGeographicCodeRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsPrismaGeographicCodeRepository(prisma);
}

function buildWhere(input: ListGeographicCodeInput): Prisma.GeographicCodeWhereInput {
  const filters: Prisma.GeographicCodeWhereInput[] = [
    { OR: [{ tenant_id: null }, { tenant_id: input.tenantId }] },
  ];
  if (input.kind !== undefined) filters.push({ kind: input.kind });
  if (input.uf !== undefined) filters.push({ uf: input.uf });
  if (input.attendedOnly === true) filters.push({ is_attended: true });
  if (input.search) {
    filters.push({
      OR: [
        { name: { contains: input.search, mode: "insensitive" } },
        { code: { contains: input.search } },
        { uf: { contains: input.search, mode: "insensitive" } },
      ],
    });
  }
  return { AND: filters };
}

function mapGeographicCode(record: {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly kind: string;
  readonly code: string;
  readonly name: string;
  readonly uf: string | null;
  readonly version: string;
  readonly is_attended: boolean;
  readonly created_at: Date;
  readonly updated_at: Date;
}): GeographicCode {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    kind: record.kind as GeographicCode["kind"],
    code: record.code,
    name: record.name,
    uf: record.uf ?? undefined,
    version: record.version,
    isAttended: record.is_attended,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
