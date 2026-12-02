import type { HistoricalAttachment, HistoricalRecord } from "@prisma/client";

import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { InMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import type { LegacyArchiveReadRepository, LegacyExportApprovalRecord } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import type { LegacyArchiveFilters, LegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";

export const TENANT_A = "10000000-0000-4000-8000-000000000001";
export const TENANT_B = "10000000-0000-4000-8000-000000000002";
export const USER_FINANCE = "20000000-0000-4000-8000-000000000001";
export const USER_ADMIN = "20000000-0000-4000-8000-000000000002";

export function historicalRecord(overrides: Partial<HistoricalRecord> = {}): HistoricalRecord {
  return {
    id: "30000000-0000-4000-8000-000000000001",
    tenant_id: TENANT_A,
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
    const visible = this.filtered(tenantId, input).slice(0, input.limit + 1);
    return { records: visible.slice(0, input.limit), hasMore: visible.length > input.limit };
  }
  async listAll(tenantId: string, filters: LegacyArchiveFilters) {
    this.calls.push(`listAll:${tenantId}`);
    return this.filtered(tenantId, filters);
  }
  async findById(tenantId: string, recordId: string) {
    this.calls.push(`find:${tenantId}`);
    return this.records.find((record) => record.tenant_id === tenantId && record.id === recordId) ?? null;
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
  private filtered(tenantId: string, filters: LegacyArchiveFilters) {
    return this.records.filter((record) => record.tenant_id === tenantId && record.source_table === filters.sourceTable);
  }
}

export function memoryApprovalService(): ApprovalService {
  return new ApprovalService(new InMemoryApprovalRepository());
}
