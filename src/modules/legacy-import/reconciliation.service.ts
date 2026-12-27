import { canAccessScopedResource, resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import type { LegacyReconciliationRepository } from "./reconciliation.repository.js";
import { provesM10Comparison, M10_PARITY_REPORT_VERSION, type LegacyReconciliationSnapshot } from "./reconciliation.types.js";

const DIMENSIONS_BY_VERSION: Readonly<Record<string, readonly string[]>> = {
  "legacy_reconciliation@1": ["counts", "money", "fiscal", "media", "parity"],
  "legacy_reconciliation@2": ["counts", "money", "fiscal", "media", "parity", "geography"],
  [M10_PARITY_REPORT_VERSION]: ["map_integrity", "field_parity"],
};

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

  async get(actor: AuthenticatedActor, batchId: string, requestedVersion?: unknown) {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_reconciliation");
    if (!isUuid(batchId)) throw new LegacyReconciliationHttpError(400, "batch_id_invalid");
    if (!this.accessScopes) throw new LegacyReconciliationHttpError(503, "scope_reader_unavailable");
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, {})) throw new LegacyReconciliationHttpError(404, "reconciliation_not_found");
    if (requestedVersion !== undefined && !Object.hasOwn(DIMENSIONS_BY_VERSION, String(requestedVersion))) {
      throw new LegacyReconciliationHttpError(400, "invalid_report_version");
    }
    const rows = await this.repository.list(actor.tenantId, batchId);
    // A paridade M10 convive no mesmo lote; as versões da conciliação antiga continuam sem se misturar entre si.
    const legacy = rows.filter((row) => row.report_version !== M10_PARITY_REPORT_VERSION);
    const useM10 = requestedVersion === M10_PARITY_REPORT_VERSION || (requestedVersion === undefined && legacy.length === 0);
    const group = useM10 ? rows.filter((row) => row.report_version === M10_PARITY_REPORT_VERSION) : legacy;
    const first = group.find((row) => requestedVersion === undefined || row.report_version === requestedVersion);
    if (!first) throw new LegacyReconciliationHttpError(404, "reconciliation_not_found");
    const dimensions = DIMENSIONS_BY_VERSION[first.report_version] ?? [];
    if (group.length !== dimensions.length || new Set(group.map((row) => row.dimension)).size !== dimensions.length ||
        group.some((row) => !dimensions.includes(row.dimension) || row.report_version !== first.report_version || row.integrity_sha256 !== first.integrity_sha256)) {
      throw new LegacyReconciliationHttpError(409, "reconciliation_integrity_mismatch");
    }
    const m10Statuses = useM10 ? Object.fromEntries(group.map((row) => {
      const content = row.result;
      const savedStatus = content && typeof content === "object" && !Array.isArray(content) ? content.status : undefined;
      if (row.status === "blocked") return [row.dimension, savedStatus === "nothing_compared" ? savedStatus : "blocked"];
      if (savedStatus === "blocked") return [row.dimension, "blocked"];
      return [row.dimension, savedStatus === "ok" && provesM10Comparison(content) ? "ok" : "nothing_compared"];
    })) : undefined;
    const m10Values = m10Statuses ? Object.values(m10Statuses) : [];
    const m10Status = m10Values.includes("blocked") ? "blocked" : m10Values.includes("nothing_compared") ? "nothing_compared" : "ok";
    return {
      batchId,
      version: first.report_version,
      status: useM10 ? m10Status : group.some((row) => row.status === "blocked") ? "blocked" : "ready",
      ...(m10Statuses ? { dimensionStatuses: m10Statuses } : {}),
      integritySha256: first.integrity_sha256,
      generatedAt: group.reduce((latest, row) => row.updated_at > latest ? row.updated_at : latest, first.updated_at).toISOString(),
      dimensions: Object.fromEntries(group.map((row) => [row.dimension, row.result])),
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

export function requirePermission(actor: AuthenticatedActor, permission: string): void {
  if (!actor.permissions.includes(permission as never)) throw new LegacyReconciliationHttpError(403, "permission_required");
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
