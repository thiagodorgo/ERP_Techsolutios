import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import type { ReferenceDocumentRepository } from "./reference-document.repository.js";
import type { ListReferenceDocumentsInput, ListReferenceDocumentsResult, ReferenceDocument } from "./reference-document.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaReferenceDocumentRepository implements ReferenceDocumentRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async list(input: ListReferenceDocumentsInput): Promise<ListReferenceDocumentsResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.referenceDocument.findMany({
        where,
        orderBy: [{ title: "asc" }, { created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.referenceDocument.count({ where }),
    ]);
    return { items: items.map(mapDocumentRecord), total, limit: input.limit, offset: input.offset };
  }

  async findVisible(tenantId: string, documentId: string): Promise<ReferenceDocument | undefined> {
    const item = await this.client.referenceDocument.findFirst({
      where: { id: documentId, OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
    });
    return item ? mapDocumentRecord(item) : undefined;
  }
}

export class RlsPrismaReferenceDocumentRepository implements ReferenceDocumentRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  list(input: ListReferenceDocumentsInput): Promise<ListReferenceDocumentsResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReferenceDocumentRepository(tx).list(input));
  }

  findVisible(tenantId: string, documentId: string): Promise<ReferenceDocument | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReferenceDocumentRepository(tx).findVisible(tenantId, documentId));
  }
}

export async function createPrismaReferenceDocumentRepository(): Promise<RlsPrismaReferenceDocumentRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsPrismaReferenceDocumentRepository(prisma);
}

function buildWhere(input: ListReferenceDocumentsInput): Prisma.ReferenceDocumentWhereInput {
  const scopeOr: Prisma.ReferenceDocumentWhereInput[] = [{ tenant_id: null }, { tenant_id: input.tenantId }];
  const searchOr: Prisma.ReferenceDocumentWhereInput[] = input.search
    ? [
        { title: { contains: input.search, mode: "insensitive" } },
        { version: { contains: input.search, mode: "insensitive" } },
      ]
    : [];
  return {
    AND: [
      { OR: scopeOr },
      ...(searchOr.length > 0 ? [{ OR: searchOr }] : []),
    ],
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
  };
}

function mapDocumentRecord(record: {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly title: string;
  readonly version: string;
  readonly document_date: Date | null;
  readonly archive_ref: string;
  readonly is_active: boolean;
  readonly created_at: Date;
  readonly updated_at: Date;
}): ReferenceDocument {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    title: record.title,
    version: record.version,
    documentDate: record.document_date,
    archiveRef: record.archive_ref,
    isActive: record.is_active,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}