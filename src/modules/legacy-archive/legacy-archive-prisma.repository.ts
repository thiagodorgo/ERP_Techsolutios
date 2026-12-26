import type { HistoricalAttachment, HistoricalRecord, Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { prisma } from "../../database/prisma.js";
import { hasM03YardCarrier, M03_ARCHIVE_FINANCIAL_SOURCES, M03_YARD_CARRIERS, type M03SourceTable } from "../legacy-import/importers/m03.js";
import { withTenantRls } from "../../database/rls.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { sortSourceCounts, type LegacyArchiveSourceCount } from "./legacy-archive-people.js";
import type { LegacyArchiveRecordScope, LegacyArchiveSourceTable } from "./legacy-archive.types.js";
import type { LegacyPhotoProcess, LegacyProcessPhotoReader } from "./legacy-process-photos.js";
import {
  FINANCIAL_LEGACY_SOURCES,
  type LegacyArchiveFilters,
  type LegacyArchiveListInput,
  type LegacyM02MediaCounterQuery,
} from "./legacy-archive.validators.js";

// `total` = registros do mesmo `where` da página, sem o cursor (o mesmo filtro, a mesma foto).
export type LegacyArchivePage = { readonly records: readonly HistoricalRecord[]; readonly hasMore: boolean; readonly total: number };
export type LegacyArchiveReadScope = {
  readonly organizationWide: boolean;
  readonly branchIds: readonly string[];
  readonly financialBranchIds?: readonly string[];
  readonly yardIds?: readonly string[];
};

// B-LEG-M02-15b-fix (PR-2) — linha de contador selecionada para o DTO allowlist (sem tenant, vinculação de
// armazenamento, chave interna ou binário).
export type LegacyM02MediaCounterRow = {
  readonly source_system: string;
  readonly source_table: string;
  readonly source_key: string;
  readonly counter_column: string;
  readonly declared_count: number;
  readonly found_count: number;
};

export interface LegacyArchiveReadRepository {
  list(tenantId: string, input: LegacyArchiveListInput, scope?: LegacyArchiveReadScope): Promise<LegacyArchivePage>;
  countBySource(tenantId: string, sources: readonly LegacyArchiveSourceTable[], scope?: LegacyArchiveReadScope): Promise<readonly LegacyArchiveSourceCount[]>;
  listAll(tenantId: string, filters: LegacyArchiveFilters, scope?: LegacyArchiveReadScope): Promise<readonly HistoricalRecord[]>;
  findById(tenantId: string, recordId: string, sourceTable?: LegacyArchiveSourceTable, scope?: LegacyArchiveReadScope): Promise<HistoricalRecord | null>;
  mediaCounters(tenantId: string, input: LegacyM02MediaCounterQuery, scope: EffectiveUserAccessScope): Promise<readonly LegacyM02MediaCounterRow[]>;
  findBranchIdsForYards?(tenantId: string, yardIds: readonly string[]): Promise<readonly string[]>;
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

export class PrismaLegacyArchiveReadRepository implements LegacyArchiveReadRepository, LegacyProcessPhotoReader {
  constructor(private readonly client: PrismaClient = prisma) {}

  list(tenantId: string, input: LegacyArchiveListInput, scope?: LegacyArchiveReadScope): Promise<LegacyArchivePage> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const records = await tx.historicalRecord.findMany({
        where: buildWhere(tenantId, input, scope),
        orderBy: [{ business_date: { sort: "desc", nulls: "last" } }, { id: "desc" }],
        take: input.limit + 1,
      });
      // Mesmo callback, mesmo `where` sem o cursor: o total e a página leem a mesma foto (T-S6-db).
      const total = await tx.historicalRecord.count({ where: buildWhere(tenantId, { ...input, cursor: undefined }, scope) });
      return { records: records.slice(0, input.limit), hasMore: records.length > input.limit, total };
    });
  }

  // B-LEG-M11-08b-0 — contagem por fonte, só das fontes pedidas (o serviço já tirou as que o ator não lê);
  // as de total 0 também aparecem. Ordem: total desc, nome asc.
  countBySource(tenantId: string, sources: readonly LegacyArchiveSourceTable[], scope?: LegacyArchiveReadScope): Promise<readonly LegacyArchiveSourceCount[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const visibleSources = scope?.organizationWide === false
        ? sources.filter((source) => hasM03YardCarrier(source) || !FINANCIAL_LEGACY_SOURCES.includes(source))
        : sources;
      const grouped = await tx.historicalRecord.groupBy({
        by: ["source_table"],
        where: {
          tenant_id: tenantId,
          source_table: { in: [...visibleSources] },
          OR: [
            { source_table: { in: visibleSources.filter((source) => !isM03Source(source)) }, ...branchScopeWhere(scope) },
            { source_table: { in: visibleSources.filter(isM03Source) }, ...legacyArchiveScopeWhere(scope) },
          ],
        },
        _count: { _all: true },
      });
      const totals = new Map(grouped.map((row) => [row.source_table, row._count._all]));
      return sortSourceCounts(visibleSources.map((key) => ({ key, total: totals.get(key) ?? 0 })));
    });
  }

  listAll(tenantId: string, filters: LegacyArchiveFilters, scope?: LegacyArchiveReadScope): Promise<readonly HistoricalRecord[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalRecord.findMany({
      where: buildWhere(tenantId, filters, scope),
      orderBy: [{ business_date: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    }));
  }

  findById(tenantId: string, recordId: string, sourceTable?: LegacyArchiveSourceTable, scope?: LegacyArchiveReadScope): Promise<HistoricalRecord | null> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalRecord.findFirst({
      where: {
        tenant_id: tenantId,
        id: recordId,
        ...(sourceTable ? { source_table: sourceTable } : {}),
        AND: sourceTable ? [scopeWhereForSource(sourceTable, scope)] : [{
          OR: [
            { source_table: { notIn: [...FINANCIAL_LEGACY_SOURCES] }, ...branchScopeWhere(scope) },
            { source_table: { in: [...M03_ARCHIVE_FINANCIAL_SOURCES] }, ...legacyArchiveScopeWhere(scope) },
            ...(scope?.organizationWide === false ? [] : [{ source_table: { in: [...FINANCIAL_LEGACY_SOURCES] } }]),
          ],
        }],
      },
    }));
  }

  findBranchIdsForYards(tenantId: string, yardIds: readonly string[]): Promise<readonly string[]> {
    if (yardIds.length === 0) return Promise.resolve([]);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const yards = await tx.yard.findMany({
        where: { tenant_id: tenantId, id: { in: [...yardIds] }, branch_id: { not: null } },
        select: { branch_id: true },
      });
      return [...new Set(yards.flatMap((yard) => yard.branch_id ? [yard.branch_id] : []))];
    });
  }

  // B-LEG-M02-15b-fix (PR-2) — 13ª rota: contadores pela origem, escopados no `where`antes de qualquer leitura.
  mediaCounters(tenantId: string, input: LegacyM02MediaCounterQuery, scope: EffectiveUserAccessScope): Promise<readonly LegacyM02MediaCounterRow[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const counterScope = legacyM02CounterScopeWhere(scope);
      return tx.legacyM02MediaCounter.findMany({
        where: {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: input.sourceTable,
          source_key: input.sourceKey,
          ...counterScope,
        },
        orderBy: [{ counter_column: "asc" }],
        select: {
          source_system: true,
          source_table: true,
          source_key: true,
          counter_column: true,
          declared_count: true,
          found_count: true,
        },
      });
    });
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

  // FA1 — só o que a decisão de alcance usa.
  findPhotoProcess(tenantId: string, processId: string): Promise<LegacyPhotoProcess | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const process = await tx.impoundProcess.findFirst({
        where: { tenant_id: tenantId, id: processId },
        select: { id: true, yard_id: true, profile_id: true },
      });
      return process ? { id: process.id, yardId: process.yard_id, profileId: process.profile_id } : null;
    });
  }

  // FA1 — as peças do sistema antigo DESTE processo; outra passagem do mesmo veículo é outro processo.
  listProcessAttachments(tenantId: string, processId: string): Promise<readonly HistoricalAttachment[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalAttachment.findMany({
      where: { tenant_id: tenantId, process_id: processId },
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

function buildWhere(
  tenantId: string,
  filters: LegacyArchiveFilters | LegacyArchiveListInput,
  scope?: LegacyArchiveReadScope,
): Prisma.HistoricalRecordWhereInput {
  const where: Prisma.HistoricalRecordWhereInput = {
    tenant_id: tenantId,
    source_table: filters.sourceTable,
    AND: [scopeWhereForSource(filters.sourceTable, scope)],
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
    where.AND = [scopeWhereForSource(filters.sourceTable, scope), cursorFilter];
  }
  return where;
}

function isM03Source(source: LegacyArchiveSourceTable): source is M03SourceTable {
  return Object.hasOwn(M03_YARD_CARRIERS, source);
}

function scopeWhereForSource(source: LegacyArchiveSourceTable, scope?: LegacyArchiveReadScope): Prisma.HistoricalRecordWhereInput {
  if (isM03Source(source)) return legacyArchiveScopeWhere(scope);
  if (FINANCIAL_LEGACY_SOURCES.includes(source) && scope?.organizationWide === false) return { id: { in: [] } };
  return branchScopeWhere(scope);
}

export function legacyArchiveScopeWhere(scope?: LegacyArchiveReadScope): Prisma.HistoricalRecordWhereInput {
  if (scope?.organizationWide) return {};
  const link = { target_entity_type: "Yard", relation: "record_yard" };
  return {
    AND: [
      { source_table: { in: M03_ARCHIVE_FINANCIAL_SOURCES.filter(hasM03YardCarrier) } },
      { links: { some: link } },
      { OR: [
        { branch_id: { in: [...(scope?.financialBranchIds ?? scope?.branchIds ?? [])] } },
        { links: { some: { ...link, target_entity_id: { in: [...(scope?.yardIds ?? [])] } } } },
      ] },
    ],
  };
}

function branchScopeWhere(scope?: LegacyArchiveReadScope): Prisma.HistoricalRecordWhereInput {
  if (!scope || scope.organizationWide) return {};
  return {
    OR: [
      ...(scope.branchIds.length > 0 ? [{ branch_id: { in: [...scope.branchIds] } }] : []),
      { branch_id: null },
    ],
  };
}

// B-LEG-M02-15b-fix (PR-2) — recorte do acervo para o registro histórico: ORGANIZATION vê tudo; o resto vê
// por filial (branch_id) e pelo vínculo de pátio (record_yard). Sem nenhuma dimensão, não casa nada (falha fechada).
export function legacyArchiveRecordScopeWhere(scope: LegacyArchiveRecordScope): Prisma.HistoricalRecordWhereInput {
  if (scope.organizationWide) return {};
  const branchIds = [...scope.branchIds];
  const yardIds = [...scope.yardIds];
  if (branchIds.length === 0 && yardIds.length === 0) return { id: { in: [] } };
  return {
    OR: [
      ...(branchIds.length > 0 ? [{ branch_id: { in: branchIds } }] : []),
      ...(yardIds.length > 0 ? [{ links: { some: { target_entity_type: "Yard", relation: "record_yard", target_entity_id: { in: yardIds } } } }] : []),
    ],
  };
}

// B-LEG-M02-15b-fix (PR-2) — o mesmo recorte para o contador, só que em cima do processo (branch/uop em
// branchIds, pátio em yardIds ou órgão em authorityIds, o critério de yardProcessInScope) ou do registro
// histórico via legacyArchiveRecordScopeWhere. Sem processo e sem registro, só a organização enxerga.
export function legacyM02CounterScopeWhere(scope: EffectiveUserAccessScope): Prisma.LegacyM02MediaCounterWhereInput {
  if (scope.organizationWide) return {};
  const branchIds = [...scope.branchIds];
  const yardIds = [...scope.yardIds];
  const authorityIds = [...scope.authorityIds];
  // Falha fechada: sem nenhuma dimensão do ator, o filtro não casa nada (o OR vazio do Prisma casaria todo
  // processo, o que vazaria pátio alheio para um ator com chave mas sem concessão de escopo).
  if (branchIds.length === 0 && yardIds.length === 0 && authorityIds.length === 0) return { id: { in: [] } };
  return {
    OR: [
      {
        process: {
          OR: [
            ...(branchIds.length > 0 ? [{ branch_id: { in: branchIds } }] : []),
            ...(branchIds.length > 0 ? [{ uop_id: { in: branchIds } }] : []),
            ...(yardIds.length > 0 ? [{ yard_id: { in: yardIds } }] : []),
            ...(authorityIds.length > 0 ? [{ profile_id: { in: authorityIds } }] : []),
          ],
        },
      },
      { historical_record: legacyArchiveRecordScopeWhere({ organizationWide: false, branchIds, yardIds }) },
    ],
  };
}
