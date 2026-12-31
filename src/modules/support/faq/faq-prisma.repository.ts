import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { withTenantRls } from "../../../database/rls.js";
import type { FaqRepository, FaqTopicRepository } from "./faq.repository.js";
import type { CreateFaqInput, FaqItem, ListFaqInput, ListFaqResult, UpdateFaqInput } from "./faq.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaFaqRepository implements FaqTopicRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateFaqInput): Promise<FaqItem> {
    const item = await this.client.faqItem.create({
      data: {
        tenant_id: input.tenantId,
        topic: input.topic,
        subject: input.subject,
        answer: input.answer,
        is_active: input.isActive ?? true,
        created_by: input.createdBy ?? null,
        updated_by: input.updatedBy ?? null,
      },
    });
    return mapFaqRecord(item);
  }

  async hasActiveTopic(owner: string | null, topic: string, exceptId?: string): Promise<boolean> {
    const duplicate = await this.client.faqItem.findFirst({
      where: { tenant_id: owner, topic, is_active: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    return duplicate !== null;
  }

  async list(input: ListFaqInput): Promise<ListFaqResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.faqItem.findMany({
        where,
        orderBy: [{ topic: "asc" }, { created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.faqItem.count({ where }),
    ]);
    return { items: items.map(mapFaqRecord), total, limit: input.limit, offset: input.offset };
  }

  async findVisible(tenantId: string, faqId: string): Promise<FaqItem | undefined> {
    const item = await this.client.faqItem.findFirst({
      where: { id: faqId, OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
    });
    return item ? mapFaqRecord(item) : undefined;
  }

  async update(input: UpdateFaqInput): Promise<FaqItem | undefined> {
    const updated = await this.client.faqItem.updateManyAndReturn({
      where: { id: input.faqId, OR: [{ tenant_id: null }, { tenant_id: input.tenantId }] },
      data: {
        topic: input.topic,
        subject: input.subject,
        answer: input.answer,
        is_active: input.isActive,
        updated_by: input.updatedBy ?? null,
      },
    });
    return updated[0] ? mapFaqRecord(updated[0]) : undefined;
  }
}

export class RlsPrismaFaqRepository implements FaqRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  withTopicWrite<T>(tenantId: string, owner: string | null, write: (repository: FaqTopicRepository) => Promise<T>): Promise<T> {
    const writeInTransaction = async (tx: Prisma.TransactionClient) => {
      await acquireNamedLockExclusive(tx, `faq_topic:${owner ?? "global"}`);
      return write(new PrismaFaqRepository(tx));
    };
    const options = { isolationLevel: "ReadCommitted" } as const;
    return owner === null
      ? this.prismaClient.$transaction(writeInTransaction, options)
      : withTenantRls(this.prismaClient, tenantId, writeInTransaction, options);
  }

  create(input: CreateFaqInput): Promise<FaqItem> {
    // Item GLOBAL (tenant_id null) passa no WITH CHECK da política pela rama "tenant_id IS NULL" sem GUC;
    // item da organização roda sob o contexto RLS do próprio tenant.
    if (input.tenantId === null) {
      return new PrismaFaqRepository(this.prismaClient).create(input);
    }
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFaqRepository(tx).create(input));
  }

  list(input: ListFaqInput): Promise<ListFaqResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFaqRepository(tx).list(input));
  }

  findVisible(tenantId: string, faqId: string): Promise<FaqItem | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFaqRepository(tx).findVisible(tenantId, faqId));
  }

  update(input: UpdateFaqInput): Promise<FaqItem | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFaqRepository(tx).update(input));
  }
}

export async function createPrismaFaqRepository(): Promise<RlsPrismaFaqRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsPrismaFaqRepository(prisma);
}

function buildWhere(input: ListFaqInput): Prisma.FaqItemWhereInput {
  const scopeOr: Prisma.FaqItemWhereInput[] = [{ tenant_id: null }, { tenant_id: input.tenantId }];
  const searchOr: Prisma.FaqItemWhereInput[] = input.search
    ? [
        { topic: { contains: input.search, mode: "insensitive" } },
        { subject: { contains: input.search, mode: "insensitive" } },
        { answer: { contains: input.search, mode: "insensitive" } },
      ]
    : [];
  return {
    AND: [
      { OR: scopeOr },
      ...(searchOr.length > 0 ? [{ OR: searchOr }] : []),
    ],
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.topic ? { topic: input.topic } : {}),
  };
}

function mapFaqRecord(record: {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly topic: string;
  readonly subject: string;
  readonly answer: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): FaqItem {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    topic: record.topic,
    subject: record.subject,
    answer: record.answer,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}