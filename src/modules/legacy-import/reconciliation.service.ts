import { canAccessScopedResource, resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import type { LegacyReconciliationRepository } from "./reconciliation.repository.js";
import type { LegacyReconciliationSnapshot } from "./reconciliation.types.js";

export class LegacyReconciliationService {
  constructor(
    private readonly repository: LegacyReconciliationRepository,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  async generate(tenantId: string, actorUserId: string | null, snapshot: LegacyReconciliationSnapshot) {
    const geography = snapshot.geographicProjection
      ? await this.repository.geographicComparisons?.(tenantId, snapshot.batchId, snapshot.geographicProjection)
      : snapshot.geography;
    const report = reconcileLegacySnapshot(geography === undefined ? snapshot : { ...snapshot, geography });
    await this.repository.save(tenantId, actorUserId, report);
    return report;
  }

  async get(actor: AuthenticatedActor, batchId: string) {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_reconciliation");
    if (!isUuid(batchId)) throw new LegacyReconciliationHttpError(400, "batch_id_invalid");
    if (!this.accessScopes) throw new LegacyReconciliationHttpError(503, "scope_reader_unavailable");
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, {})) throw new LegacyReconciliationHttpError(404, "reconciliation_not_found");
    const rows = await this.repository.list(actor.tenantId, batchId);
    if (rows.length === 0) throw new LegacyReconciliationHttpError(404, "reconciliation_not_found");
    const first = rows[0]!;
    const dimensions = first.report_version === "legacy_reconciliation@1"
      ? ["counts", "money", "fiscal", "media", "parity"]
      : first.report_version === "legacy_reconciliation@2"
        ? ["counts", "money", "fiscal", "media", "parity", "geography"]
        : [];
    if (rows.length !== dimensions.length || new Set(rows.map((row) => row.dimension)).size !== dimensions.length ||
        rows.some((row) => !dimensions.includes(row.dimension) || row.report_version !== first.report_version || row.integrity_sha256 !== first.integrity_sha256)) {
      throw new LegacyReconciliationHttpError(409, "reconciliation_integrity_mismatch");
    }
    return {
      batchId,
      version: first.report_version,
      status: rows.some((row) => row.status === "blocked") ? "blocked" : "ready",
      integritySha256: first.integrity_sha256,
      generatedAt: rows.reduce((latest, row) => row.updated_at > latest ? row.updated_at : latest, first.updated_at).toISOString(),
      dimensions: Object.fromEntries(rows.map((row) => [row.dimension, row.result])),
    };
  }
}

export class LegacyReconciliationHttpError extends Error {
  readonly code = "LEGACY_RECONCILIATION_ERROR";
  constructor(readonly statusCode: number, readonly reason: string) {
    super("O relatório de reconciliação não pôde ser consultado.");
    this.name = "LegacyReconciliationHttpError";
  }
}

function requirePermission(actor: AuthenticatedActor, permission: string): void {
  if (!actor.permissions.includes(permission as never)) throw new LegacyReconciliationHttpError(403, "permission_required");
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
