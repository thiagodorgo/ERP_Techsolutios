import type { HistoricalAttachment, PrismaClient } from "@prisma/client";
import type { Readable } from "node:stream";

import { createChecklistStorageProviderByName } from "../checklists/storage/checklist-storage.factory.js";
import type { ChecklistStorageObject } from "../checklists/storage/checklist-storage.types.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { assertStorageKeyWithinTenant } from "../evidence/storage-key-scope.js";
import { LegacyMediaVerificationError, readAndVerifyLegacyMediaObject } from "../legacy-import/media/verify.js";
import type { ApprovalService } from "../work-orders/approval.service.js";
import { createDefaultApprovalService } from "../work-orders/approval.service.js";
import {
  resolveEffectiveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { legacyArchiveAuditMetadata, legacyArchiveSelectionHash } from "./legacy-archive.audit.js";
import {
  toLegacyArchiveRecordDto,
  toLegacyM02CounterDto,
  toLegacyM02InspectionDto,
  toLegacyM02PieceDto,
  toLegacyM02MediaCounterDto,
  type LegacyArchiveDetailDto,
  type LegacyArchiveRecordDto,
  type LegacyM02InspectionDto,
} from "./legacy-archive.dto.js";
import type { LegacyArchivePeopleRepository } from "./legacy-archive-people-prisma.repository.js";
import type { LegacyArchiveSummary, LegacyPeopleContext } from "./legacy-archive-people.js";
import { yardProcessInScope, type YardProcessLocation } from "../impound/impound.checklist-link.repository.js";
import type { LegacyArchiveRecordScope } from "./legacy-archive.types.js";
import type {
  LegacyArchiveReadRepository,
  LegacyArchiveReadScope,
  LegacyM02ProcessReadRepository,
} from "./legacy-archive-prisma.repository.js";
import {
  encodeCursor,
  FINANCIAL_LEGACY_SOURCES,
  FINANCE_ARCHIVE_PROJECTED_SOURCES,
  isLegacyM02InspectionSource,
  isScopedFinancialArchiveSource,
  LEGACY_ARCHIVE_SCOPED_SOURCES,
  SCREEN_SOURCES,
  type LegacyArchiveDetailInput,
  type LegacyArchiveFilters,
  type LegacyArchiveListInput,
  type LegacyArchiveScreen,
  type LegacyM02MediaCounterQuery,
} from "./legacy-archive.validators.js";

const EXPORT_APPROVAL_HOURS = 24;

// B-LEG-M02-15c — id malformado não chega ao banco: responde o MESMO 404 uniforme do acervo.
const LEGACY_PROCESS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LegacyArchiveProcessScope = LegacyArchiveRecordScope & { readonly authorityIds: readonly string[] };

export class LegacyArchiveService {
  constructor(
    private readonly repository: LegacyArchiveReadRepository,
    private readonly resolveApprovalService: () => Promise<ApprovalService> = createDefaultApprovalService,
    private readonly getStorageObject: LegacyArchiveStorageReader = readStorageObject,
    private readonly peopleRepository?: LegacyArchivePeopleRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly m02Reader?: LegacyM02ProcessReadRepository,
  ) {}

  async list(actor: AuthenticatedActor, input: LegacyArchiveListInput) {
    this.assertTenantActor(actor);
    this.assertFinancialAccess(actor, input);
    const scope = await this.resolveReadScope(actor, LEGACY_ARCHIVE_SCOPED_SOURCES.has(input.sourceTable));
    const isPeopleSource = input.sourceTable === "usuarios" || input.sourceTable === "perfil";
    let effectiveInput: LegacyArchiveListInput = { ...input, recordIds: undefined };
    if (input.peopleFilter && isPeopleSource) {
      if (input.peopleFilter.accessMonth !== undefined) this.assertAccessLogPermission(actor);
      if (input.peopleFilter.destination && !canSeeMigrationDestination(actor)) {
        throw new LegacyArchiveError(403, "FORBIDDEN", "destination_permission_required", "Acesso não permitido.");
      }
      const recordIds = await this.requirePeopleRepository().matchingRecordIds(actor.tenantId, input.sourceTable as "usuarios" | "perfil", input.peopleFilter);
      // Nenhum registro casa: página vazia e total 0, sem consultar a lista.
      if (recordIds.length === 0) return { records: [], nextCursor: null, total: 0 };
      effectiveInput = { ...effectiveInput, recordIds };
    }
    const page = await this.repository.list(actor.tenantId, effectiveInput, scope);
    let contexts: ReadonlyMap<string, LegacyPeopleContext> = new Map();
    if (input.sourceTable === "usuarios" && this.peopleRepository && page.records.length > 0) {
      contexts = await this.peopleRepository.contextFor(actor.tenantId, page.records, {
        includeMigration: canSeeMigrationDestination(actor),
        includeLastAccess: actor.permissions.includes("legacy_archive:read_access_log"),
      });
    }
    const records = page.records.map((record) => {
      const dto = toLegacyArchiveRecordDto(record);
      const legacyContext = contexts.get(record.id);
      return legacyContext ? { ...dto, legacyContext } : dto;
    });
    const last = page.hasMore ? page.records.at(-1) : undefined;
    return {
      records,
      nextCursor: last ? encodeCursor({ businessDate: last.business_date?.toISOString() ?? null, id: last.id }) : null,
      total: page.total,
    };
  }

  // B-LEG-M11-08b-0 — números do recorte numa resposta só: contagem por fonte (só as que o ator lê) e, em `people`,
  // o resumo de usuários e perfis. Destino só para quem vê o destino (Q-08B-1 = A); acesso por mês só com
  // `legacy_archive:read_access_log` (Q-08B-2 = A). Sem a permissão, a chave nem aparece.
  async summary(actor: AuthenticatedActor, input: { readonly screen: LegacyArchiveScreen; readonly financialProjection?: boolean }): Promise<LegacyArchiveSummary> {
    this.assertTenantActor(actor);
    const canReadFinancial = actor.permissions.includes("legacy_archive:read_financial");
    const permittedSources = SCREEN_SOURCES[input.screen].filter((source) => {
      const projected = FINANCE_ARCHIVE_PROJECTED_SOURCES.has(source);
      if (input.financialProjection && !projected) return false;
      return !FINANCIAL_LEGACY_SOURCES.includes(source) || canReadFinancial;
    });
    const scope = await this.resolveReadScope(actor, permittedSources.some((source) => LEGACY_ARCHIVE_SCOPED_SOURCES.has(source)));
    const sources = scope.organizationWide ? permittedSources : permittedSources.filter(
      (source) => isScopedFinancialArchiveSource(source) || !FINANCIAL_LEGACY_SOURCES.includes(source),
    );
    const counts = await this.repository.countBySource(actor.tenantId, sources, scope);
    if (input.screen !== "people") return { screen: input.screen, sources: counts };
    const people = await this.requirePeopleRepository().peopleSummary(actor.tenantId, {
      includeDestination: canSeeMigrationDestination(actor),
      includeAccessByMonth: actor.permissions.includes("legacy_archive:read_access_log"),
      scope,
    });
    return { screen: input.screen, sources: counts, people };
  }

  async get(actor: AuthenticatedActor, recordId: string, filters: LegacyArchiveDetailInput): Promise<LegacyArchiveDetailDto> {
    this.assertTenantActor(actor);
    this.assertFinancialAccess(actor, filters);
    const scope = await this.resolveReadScope(actor, LEGACY_ARCHIVE_SCOPED_SOURCES.has(filters.sourceTable));
    const record = await this.repository.findById(actor.tenantId, recordId, filters.sourceTable, scope);
    if (!record) throw legacyArchiveNotFound();
    const detail = toLegacyArchiveRecordDto(record);
    if (
      !filters.includeMediaCounters || !isLegacyM02InspectionSource(detail.sourceTable) ||
      !actor.permissions.includes("legacy_archive:read") || !actor.permissions.includes("legacy_archive:read_yard") ||
      !this.repository.mediaCountersForRecord
    ) return detail;

    const counterScope = await this.resolveCounterScope(actor);
    const counters = await this.repository.mediaCountersForRecord(actor.tenantId, record.id, counterScope);
    return counters.length > 0 ? { ...detail, media_counters: counters.map(toLegacyM02CounterDto) } : detail;
  }

  // B-LEG-M02-15b-fix (PR-2) — 13ª rota: contadores por origem exata, no recorte do ator, sem paginação.
  async mediaCounters(actor: AuthenticatedActor, input: LegacyM02MediaCounterQuery) {
    this.assertTenantActor(actor);
    const scope = await this.resolveCounterScope(actor);
    const counters = await this.repository.mediaCounters(actor.tenantId, input, scope);
    if (counters.length === 0) throw legacyArchiveNotFound();
    return counters.map(toLegacyM02MediaCounterDto);
  }

  // B-LEG-M02-15c — vistorias antigas vinculadas ao processo: somente leitura, com o MESMO alcance de
  // organização e pátio das consultas de processo já publicadas (predicado canônico yardProcessInScope).
  // Processo alcançável sem mapa histórico retorna lista vazia; fora do alcance, inexistente ou id
  // malformado respondem o mesmo 404 do acervo.
  async listProcessInspections(
    actor: AuthenticatedActor,
    processId: string,
  ): Promise<{ readonly inspections: readonly LegacyM02InspectionDto[] }> {
    this.assertTenantActor(actor);
    await this.assertLegacyProcessReachable(actor, processId);
    const rows = await this.requireM02Reader().listInspectionsForProcess(actor.tenantId, processId);
    return { inspections: rows.map(toLegacyM02InspectionDto) };
  }

  async listProcessMedia(actor: AuthenticatedActor, processId: string) {
    this.assertTenantActor(actor);
    await this.assertLegacyProcessReachable(actor, processId);
    const reader = this.requireM02Reader();
    if (!reader.listMediaForProcess || !reader.listCountersForProcess) throw legacyM02ReaderUnavailable();
    const [attachments, counters] = await Promise.all([
      reader.listMediaForProcess(actor.tenantId, processId),
      reader.listCountersForProcess(actor.tenantId, processId),
    ]);
    return {
      pieces: attachments.map((attachment) => toLegacyM02PieceDto(attachment, isVerifiedAttachment(attachment))),
      media_counters: counters.map(toLegacyM02CounterDto),
    };
  }

  async downloadProcessMedia(actor: AuthenticatedActor, processId: string, attachmentId: string): Promise<LegacyArchiveFile> {
    this.assertTenantActor(actor);
    await this.assertLegacyProcessReachable(actor, processId);
    if (!LEGACY_PROCESS_UUID.test(attachmentId)) throw legacyArchiveNotFound();
    const reader = this.requireM02Reader();
    if (!reader.findMediaForProcess) throw legacyM02ReaderUnavailable();
    const attachment = await reader.findMediaForProcess(actor.tenantId, processId, attachmentId);
    return this.downloadVerifiedAttachment(actor.tenantId, attachment);
  }

  async listAttachments(actor: AuthenticatedActor, recordId: string, filters: LegacyArchiveFilters) {
    await this.get(actor, recordId, filters);
    const attachments = await this.repository.listAttachments(actor.tenantId, recordId);
    return attachments.map((attachment) => {
      const available = isVerifiedAttachment(attachment);
      return {
        id: attachment.id,
        kind: attachment.kind,
        source_column: attachment.source_column,
        availability: available ? "disponivel" : "indisponivel",
        size_bytes: available && attachment.size_bytes !== null ? Number(attachment.size_bytes) : null,
        safe_message: available ? "Arquivo disponível." : "Arquivo indisponível.",
      };
    });
  }

  async downloadAttachment(actor: AuthenticatedActor, recordId: string, attachmentId: string, filters: LegacyArchiveFilters): Promise<LegacyArchiveFile> {
    await this.get(actor, recordId, filters);
    const attachment = await this.repository.findAttachment(actor.tenantId, recordId, attachmentId);
    return this.downloadVerifiedAttachment(actor.tenantId, attachment);
  }

  private async downloadVerifiedAttachment(tenantId: string, attachment: HistoricalAttachment | null): Promise<LegacyArchiveFile> {
    if (!attachment || !isVerifiedAttachment(attachment)) throw legacyArchiveNotFound();
    const body = await readVerifiedAttachmentFile(tenantId, attachment, this.getStorageObject);
    return {
      body,
      fileName: `arquivo-legado-${attachment.id}`,
      sizeBytes: body.length,
    };
  }

  async requestExportApproval(actor: AuthenticatedActor, filters: LegacyArchiveFilters, purpose: unknown) {
    this.assertTenantActor(actor);
    this.assertFinancialAccess(actor, filters);
    this.assertExportPermission(actor);
    const scope = await this.resolveReadScope(actor, LEGACY_ARCHIVE_SCOPED_SOURCES.has(filters.sourceTable));
    const normalizedPurpose = typeof purpose === "string" ? purpose.trim() : "";
    if (!normalizedPurpose || normalizedPurpose.length > 200) throw new LegacyArchiveError(400, "LEGACY_ARCHIVE_EXPORT_INVALID", "purpose_invalid", "Informe uma finalidade válida.");
    const records = await this.repository.listAll(actor.tenantId, filters, scope);
    if (records.length === 0) return { approval: null, recordCount: 0 };
    const selectionHash = legacyArchiveSelectionHash(filters, records.map((record) => record.id));
    const approval = await (await this.resolveApprovalService()).request({
      tenantId: actor.tenantId,
      entityType: "legacy_archive_export",
      entityId: selectionHash,
      requestedByUserId: actor.userId,
      pendingReason: normalizedPurpose,
    });
    return { approval, recordCount: records.length };
  }

  async export(actor: AuthenticatedActor, filters: LegacyArchiveFilters, approvalId?: string): Promise<LegacyArchiveExport> {
    this.assertTenantActor(actor);
    this.assertFinancialAccess(actor, filters);
    this.assertExportPermission(actor);
    const scope = await this.resolveReadScope(actor, LEGACY_ARCHIVE_SCOPED_SOURCES.has(filters.sourceTable));
    const records = await this.repository.listAll(actor.tenantId, filters, scope);
    if (records.length === 0) {
      await this.repository.recordExportOutcome(actor.tenantId, {
        actorUserId: actor.userId,
        outcome: "empty",
        metadata: legacyArchiveAuditMetadata(filters, 0, "empty"),
      });
      return { records: [], approvalId: null };
    }
    if (!approvalId) {
      await this.recordRejectedExport(actor, filters, records.length, "denied");
      throw exportApprovalRequired();
    }
    const approval = await this.repository.findApproval(actor.tenantId, approvalId);
    const selectionHash = legacyArchiveSelectionHash(filters, records.map((record) => record.id));
    const validUntil = approval?.decided_at ? new Date(approval.decided_at.getTime() + EXPORT_APPROVAL_HOURS * 60 * 60 * 1000) : null;
    const expired = Boolean(validUntil && validUntil <= new Date());
    if (
      !approval || approval.entity_type !== "legacy_archive_export" || approval.entity_id !== selectionHash ||
      approval.status !== "approved" || approval.requested_by_user_id !== actor.userId ||
      !approval.decided_by_user_id || approval.decided_by_user_id === actor.userId || !validUntil || expired
    ) {
      await this.recordRejectedExport(actor, filters, records.length, expired ? "expired" : "denied", approvalId);
      throw exportApprovalRequired();
    }
    if (await this.repository.exportWasConsumed(actor.tenantId, approvalId)) {
      await this.recordRejectedExport(actor, filters, records.length, "denied", approvalId);
      throw new LegacyArchiveError(409, "LEGACY_ARCHIVE_EXPORT_CONSUMED", "approval_already_consumed", "A aprovação já foi utilizada.");
    }
    const dtos = records.map(toLegacyArchiveRecordDto);
    try {
      await this.repository.recordExport(actor.tenantId, {
        approvalId,
        actorUserId: actor.userId,
        metadata: legacyArchiveAuditMetadata(filters, dtos.length, "completed"),
      });
    } catch (error) {
      if (hasReason(error, "approval_already_consumed")) {
        await this.recordRejectedExport(actor, filters, records.length, "denied", approvalId);
        throw new LegacyArchiveError(409, "LEGACY_ARCHIVE_EXPORT_CONSUMED", "approval_already_consumed", "A aprovação já foi utilizada.");
      }
      await this.recordRejectedExport(actor, filters, records.length, "failed", approvalId);
      throw error;
    }
    return { records: dtos, approvalId };
  }

  private assertTenantActor(actor: AuthenticatedActor): void {
    if (actor.roles.includes("platform_admin") || actor.roles.includes("super_admin")) {
      throw new LegacyArchiveError(403, "FORBIDDEN", "platform_identity_forbidden", "Acesso não permitido.");
    }
  }

  private async resolveReadScope(actor: AuthenticatedActor, required: boolean): Promise<LegacyArchiveReadScope> {
    if (!this.accessScopes) {
      if (required) throw legacyArchiveScopeUnavailable();
      return { organizationWide: true, branchIds: [] };
    }
    const scope = await resolveEffectiveActorAccessScope(this.accessScopes, actor);
    if (scope.organizationWide) return { organizationWide: true, branchIds: [] };
    const branchIds = new Set(scope.branchIds);
    if (scope.yardIds.size > 0) {
      const resolved = await this.repository.findBranchIdsForYards?.(actor.tenantId, [...scope.yardIds]);
      for (const branchId of resolved ?? []) branchIds.add(branchId);
    }
    return { organizationWide: false, branchIds: [...branchIds], financialBranchIds: [...scope.branchIds], yardIds: [...scope.yardIds] };
  }

  // B-LEG-M02-15b-fix (PR-2) — o recorte do ator com pátio e órgão (o contrato PR-2 não deriva filial do
  // pátio). Sem leitor injetado, a 13ª rota fica indisponível (503), nunca vaza para organização inteira.
  private async resolveCounterScope(actor: AuthenticatedActor): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) throw legacyArchiveScopeUnavailable();
    return resolveEffectiveActorAccessScope(this.accessScopes, actor);
  }

  // B-LEG-M02-15c — alcance do processo ANTES de ler o mapa histórico: falha fechada sem leitor (503, sem
  // chamar o repositório), depois localização + predicado canônico; o que não alcança responde o mesmo 404.
  private async assertLegacyProcessReachable(actor: AuthenticatedActor, processId: string): Promise<void> {
    const reader = this.requireM02Reader();
    const scope = await this.resolveProcessScope(actor);
    const location = LEGACY_PROCESS_UUID.test(processId) ? await reader.findProcessLocation(actor.tenantId, processId) : null;
    if (!location || !canReachLegacyProcess(scope, location)) throw legacyArchiveNotFound();
  }

  private async resolveProcessScope(actor: AuthenticatedActor): Promise<LegacyArchiveProcessScope> {
    if (!this.accessScopes) throw legacyArchiveScopeUnavailable();
    const scope = await resolveEffectiveActorAccessScope(this.accessScopes, actor);
    return {
      organizationWide: scope.organizationWide,
      branchIds: [...scope.branchIds],
      yardIds: [...scope.yardIds],
      authorityIds: [...scope.authorityIds],
    };
  }

  private requireM02Reader(): LegacyM02ProcessReadRepository {
    if (!this.m02Reader) throw legacyM02ReaderUnavailable();
    return this.m02Reader;
  }

  private assertFinancialAccess(actor: AuthenticatedActor, filters: LegacyArchiveFilters): void {
    if (FINANCIAL_LEGACY_SOURCES.includes(filters.sourceTable) && !actor.permissions.includes("legacy_archive:read_financial")) {
      throw new LegacyArchiveError(403, "FORBIDDEN", "financial_permission_required", "Acesso não permitido.");
    }
  }

  private assertAccessLogPermission(actor: AuthenticatedActor): void {
    if (!actor.permissions.includes("legacy_archive:read_access_log")) throw new LegacyArchiveError(403, "FORBIDDEN", "access_log_permission_required", "Acesso não permitido.");
  }

  private requirePeopleRepository(): LegacyArchivePeopleRepository {
    if (!this.peopleRepository) {
      throw new LegacyArchiveError(503, "LEGACY_ARCHIVE_UNAVAILABLE", "people_reader_unavailable", "Acervo temporariamente indisponível.");
    }
    return this.peopleRepository;
  }

  private assertExportPermission(actor: AuthenticatedActor): void {
    if (!actor.permissions.includes("legacy_archive:export")) throw new LegacyArchiveError(403, "FORBIDDEN", "export_permission_required", "Acesso não permitido.");
  }

  private recordRejectedExport(
    actor: AuthenticatedActor,
    filters: LegacyArchiveFilters,
    recordCount: number,
    outcome: "denied" | "expired" | "failed",
    approvalId?: string,
  ): Promise<void> {
    return this.repository.recordExportOutcome(actor.tenantId, {
      actorUserId: actor.userId,
      approvalId,
      outcome,
      metadata: legacyArchiveAuditMetadata(filters, recordCount, outcome),
    });
  }
}

// Q-08B-1 = A — vê o destino de cada usuário antigo quem tem a mesma interseção do `GET /users`: a leitura do
// acervo de pessoas (o portão da rota já exige `legacy_archive:read`) E `users.read`. Concessão individual vale:
// é o conjunto efetivo de permissões do ator.
function canSeeMigrationDestination(actor: AuthenticatedActor): boolean {
  return actor.permissions.includes("users.read") && actor.permissions.includes("legacy_archive:read_people") &&
    actor.permissions.includes("legacy_archive:read");
}

export function isVerifiedAttachment(attachment: HistoricalAttachment): boolean {
  return attachment.status === "stored" && attachment.integrity_verified_at !== null && attachment.content_check_approved_at !== null;
}

export type LegacyArchiveStorageReader = (provider: "local" | "s3", storageKey: string) => Promise<ChecklistStorageObject>;

const readStorageObject: LegacyArchiveStorageReader = (provider, storageKey) =>
  createChecklistStorageProviderByName(provider).getObject({ storageKey });

/** Bytes de uma peça já conferida: chave dentro da organização, tamanho e marca iguais aos gravados. */
export async function readVerifiedAttachmentFile(
  tenantId: string,
  attachment: HistoricalAttachment,
  getStorageObject: LegacyArchiveStorageReader = readStorageObject,
): Promise<Buffer> {
  const provider = attachment.storage_provider === "local" || attachment.storage_provider === "s3" ? attachment.storage_provider : null;
  if (!provider || !attachment.storage_key || !attachment.checksum_sha256 || attachment.size_bytes === null) throw legacyArchiveNotFound();
  assertStorageKeyWithinTenant({ provider, storageKey: attachment.storage_key, tenantId }, legacyArchiveNotFound);
  try {
    const object = await getStorageObject(provider, attachment.storage_key);
    return await readAndVerifyLegacyMediaObject({
      body: object.body,
      expectedChecksumSha256: attachment.checksum_sha256,
      expectedSizeBytes: Number(attachment.size_bytes),
    });
  } catch (error) {
    if (error instanceof LegacyArchiveError) throw error;
    if (error instanceof LegacyMediaVerificationError) throw legacyArchiveNotFound();
    throw new LegacyArchiveError(503, "LEGACY_ARCHIVE_STORAGE_UNAVAILABLE", "storage_unavailable", "Arquivo temporariamente indisponível.");
  }
}

export type LegacyArchiveFile = { readonly body: Buffer | Readable; readonly fileName: string; readonly sizeBytes?: number };
export type LegacyArchiveExport = { readonly records: readonly LegacyArchiveRecordDto[]; readonly approvalId: string | null };

export class LegacyArchiveError extends Error {
  constructor(readonly statusCode: number, readonly code: string, readonly reason: string, message: string) {
    super(message);
    this.name = "LegacyArchiveError";
  }
}

export function legacyArchiveNotFound(): LegacyArchiveError {
  return new LegacyArchiveError(404, "LEGACY_ARCHIVE_NOT_FOUND", "not_found", "Registro não encontrado.");
}

function legacyM02ReaderUnavailable(): LegacyArchiveError {
  return new LegacyArchiveError(503, "LEGACY_ARCHIVE_UNAVAILABLE", "m02_reader_unavailable", "Acervo temporariamente indisponível.");
}

export function legacyArchiveScopeUnavailable(): LegacyArchiveError {
  return new LegacyArchiveError(503, "LEGACY_ARCHIVE_UNAVAILABLE", "scope_reader_unavailable", "Acervo temporariamente indisponível.");
}

// B-LEG-M02-15c — o MESMO critério da rota de runs do processo (reuso de `yardProcessInScope`, falha
// fechada): organização inteira alcança tudo; senão, filial/UOP, pátio ou órgão do processo tem de estar no
// recorte resolvido do ator. `authorityIds` opcionais só para compatibilidade com o escopo de registro.
export function canReachLegacyProcess(
  scope: LegacyArchiveRecordScope & { readonly authorityIds?: readonly string[] },
  location: YardProcessLocation,
): boolean {
  return scope.organizationWide || yardProcessInScope(location, {
    branchIds: [...scope.branchIds],
    yardIds: [...scope.yardIds],
    authorityIds: [...(scope.authorityIds ?? [])],
  });
}

function exportApprovalRequired(): LegacyArchiveError {
  return new LegacyArchiveError(403, "LEGACY_ARCHIVE_EXPORT_APPROVAL_REQUIRED", "approval_required", "A exportação precisa de aprovação válida.");
}

// Import dinâmico: os repositórios carregam `database/prisma.js`, e o app precisa montar sem DATABASE_URL.
export async function createLegacyArchiveService(client: PrismaClient): Promise<LegacyArchiveService> {
  const [{ PrismaLegacyArchiveReadRepository }, { PrismaLegacyArchivePeopleRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("./legacy-archive-prisma.repository.js"),
    import("./legacy-archive-people-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  const repository = new PrismaLegacyArchiveReadRepository(client);
  return new LegacyArchiveService(
    repository,
    createDefaultApprovalService,
    undefined,
    new PrismaLegacyArchivePeopleRepository(client),
    new RlsUserAccessScopeRepository(client),
    // B-LEG-M02-15c — o repositório Prisma do acervo serve de leitor do histórico do processo (m02Reader).
    repository,
  );
}

let defaultService: LegacyArchiveService | undefined;
export async function createDefaultLegacyArchiveService(): Promise<LegacyArchiveService> {
  const { prisma } = await import("../../database/prisma.js");
  return defaultService ??= await createLegacyArchiveService(prisma);
}

function hasReason(error: unknown, reason: string): boolean {
  return typeof error === "object" && error !== null && "reason" in error && (error as { reason?: unknown }).reason === reason;
}
