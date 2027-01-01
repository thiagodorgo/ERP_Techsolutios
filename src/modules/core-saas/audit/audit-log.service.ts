import { randomUUID } from "node:crypto";

import { publishDomainEvent } from "../../../infra/events/domain-event.publisher.js";
import type { AuditLogRepository } from "../repositories/audit-log.repository.js";
import { buildAuditMetadata, normalizeOptionalString, severityForOutcome } from "./audit-log.metadata.js";
import type { EnterpriseAuditLogInput, EnterpriseAuditLogRecord } from "./audit-log.types.js";

export { buildAuditMetadata, sanitizeAuditMetadata } from "./audit-log.metadata.js";

export type AuditLogRecordLike = Awaited<ReturnType<AuditLogRepository["create"]>>;
export type AuditLogWriter = {
  create(data: Parameters<AuditLogRepository["create"]>[0]): Promise<AuditLogRecordLike>;
};

export type EnterpriseAuditLogServiceOptions = {
  readonly publishEvent?: boolean;
  readonly publishDomainEvent?: typeof publishDomainEvent;
  readonly logger?: Pick<Console, "warn">;
};

export class EnterpriseAuditLogService {
  constructor(
    private readonly auditLogs: AuditLogWriter,
    private readonly options: EnterpriseAuditLogServiceOptions = {},
  ) {}

  async record(input: EnterpriseAuditLogInput): Promise<EnterpriseAuditLogRecord> {
    const correlationId = normalizeOptionalString(input.correlationId) ?? randomUUID();
    const outcome = input.outcome ?? "success";
    const severity = input.severity ?? severityForOutcome(outcome);
    const metadata = buildAuditMetadata(input, correlationId, outcome, severity);
    const record = await this.auditLogs.create({
      tenant_id: input.tenantId,
      actor_user_id: input.actorId ?? null,
      action: input.action,
      entity: input.resourceType,
      entity_id: input.resourceId ?? null,
      metadata,
    });
    const auditRecord = {
      id: record.id,
      tenantId: record.tenant_id,
      actorId: record.actor_user_id,
      action: record.action,
      resourceType: record.entity,
      resourceId: record.entity_id,
      outcome,
      severity,
      correlationId,
      createdAt: record.created_at,
    };

    if (this.options.publishEvent ?? true) {
      await publishAuditLogCreated(auditRecord, this.options);
    }

    return auditRecord;
  }
}

export async function publishAuditLogCreated(
  audit: EnterpriseAuditLogRecord,
  options: Pick<EnterpriseAuditLogServiceOptions, "publishDomainEvent" | "logger"> = {},
): Promise<void> {
  const publish = options.publishDomainEvent ?? publishDomainEvent;
  await publish("audit_log.created", {
    auditLogId: audit.id,
    action: audit.action,
    resourceType: audit.resourceType,
    resourceId: audit.resourceId,
    outcome: audit.outcome,
    severity: audit.severity,
  }, {
    tenantId: audit.tenantId,
    actorId: audit.actorId ?? undefined,
    correlationId: audit.correlationId,
  }, { logger: options.logger });
}
