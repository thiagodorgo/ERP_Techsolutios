import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { ensureGlobalGeographicCatalog } from "./geographic-catalog-platform.writer.js";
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
        orderBy: [{ name: "asc" }, { code: "asc" }, { version: "asc" }, { id: "asc" }],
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

  async createBatch(inputs: readonly CreateGeographicCodeInput[]): Promise<readonly GeographicCode[]> {
    if (inputs.length === 0) return [];
    const rlsTenantId = inputs[0]!.rlsTenantId;
    if (inputs.some((input) => input.rlsTenantId !== rlsTenantId)) {
      throw new Error("Geographic catalog batch requires a single RLS tenant context.");
    }
    // B-LEG-M12-01b-G0 (E-GLOBAL.2 item 4, padrão do FAQ): o global (tenant_id NULL) vai ao escritor de plataforma
    // FORA de `withTenantRls` — a sessão da organização não cria global. As atendidas seguem sob o contexto da
    // organização. Lote misto: globais primeiro (idempotente e imutável), atendidas depois; falha nas atendidas
    // deixa só globais válidos e reexecutáveis. O portão `assertPlatformCatalogWriter` do serviço não muda.
    const globals = inputs.filter((input) => input.tenantId === null);
    const attended = inputs.filter((input) => input.tenantId !== null);
    if (globals.length > 0) {
      await ensureGlobalGeographicCatalog(
        this.prismaClient,
        globals.map((input) => ({ kind: input.kind, code: input.code, name: input.name, uf: input.uf, version: input.version, isAttended: input.isAttended })),
      );
    }
    return withTenantRls(this.prismaClient, rlsTenantId, async (tx) => {
      const createdAttended = attended.length > 0 ? await new PrismaGeographicCodeRepository(tx).createBatch(attended) : [];
      if (globals.length === 0) return createdAttended;
      // O global é legível em qualquer contexto: devolve as linhas globais do lote como estão gravadas.
      const keys = new Set(globals.map((input) => `${input.kind}\t${input.code}\t${input.version}`));
      const stored = await tx.geographicCode.findMany({
        where: {
          tenant_id: null,
          kind: { in: [...new Set(globals.map((input) => input.kind))] },
          code: { in: [...new Set(globals.map((input) => input.code))] },
          version: { in: [...new Set(globals.map((input) => input.version))] },
        },
      });
      const storedGlobals = stored.filter((record) => keys.has(`${record.kind}\t${record.code}\t${record.version}`)).map(mapGeographicCode);
      return [...storedGlobals, ...createdAttended];
    });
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
