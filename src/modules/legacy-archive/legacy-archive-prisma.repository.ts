import type { HistoricalAttachment, HistoricalRecord, Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { prisma } from "../../database/prisma.js";
import { hasM03YardCarrier, M03_ARCHIVE_FINANCIAL_SOURCES } from "../legacy-import/importers/m03.js";
import { withTenantRls } from "../../database/rls.js";
import { YARD_CHECKLIST_SOURCE_TABLES } from "../checklists/yard-checklist.catalog.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { YardProcessLocation } from "../impound/impound.checklist-link.repository.js";
import { escapeLikePattern, sortSourceCounts, type LegacyArchiveSourceCount } from "./legacy-archive-people.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS, type LegacyArchiveRecordScope, type LegacyArchiveSourceTable } from "./legacy-archive.types.js";
import type { LegacyPhotoProcess, LegacyProcessPhotoReader } from "./legacy-process-photos.js";
import {
  FINANCIAL_LEGACY_SOURCES,
  isLegacyM02InspectionSource,
  isScopedFinancialArchiveSource,
  LEGACY_ARCHIVE_F08B_LINKED_SOURCES,
  LEGACY_M02_INSPECTION_SOURCES,
  type LegacyArchiveFilters,
  type LegacyArchiveListInput,
  type LegacyM02MediaCounterQuery,
} from "./legacy-archive.validators.js";

// `total` = registros do mesmo `where` da página, sem o cursor (o mesmo filtro, a mesma foto).
export type LegacyArchivePage = { readonly records: readonly HistoricalRecord[]; readonly hasMore: boolean; readonly total: number };
export type LegacyArchiveReadScope = {
  readonly organizationWide: boolean;
  readonly branchIds: readonly string[];
  // Filiais concedidas ao ator, antes de incluir as filiais dos seus pátios.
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

export type LegacyM02CounterRow = Pick<LegacyM02MediaCounterRow, "counter_column" | "declared_count" | "found_count">;

// B-LEG-M02-15c — projeção da vistoria antiga ligada a um processo: só o que a allowlist do DTO entrega
// (sem payload bruto, sem chave interna). `business_date` vem do registro histórico e serve apenas à
// derivação da época de 2026+ (P-M02-15A-EPOCA-2026); `component_id`/`order_index` sustentam a ordem do
// modelo e não saem no DTO.
export type LegacyM02ProcessInspectionItemRow = {
  readonly component_id: string;
  readonly label: string;
  readonly order_index: number;
  readonly value: string | null;
};

export type LegacyM02ProcessInspectionRow = {
  readonly id: string;
  readonly run_id: string;
  readonly epoch: string;
  readonly vehicle_kind: string;
  readonly direction: string | null;
  readonly role: string | null;
  readonly completed_at: Date | null;
  readonly business_date: Date | null;
  readonly items: readonly LegacyM02ProcessInspectionItemRow[];
};

const M02_PROCESS_MEDIA_SOURCE_WHERE: Prisma.HistoricalAttachmentWhereInput[] = [
  { source_table: { in: [...YARD_CHECKLIST_SOURCE_TABLES.map(({ table }) => table), "veiculos_fotos", "veiculos_docto", "veiculos_assinatura"] } },
  {
    source_table: "veiculos",
    source_column: { in: [
      "ve_doctoPDF1", "ve_doctoPDF2", "ve_doctoPDF3", "ve_doctoPDF4", "ve_doctoPDF5", "ve_doctoPDF6",
      "ve_link_dfe", "ve_link2_dfe", "ve_link3_dfe", "ve_link4_dfe",
    ] },
  },
  { source_table: "veiculos_itens", source_column: "vei_link_dfe" },
  { source_table: "veiculos_adicional", source_column: "vea_consulta_inicial" },
  { source_table: "veiculos_apresentar", source_column: "ve_reparo" },
];

// B-LEG-M02-15c — contrato de leitura do histórico do processo (plano 15c, C3 passo 5): a localização atual
// para o predicado canônico de alcance e os mapas históricos pelo vínculo da run com o processo. Sempre sob
// `withTenantRls`, com o filtro de organização no `where`.
export interface LegacyM02ProcessReadRepository {
  findProcessLocation(tenantId: string, processId: string): Promise<YardProcessLocation | null>;
  listInspectionsForProcess(tenantId: string, processId: string): Promise<readonly LegacyM02ProcessInspectionRow[]>;
  listMediaForProcess?(tenantId: string, processId: string): Promise<readonly HistoricalAttachment[]>;
  findMediaForProcess?(tenantId: string, processId: string, attachmentId: string): Promise<HistoricalAttachment | null>;
  listCountersForProcess?(tenantId: string, processId: string): Promise<readonly LegacyM02CounterRow[]>;
}

export interface LegacyArchiveReadRepository {
  list(tenantId: string, input: LegacyArchiveListInput, scope?: LegacyArchiveReadScope): Promise<LegacyArchivePage>;
  countBySource(tenantId: string, sources: readonly LegacyArchiveSourceTable[], scope?: LegacyArchiveReadScope): Promise<readonly LegacyArchiveSourceCount[]>;
  listAll(tenantId: string, filters: LegacyArchiveFilters, scope?: LegacyArchiveReadScope): Promise<readonly HistoricalRecord[]>;
  findById(tenantId: string, recordId: string, sourceTable?: LegacyArchiveSourceTable, scope?: LegacyArchiveReadScope): Promise<HistoricalRecord | null>;
  mediaCounters(tenantId: string, input: LegacyM02MediaCounterQuery, scope: EffectiveUserAccessScope): Promise<readonly LegacyM02MediaCounterRow[]>;
  mediaCountersForRecord?(tenantId: string, recordId: string, scope: EffectiveUserAccessScope): Promise<readonly LegacyM02CounterRow[]>;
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

export class PrismaLegacyArchiveReadRepository implements LegacyArchiveReadRepository, LegacyProcessPhotoReader, LegacyM02ProcessReadRepository {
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
        ? sources.filter((source) => isScopedFinancialArchiveSource(source) || !FINANCIAL_LEGACY_SOURCES.includes(source))
        : sources;
      const grouped = await tx.historicalRecord.groupBy({
        by: ["source_table"],
        where: {
          tenant_id: tenantId,
          source_table: { in: [...visibleSources] },
          OR: [
            {
              source_table: { in: visibleSources.filter((source) => !FINANCIAL_LEGACY_SOURCES.includes(source) && !isLegacyM02InspectionSource(source)) },
              ...branchScopeWhere(scope),
            },
            {
              source_table: { in: visibleSources.filter((source) => FINANCIAL_LEGACY_SOURCES.includes(source)) },
              AND: [legacyArchiveScopeWhere(scope)],
            },
            { source_table: { in: visibleSources.filter(isLegacyM02InspectionSource) }, ...legacyM02RecordScopeWhere(scope) },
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
        AND: sourceTable ? [scopeWhereForSource(sourceTable, scope)] : scope?.organizationWide === false ? [{
          OR: [
            legacyArchiveScopeWhere(scope, { includePromotionSources: true }),
            { source_table: { in: [...LEGACY_M02_INSPECTION_SOURCES] }, ...legacyM02RecordScopeWhere(scope) },
          ],
        }] : undefined,
      },
    }));
  }

  findBranchIdsForYards(tenantId: string, yardIds: readonly string[]): Promise<readonly string[]> {
    if (yardIds.length === 0) return Promise.resolve([]);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const yards = await tx.yard.findMany({
        where: { tenant_id: tenantId, id: { in: [...yardIds] } },
        select: { branch_id: true },
      });
      return [...new Set(yards.map((yard) => yard.branch_id))];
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

  mediaCountersForRecord(tenantId: string, recordId: string, scope: EffectiveUserAccessScope): Promise<readonly LegacyM02CounterRow[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const counterScope = legacyM02CounterScopeWhere(scope);
      // A custódia gravada prova a origem da mídia, mesmo quando a vistoria e a mídia vieram de tabelas diferentes.
      const origins = await tx.legacyM02MediaCounter.groupBy({
        by: ["source_system", "source_table", "source_key"],
        where: { tenant_id: tenantId, historical_record_id: recordId, ...counterScope },
      });
      if (origins.length === 0) return [];

      return tx.legacyM02MediaCounter.findMany({
        where: { tenant_id: tenantId, ...counterScope, AND: [{ OR: origins }] },
        orderBy: [{ counter_column: "asc" }, { source_system: "asc" }, { source_table: "asc" }, { source_key: "asc" }],
        select: { counter_column: true, declared_count: true, found_count: true },
      });
    }, { isolationLevel: "RepeatableRead" });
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

  listMediaForProcess(tenantId: string, processId: string): Promise<readonly HistoricalAttachment[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalAttachment.findMany({
      where: { tenant_id: tenantId, process_id: processId, OR: M02_PROCESS_MEDIA_SOURCE_WHERE },
      orderBy: [{ stage: "asc" }, { position: "asc" }, { id: "asc" }],
    }));
  }

  findMediaForProcess(tenantId: string, processId: string, attachmentId: string): Promise<HistoricalAttachment | null> {
    return withTenantRls(this.client, tenantId, (tx) => tx.historicalAttachment.findFirst({
      where: { tenant_id: tenantId, process_id: processId, id: attachmentId, OR: M02_PROCESS_MEDIA_SOURCE_WHERE },
    }));
  }

  listCountersForProcess(tenantId: string, processId: string): Promise<readonly LegacyM02CounterRow[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyM02MediaCounter.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ counter_column: "asc" }, { id: "asc" }],
      select: { counter_column: true, declared_count: true, found_count: true },
    }));
  }

  // B-LEG-M02-15c — localização atual do processo: o MESMO select do resolvedor canônico do módulo impound
  // (impound.checklist-link-prisma.repository.ts, `getYardProcessLocation`), para valer o mesmo critério de
  // alcance (yardProcessInScope) das consultas de processo já publicadas.
  findProcessLocation(tenantId: string, processId: string): Promise<YardProcessLocation | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const row = await tx.impoundProcess.findFirst({
        where: { tenant_id: tenantId, id: processId },
        select: { branch_id: true, uop_id: true, yard_id: true, profile_id: true },
      });
      if (!row) return null;
      return {
        profileId: row.profile_id,
        ...(row.branch_id === null ? {} : { branchId: row.branch_id }),
        ...(row.uop_id === null ? {} : { uopId: row.uop_id }),
        ...(row.yard_id === null ? {} : { yardId: row.yard_id }),
      };
    });
  }

  // B-LEG-M02-15c — o mapa histórico pelo vínculo da run com ESTE processo e pela organização: a linha de
  // junção carrega tenant_id + process_id, e o `where` do mapa carrega o tenant do ator. Run com respostas e
  // componentes projetados na allowlist; `business_date` do registro histórico para a época derivada. Ordem
  // estável: instante de conclusão (nulo por último), data de negócio (nula por último), id do mapa.
  listInspectionsForProcess(tenantId: string, processId: string): Promise<readonly LegacyM02ProcessInspectionRow[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const maps = await tx.legacyInspectionMap.findMany({
        where: {
          tenant_id: tenantId,
          run: { impound_process_links: { some: { tenant_id: tenantId, process_id: processId } } },
        },
        select: {
          id: true,
          run_id: true,
          epoch: true,
          vehicle_kind: true,
          direction: true,
          historical_record: { select: { business_date: true } },
          run: {
            select: {
              id: true,
              role: true,
              completed_at: true,
              answers: {
                select: {
                  value: true,
                  component: { select: { id: true, label: true, order_index: true } },
                },
              },
            },
          },
        },
      });
      return maps
        .flatMap((map): LegacyM02ProcessInspectionRow[] => map.run === null || map.run_id === null ? [] : [{
          id: map.id,
          run_id: map.run_id,
          epoch: map.epoch,
          vehicle_kind: map.vehicle_kind,
          direction: map.direction,
          role: map.run.role,
          completed_at: map.run.completed_at,
          business_date: map.historical_record?.business_date ?? null,
          // Valor não-texto nunca vira payload bruto: a projeção é S/N/A ou texto, senão null.
          items: map.run.answers
            .slice()
            .sort((left, right) =>
              left.component.order_index - right.component.order_index ||
              compareInspectionText(left.component.id, right.component.id))
            .map((answer) => ({
              component_id: answer.component.id,
              label: answer.component.label,
              order_index: answer.component.order_index,
              value: typeof answer.value === "string" ? answer.value : null,
            })),
        }])
        .sort((left, right) =>
          compareInspectionInstant(left.completed_at, right.completed_at) ||
          compareInspectionInstant(left.business_date, right.business_date) ||
          compareInspectionText(left.id, right.id));
    });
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
  const constraints: Prisma.HistoricalRecordWhereInput[] = [scopeWhereForSource(filters.sourceTable, scope)];
  if ("q" in filters && filters.q !== undefined) {
    const term = escapeLikePattern(filters.q);
    // Só os valores liberados na projeção do acervo entram na pesquisa.
    const fields: readonly string[] = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[filters.sourceTable].payloadFields;
    const number = Number(filters.q);
    const numericTerm = Number.isFinite(number) && String(number) === filters.q;
    const matches: Prisma.HistoricalRecordWhereInput[] = fields.map((field) => ({
      payload: { path: [field], string_contains: term, mode: "insensitive" },
    }));
    if (numericTerm) matches.push(...fields.map((field) => ({ payload: { path: [field], equals: number } })));
    constraints.push({ OR: matches });
  }
  const where: Prisma.HistoricalRecordWhereInput = {
    tenant_id: tenantId,
    source_table: filters.sourceTable,
    AND: constraints,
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
    constraints.push(cursorFilter);
  }
  return where;
}

function scopeWhereForSource(source: LegacyArchiveSourceTable, scope?: LegacyArchiveReadScope): Prisma.HistoricalRecordWhereInput {
  if (isLegacyM02InspectionSource(source)) return legacyM02RecordScopeWhere(scope);
  if (FINANCIAL_LEGACY_SOURCES.includes(source)) return legacyArchiveScopeWhere(scope);
  return branchScopeWhere(scope);
}

export function legacyArchiveScopeWhere(
  scope?: LegacyArchiveReadScope,
  { includePromotionSources = false } = {},
): Prisma.HistoricalRecordWhereInput {
  if (scope?.organizationWide) return {};
  const link = { target_entity_type: "Yard", relation: "record_yard" };
  const linkedYard = { links: { some: { ...link, target_entity_id: { in: [...(scope?.yardIds ?? [])] } } } };
  const grantedBranch = { branch_id: { in: [...(scope?.financialBranchIds ?? scope?.branchIds ?? [])] } };
  return {
    OR: [
      {
        source_table: { in: M03_ARCHIVE_FINANCIAL_SOURCES.filter(hasM03YardCarrier) },
        links: { some: link },
        OR: [grantedBranch, linkedYard],
      },
      // F08b: estas fontes têm caminho de pátio comprovado. A filial não substitui o vínculo.
      { source_table: { in: [...LEGACY_ARCHIVE_F08B_LINKED_SOURCES] }, ...linkedYard },
      ...(includePromotionSources ? [{
        source_table: { notIn: [...FINANCIAL_LEGACY_SOURCES, ...LEGACY_M02_INSPECTION_SOURCES] },
        OR: [linkedYard, { links: { none: link }, ...grantedBranch }],
      }] : []),
    ],
  };
}

function legacyM02RecordScopeWhere(scope?: LegacyArchiveReadScope): Prisma.HistoricalRecordWhereInput {
  return legacyArchiveRecordScopeWhere({
    organizationWide: scope?.organizationWide ?? false,
    branchIds: scope?.financialBranchIds ?? scope?.branchIds ?? [],
    yardIds: scope?.yardIds ?? [],
  });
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

// B-LEG-M02-15c — ordem estável da projeção das vistorias antigas (texto e instantes, nulos por último).
function compareInspectionText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareInspectionInstant(left: Date | null, right: Date | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left.getTime() - right.getTime();
}
