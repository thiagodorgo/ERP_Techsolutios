import type { HistoricalAttachment, HistoricalRecord } from "@prisma/client";

import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { InMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import type { LegacyArchivePeopleRepository, LegacyPeopleSourceTable, LegacyPeopleSummaryOptions } from "../src/modules/legacy-archive/legacy-archive-people-prisma.repository.js";
import {
  legacyUserSituation,
  sortSourceCounts,
  type LegacyPeopleContext,
  type LegacyPeopleContextOptions,
  type LegacyPeopleFilter,
  type LegacyPeopleSummaryCounts,
} from "../src/modules/legacy-archive/legacy-archive-people.js";
import type { LegacyArchiveReadRepository, LegacyExportApprovalRecord } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import type { LegacyArchiveSourceTable } from "../src/modules/legacy-archive/legacy-archive.types.js";
import type { LegacyArchiveFilters, LegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";

export const TENANT_A = "10000000-0000-4000-8000-000000000001";
export const TENANT_B = "10000000-0000-4000-8000-000000000002";
export const USER_FINANCE = "20000000-0000-4000-8000-000000000001";
export const USER_ADMIN = "20000000-0000-4000-8000-000000000002";

export function historicalRecord(overrides: Partial<HistoricalRecord> = {}): HistoricalRecord {
  return {
    id: "30000000-0000-4000-8000-000000000001",
    tenant_id: TENANT_A,
    branch_id: null,
    source_system: "patio_legacy",
    source_table: "status_veiculos",
    source_key: "opaque-1",
    record_class: "historical",
    period_state: "closed",
    business_date: new Date("2025-01-01T12:00:00.000Z"),
    payload: { sv_id: 1, sv_descricao: "Situação sintética", sv_empresa: 1, sv_apagado: 0 },
    payload_schema_version: "status_veiculos@1",
    content_ref: null,
    integrity_sha256: null,
    import_batch_id: null,
    imported_at: new Date("2026-01-01T12:00:00.000Z"),
    created_by: null,
    updated_by: null,
    created_at: new Date("2026-01-01T12:00:00.000Z"),
    updated_at: new Date("2026-01-01T12:00:00.000Z"),
    ...overrides,
  };
}

export function historicalAttachment(overrides: Partial<HistoricalAttachment> = {}): HistoricalAttachment {
  return {
    id: "40000000-0000-4000-8000-000000000001",
    tenant_id: TENANT_A,
    historical_record_id: null,
    process_id: null,
    source_system: "patio_legacy",
    source_key: "foto-sintetica",
    piece_role: "1",
    variant: null,
    stage: null,
    position: null,
    content_type: null,
    retention_class: null,
    retention_policy_key: null,
    retention_expires_at: null,
    source_table: "fotos",
    source_column: "ft_foto1",
    kind: "photo",
    storage_provider: null,
    storage_key: null,
    checksum_sha256: null,
    size_bytes: null,
    status: "missing",
    manifest_ref: null,
    import_batch_id: null,
    created_by: null,
    updated_by: null,
    created_at: new Date("2026-01-01T12:00:00.000Z"),
    updated_at: new Date("2026-01-01T12:00:00.000Z"),
    integrity_verified_at: null,
    content_check_approved_at: null,
    ...overrides,
  };
}

export class FakeLegacyArchiveRepository implements LegacyArchiveReadRepository {
  records: HistoricalRecord[] = [historicalRecord()];
  attachments: HistoricalAttachment[] = [];
  approval: LegacyExportApprovalRecord | null = null;
  consumed = false;
  exports: Array<{ tenantId: string; approvalId: string; actorUserId: string; metadata: unknown }> = [];
  calls: string[] = [];
  lastListInput: LegacyArchiveListInput | undefined;

  async list(tenantId: string, input: LegacyArchiveListInput) {
    this.calls.push(`list:${tenantId}`);
    this.lastListInput = input;
    const all = this.filtered(tenantId, input);
    const visible = all.slice(0, input.limit + 1);
    return { records: visible.slice(0, input.limit), hasMore: visible.length > input.limit, total: all.length };
  }
  async countBySource(tenantId: string, sources: readonly LegacyArchiveSourceTable[]) {
    this.calls.push(`countBySource:${tenantId}`);
    return sortSourceCounts(sources.map((key) => ({
      key,
      total: this.records.filter((record) => record.tenant_id === tenantId && record.source_table === key).length,
    })));
  }
  async listAll(tenantId: string, filters: LegacyArchiveFilters) {
    this.calls.push(`listAll:${tenantId}`);
    return this.filtered(tenantId, filters);
  }
  async findById(tenantId: string, recordId: string, sourceTable?: LegacyArchiveFilters["sourceTable"]) {
    this.calls.push(`find:${tenantId}`);
    return this.records.find((record) => record.tenant_id === tenantId && record.id === recordId && (sourceTable === undefined || record.source_table === sourceTable)) ?? null;
  }
  async mediaCounters(): Promise<never> {
    throw new Error("mediaCounters não configurado para esta fixture");
  }
  async listAttachments(tenantId: string, recordId: string) {
    return this.attachments.filter((item) => item.tenant_id === tenantId && item.historical_record_id === recordId);
  }
  async findAttachment(tenantId: string, recordId: string, attachmentId: string) {
    return this.attachments.find((item) => item.tenant_id === tenantId && item.historical_record_id === recordId && item.id === attachmentId) ?? null;
  }
  async findApproval(tenantId: string, approvalId: string) {
    return this.approval?.id === approvalId ? this.approval : null;
  }
  async exportWasConsumed() { return this.consumed; }
  async recordExport(tenantId: string, input: { approvalId: string; actorUserId: string; metadata: unknown }) {
    if (this.consumed) throw new Error("already consumed");
    this.consumed = true;
    this.exports.push({ tenantId, ...input });
  }
  async recordExportOutcome(tenantId: string, input: { approvalId?: string; actorUserId: string; outcome: "empty" | "denied" | "expired" | "failed"; metadata: unknown }) {
    this.exports.push({ tenantId, approvalId: input.approvalId ?? "", ...input });
  }
  private filtered(tenantId: string, filters: LegacyArchiveFilters | LegacyArchiveListInput) {
    const ids = "recordIds" in filters && filters.recordIds ? new Set(filters.recordIds) : undefined;
    return this.records.filter((record) => record.tenant_id === tenantId && record.source_table === filters.sourceTable &&
      (!ids || ids.has(record.id)));
  }
}

export function memoryApprovalService(): ApprovalService {
  return new ApprovalService(new InMemoryApprovalRepository());
}

// B-LEG-M11-08b-0 — leitor de pessoas em memória, para os testes de rota. A prova do SQL é a do banco (-db).
export class FakeLegacyArchivePeopleRepository implements LegacyArchivePeopleRepository {
  calls: string[] = [];
  constructor(private readonly archive: FakeLegacyArchiveRepository) {}

  async matchingRecordIds(tenantId: string, sourceTable: LegacyPeopleSourceTable, filter: LegacyPeopleFilter) {
    this.calls.push(`match:${tenantId}:${sourceTable}`);
    return this.archive.records
      .filter((record) => record.tenant_id === tenantId && record.source_table === sourceTable)
      .filter((record) => {
        const payload = record.payload as Record<string, unknown>;
        if (filter.situation === "inativo_ou_apagado") {
          const situation = legacyUserSituation(payload);
          if (situation !== "inativo" && situation !== "apagado") return false;
        } else if (filter.situation && legacyUserSituation(payload) !== filter.situation) return false;
        if (filter.profileCompany !== undefined && (String(payload.us_empresa) !== filter.profileCompany || String(payload.us_nivel) !== filter.profileLevel)) return false;
        if (filter.q !== undefined) {
          const fields = sourceTable === "usuarios" ? ["us_nome", "us_email", "us_cod"] : ["pe_descricao", "pe_id"];
          if (!fields.some((field) => String(payload[field] ?? "").toLowerCase().includes(filter.q!.toLowerCase()))) return false;
        }
        return true;
      })
      .map((record) => record.id);
  }

  async peopleSummary(tenantId: string, options: LegacyPeopleSummaryOptions): Promise<LegacyPeopleSummaryCounts> {
    this.calls.push(`summary:${tenantId}`);
    const users = this.archive.records.filter((record) => record.tenant_id === tenantId && record.source_table === "usuarios");
    const bySituation = { ativo: 0, inativo: 0, apagado: 0, oculto: 0 };
    for (const record of users) bySituation[legacyUserSituation(record.payload as Record<string, unknown>)] += 1;
    return {
      users: {
        total: users.length,
        test: users.filter((record) => record.record_class === "test").length,
        bySituation,
        lastImportedAt: users.length ? new Date(Math.max(...users.map((record) => record.imported_at.getTime()))).toISOString() : null,
      },
      profiles: { total: this.archive.records.filter((record) => record.tenant_id === tenantId && record.source_table === "perfil").length },
      byProfile: [],
      ...(options.includeDestination ? { destination: {
        awaiting_invitation: 0, blocked_historical: 0, identity_pending: 0, permission_pending: 0, scope_pending: 0, authority_review: 0,
        without_decision: users.length,
      } } : {}),
      ...(options.includeAccessByMonth ? { accessByMonth: [] } : {}),
    };
  }

  async contextFor(tenantId: string, records: readonly HistoricalRecord[], options: LegacyPeopleContextOptions) {
    const result = new Map<string, LegacyPeopleContext>();
    for (const record of records) {
      if (record.tenant_id !== tenantId || record.source_table !== "usuarios") continue;
      result.set(record.id, {
        situation: legacyUserSituation(record.payload as Record<string, unknown>),
        profileName: null,
        lotation: { yard: null, sector: null, uop: null, delegacia: null },
        ...(options.includeMigration ? { migration: null } : {}),
        ...(options.includeLastAccess ? { lastAccessOn: null } : {}),
      });
    }
    return result;
  }
}
