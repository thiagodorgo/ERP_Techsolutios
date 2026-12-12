import type { HistoricalAttachment, HistoricalRecord, Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { prisma } from "../../database/prisma.js";
import { withTenantRls } from "../../database/rls.js";
import { sortSourceCounts, type LegacyArchiveSourceCount } from "./legacy-archive-people.js";
import type { LegacyArchiveSourceTable } from "./legacy-archive.types.js";
import type { LegacyArchiveFilters, LegacyArchiveListInput } from "./legacy-archive.validators.js";

// `total` = registros do mesmo `where` da página, sem o cursor (o mesmo filtro, a mesma foto).
export type LegacyArchivePage = { readonly records: readonly HistoricalRecord[]; readonly hasMore: boolean; readonly total: number };

export interface LegacyArchiveReadRepository {
  list(tenantId: string, input: LegacyArchiveListInput): Promise<LegacyArchivePage>;
  countBySource(tenantId: string, sources: readonly LegacyArchiveSourceTable[]): Promise<readonly LegacyArchiveSourceCount[]>;
  listAll(tenantId: string, filters: LegacyArchiveFilters): Promise<readonly HistoricalRecord[]>;
  findById(tenantId: string, recordId: string): Promise<HistoricalRecord | null>;
  listAttachments(tenantId: string, recordId: string): Promise<readonly HistoricalAttachment[]>;
  findAttachment(tenantId: string, recordId: string, attachmentId: string): Promise<HistoricalAttachment | null>;
  findApproval(tenantId: string, approvalId: string): Promise<LegacyExportApprovalRecord | null>;
  exportWasConsumed(tenantId: string, approvalId: string): Promise<boolean>;
  recordExport(tenantId: string, input: { approvalId: string; actorUserId: string; metadata: Prisma.InputJsonObject }): Promise<void>;
  recordExportOutcome(tenantId: string, input: { approvalId?: string; actorUserId: string; outcome: "empty" | "denied" | "expired" | "failed"; metadata: Prisma.InputJsonObject }): Promise<void>;
}

export type LegacyExportApprovalRecord = {
  readonly id: string;
  readonly entity_type: string;
  readonly entity_id: string;
  readonly status: string;
  readonly requested_by_user_id: string;
  readonly decided_by_user_id: string | null;
  readonly decided_at: Date | null;
};

export class PrismaLegacyArchiveReadRepository implements LegacyArchiveReadRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  list(tenantId: string, input: LegacyArchiveListInput): Promise<LegacyArchivePage> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const records = await tx.historicalRecord.findMany({
        where: buildWhere(tenantId, input),
        orderBy: [{ business_date: { sort: "desc", nulls: "last" } }, { id: "desc" }],
        take: input.limit + 1,
      });
      // Mesmo callback, mesmo `where` sem o cursor: o total e a página leem a mesma foto (T-S6-db).
      const total = await tx.historicalRecord.count({ where: buildWhere(tenantId, { ...input, cursor: undefined }) });
      return { records: records.slice(0, input.limit), hasMore: records.length > input.limit, total };
    });
  }

  // B-LEG-M11-08b-0 — contagem por fonte, só das fontes pedidas (o serviço já tirou as que o ator não lê);
  // as de total 0 também aparecem. Ordem: total desc, nome asc.
  countBySource(tenantId: string, sources: readonly LegacyArchiveSourceTable[]): Promise<readonly LegacyArchiveSourceCount[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const grouped = await tx.historicalRecord.groupBy({
        by: ["source_table"],
        where: { tenant_id: tenantId, source_table: { in: [...sources] } },
        _count: { _all: true },
      });
      const totals = new Map(grouped.map((row) => [row.source_table, row._count._all]));
      return sortSourceCounts(sources.map((key) => ({ key, total: totals.get(key) ?? 0 })));
    });
  }

  listAll(tenantId: string, filters: LegacyArchiveFilters): Promise<readonly HistoricalRecord[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalRecord.findMany({
      where: buildWhere(tenantId, filters),
      orderBy: [{ business_date: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    }));
  }

  findById(tenantId: string, recordId: string): Promise<HistoricalRecord | null> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalRecord.findFirst({ where: { tenant_id: tenantId, id: recordId } }));
  }

  listAttachments(tenantId: string, recordId: string): Promise<readonly HistoricalAttachment[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalAttachment.findMany({
      where: { tenant_id: tenantId, historical_record_id: recordId },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    }));
  }

  findAttachment(tenantId: string, recordId: string, attachmentId: string): Promise<HistoricalAttachment | null> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalAttachment.findFirst({
      where: { tenant_id: tenantId, historical_record_id: recordId, id: attachmentId },
    }));
  }

  findApproval(tenantId: string, approvalId: string): Promise<LegacyExportApprovalRecord | null> {
    return withTenantRls(this.client, tenantId, (tx) => tx.operationalApproval.findFirst({
      where: { tenant_id: tenantId, id: approvalId },
      select: { id: true, entity_type: true, entity_id: true, status: true, requested_by_user_id: true, decided_by_user_id: true, decided_at: true },
    }));
  }

  exportWasConsumed(tenantId: string, approvalId: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => Boolean(await tx.auditLog.findFirst({
      where: { tenant_id: tenantId, action: "legacy_archive.export.completed", entity: "legacy_archive_export", entity_id: approvalId },
      select: { id: true },
    })));
  }

  recordExport(tenantId: string, input: { approvalId: string; actorUserId: string; metadata: Prisma.InputJsonObject }): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await acquireNamedLockExclusive(tx, `legacy_archive_export:${input.approvalId}`);
      const consumed = await tx.auditLog.findFirst({
        where: { tenant_id: tenantId, action: "legacy_archive.export.completed", entity: "legacy_archive_export", entity_id: input.approvalId },
        select: { id: true },
      });
      if (consumed) throw new LegacyArchiveRepositoryError("approval_already_consumed");
      await tx.auditLog.create({ data: {
        tenant_id: tenantId,
        actor_user_id: input.actorUserId,
        action: "legacy_archive.export.completed",
        entity: "legacy_archive_export",
        entity_id: input.approvalId,
        metadata: input.metadata,
      } });
    });
  }

  recordExportOutcome(tenantId: string, input: { approvalId?: string; actorUserId: string; outcome: "empty" | "denied" | "expired" | "failed"; metadata: Prisma.InputJsonObject }): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await tx.auditLog.create({ data: {
        tenant_id: tenantId,
        actor_user_id: input.actorUserId,
        action: `legacy_archive.export.${input.outcome}`,
        entity: "legacy_archive_export",
        entity_id: input.approvalId ?? null,
        metadata: input.metadata,
      } });
    });
  }
}

export class LegacyArchiveRepositoryError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "LegacyArchiveRepositoryError";
  }
}

function buildWhere(tenantId: string, filters: LegacyArchiveFilters | LegacyArchiveListInput): Prisma.HistoricalRecordWhereInput {
  const where: Prisma.HistoricalRecordWhereInput = {
    tenant_id: tenantId,
    source_table: filters.sourceTable,
    ...(filters.recordClass ? { record_class: filters.recordClass } : {}),
    ...(filters.periodState ? { period_state: filters.periodState } : {}),
    ...("recordIds" in filters && filters.recordIds ? { id: { in: [...filters.recordIds] } } : {}),
  };
  if (filters.withoutBusinessDate) where.business_date = null;
  else if (filters.businessDateFrom || filters.businessDateTo) {
    where.business_date = { gte: filters.businessDateFrom, lt: filters.businessDateTo };
  }
  if ("cursor" in filters && filters.cursor) {
    const cursor = filters.cursor;
    const cursorFilter: Prisma.HistoricalRecordWhereInput = cursor.businessDate === null
      ? { business_date: null, id: { lt: cursor.id } }
      : { OR: [
          { business_date: { lt: new Date(cursor.businessDate) } },
          { business_date: new Date(cursor.businessDate), id: { lt: cursor.id } },
          { business_date: null },
        ] };
    where.AND = [cursorFilter];
  }
  return where;
}
