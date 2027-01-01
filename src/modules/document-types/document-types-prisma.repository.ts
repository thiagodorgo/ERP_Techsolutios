import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  DocumentType,
  CreateDocumentTypeInput,
  ListDocumentTypeInput,
  ListDocumentTypeResult,
  UpdateDocumentTypeInput,
} from "./document-types.types.js";
import { DocumentTypeError } from "./document-types.types.js";
import type { DocumentTypeRepository } from "./document-types.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaDocumentTypeRepository implements DocumentTypeRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateDocumentTypeInput): Promise<DocumentType> {
    try {
      const record = await this.client.documentType.create({
        data: {
          tenant_id: input.tenantId,
          code: input.code,
          name: input.name,
          short_name: input.shortName,
          payment_method: input.paymentMethod,
          is_active: input.isActive ?? true,
          created_by: input.createdBy,
          updated_by: input.updatedBy,
        },
      });
      return mapDocumentTypeRecord(record);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DocumentTypeError(409, "DOCUMENT_TYPE_CONFLICT", "duplicate_short_name", "A document type with this short name already exists.");
      }
      throw error;
    }
  }

  async list(input: ListDocumentTypeInput): Promise<ListDocumentTypeResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.documentType.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.documentType.count({ where }),
    ]);
    return { items: items.map(mapDocumentTypeRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, documentTypeId: string): Promise<DocumentType | undefined> {
    const record = await this.client.documentType.findFirst({ where: { tenant_id: tenantId, id: documentTypeId } });
    return record ? mapDocumentTypeRecord(record) : undefined;
  }

  async update(input: UpdateDocumentTypeInput): Promise<DocumentType | undefined> {
    try {
      const updated = await this.client.documentType.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.documentTypeId },
        data: compactRecord({
          code: input.code,
          name: input.name,
          short_name: input.shortName,
          payment_method: input.paymentMethod,
          is_active: input.isActive,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapDocumentTypeRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DocumentTypeError(409, "DOCUMENT_TYPE_CONFLICT", "duplicate_short_name", "A document type with this short name already exists.");
      }
      throw error;
    }
  }
}

export class RlsPrismaDocumentTypeRepository implements DocumentTypeRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateDocumentTypeInput): Promise<DocumentType> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaDocumentTypeRepository(tx).create(input));
  }

  list(input: ListDocumentTypeInput): Promise<ListDocumentTypeResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaDocumentTypeRepository(tx).list(input));
  }

  findById(tenantId: string, documentTypeId: string): Promise<DocumentType | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaDocumentTypeRepository(tx).findById(tenantId, documentTypeId));
  }

  update(input: UpdateDocumentTypeInput): Promise<DocumentType | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaDocumentTypeRepository(tx).update(input));
  }
}

export async function createPrismaDocumentTypeRepository(): Promise<RlsPrismaDocumentTypeRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaDocumentTypeRepository(prisma);
}

function buildWhere(input: ListDocumentTypeInput): Prisma.DocumentTypeWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.paymentMethod !== undefined ? { payment_method: input.paymentMethod } : {}),
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { short_name: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

function mapDocumentTypeRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly code: number | null;
  readonly name: string;
  readonly short_name: string;
  readonly payment_method: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): DocumentType {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    code: record.code ?? undefined,
    name: record.name,
    shortName: record.short_name,
    paymentMethod: record.payment_method as DocumentType["paymentMethod"],
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
