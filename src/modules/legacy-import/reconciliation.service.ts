import type { LegacyReconciliationResult } from "@prisma/client";
import { createHash } from "node:crypto";

import { canAccessScopedResource, resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { carriedPartsOf } from "./carried-parts.js";
import { m04RetentionReasons } from "./importers/m04.js";
import type { CutoverIdentity, CutoverOrigins, CutoverReconciliationCounts } from "./cutover-origins.js";
import { legacyReconciliationIntegrity, reconcileLegacySnapshot, reconcileM04Report, type M04ReconciliationSnapshot } from "./reconciliation.engine.js";
import { getLegacyReconciliationDimensions, readMeasuredVersion, type LegacyBatchReconciliationRows, type LegacyReconciliationRepository } from "./reconciliation.repository.js";
import { LEGACY_COMBINED_RECONCILIATION_VERSIONS, LEGACY_RECONCILIATION_M04_VERSION, provesM10Comparison, M10_PARITY_REPORT_VERSION, type LegacyReconciliationSnapshot, type LegacyReconciliationVersion } from "./reconciliation.types.js";

const LEGACY_BATCH_ISSUE_REPORT_VERSION = "legacy_import_issues@1";

function dimensionsForVersion(version: string): readonly string[] | undefined {
  return version === M10_PARITY_REPORT_VERSION
    ? ["map_integrity", "field_parity"]
    : getLegacyReconciliationDimensions(version);
}

export class LegacyReconciliationService {
  constructor(
    private readonly repository: LegacyReconciliationRepository,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  async generate(tenantId: string, actorUserId: string | null, snapshot: LegacyReconciliationSnapshot) {
    return (await this.record(tenantId, actorUserId, snapshot)).report;
  }

  /** Mede e grava. Devolve também o retrato medido, com a comparação dos endereços que entrou no relatório. */
  async record(tenantId: string, actorUserId: string | null, snapshot: LegacyReconciliationSnapshot) {
    const measured = await this.measure(tenantId, snapshot);
    await this.repository.save(tenantId, actorUserId, measured.report);
    return measured;
  }

  /** O mesmo relatório de `record`, sem gravar. */
  async measure(tenantId: string, snapshot: LegacyReconciliationSnapshot) {
    const geography = snapshot.reportVersion === undefined && snapshot.geographicProjection
      ? await this.repository.geographicComparisons?.(tenantId, snapshot.batchId, snapshot.geographicProjection)
      : snapshot.geography;
    const input = geography === undefined ? snapshot : { ...snapshot, geography };
    return { report: await this.withCarriedParts(tenantId, input), snapshot: input };
  }

  /** Acrescenta ao relatório o que a volta depois de abrir precisa para reler mídia, endereços e linhas de teste. */
  private async withCarriedParts(tenantId: string, snapshot: LegacyReconciliationSnapshot) {
    const parts = carriedPartsOf(snapshot);
    const carried = parts.length ? await this.repository.carriedParts?.(tenantId, snapshot.batchId, parts) : undefined;
    if (!carried) return reconcileLegacySnapshot(snapshot);
    // Lote já conciliado por uma versão que não guardava o resumo: repetir a carga devolve o mesmo relatório.
    const { carried: _given, ...plain } = snapshot;
    const earlier = reconcileLegacySnapshot(plain);
    const saved = await this.repository.list(tenantId, snapshot.batchId);
    return saved.some(({ report_version, integrity_sha256 }) => report_version === earlier.version && integrity_sha256 === earlier.integritySha256)
      ? earlier : reconcileLegacySnapshot({ ...snapshot, carried });
  }

  /** As duas leituras de evidência vêm do processo interno de conferência do lote. */
  async generateM04(tenantId: string, actorUserId: string | null, batchId: string, snapshot: M04ReconciliationSnapshot) {
    const report = { ...reconcileM04Report(snapshot), batchId };
    await this.repository.save(tenantId, actorUserId, report);
    return report;
  }

  async confirmVersions(tenantId: string, batchId: string, expected: readonly LegacyReconciliationVersion[]): Promise<void> {
    const rows = await this.repository.list(tenantId, batchId);
    for (const version of expected) {
      const group = rows.filter(row => row.report_version === version);
      if (!group.length) throw new Error("legacy_import_reconciliation_incomplete");
      readReport(group);
    }
  }

  async get(actor: AuthenticatedActor, batchId: string, requestedVersion?: unknown) {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_reconciliation");
    if (!isUuid(batchId)) throw new LegacyReconciliationHttpError(400, "batch_id_invalid");
    if (!this.accessScopes) throw new LegacyReconciliationHttpError(503, "scope_reader_unavailable");
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, {})) throw new LegacyReconciliationHttpError(404, "reconciliation_not_found");
    const issueReportOnly = requestedVersion === LEGACY_BATCH_ISSUE_REPORT_VERSION;
    if (requestedVersion !== undefined && !issueReportOnly &&
        (typeof requestedVersion !== "string" || !dimensionsForVersion(requestedVersion))) {
      throw new LegacyReconciliationHttpError(400, "invalid_report_version");
    }

    const batchReports = requestedVersion === undefined
      ? await this.repository.readBatchReports?.(actor.tenantId, batchId) : undefined;
    const rows = batchReports?.rows ?? await this.repository.list(actor.tenantId, batchId);
    const groups = new Map<string, LegacyReconciliationResult[]>();
    for (const row of rows) {
      // Este relatório é o da carga; a remedição da volta aparece no acompanhamento da volta.
      if (readMeasuredVersion(row.report_version).measurement > 0) continue;
      if (requestedVersion !== undefined && row.report_version !== requestedVersion) continue;
      const group = groups.get(row.report_version);
      if (group) group.push(row);
      else groups.set(row.report_version, [row]);
    }

    const canReadFinancial = actor.permissions.includes("legacy_archive:read_financial");
    const reports = [...groups.keys()].sort().map((version) => {
      const report = readReport(groups.get(version)!);
      const money = report.dimensions.money;
      const data = money && typeof money === "object" && !Array.isArray(money) && money.data;
      const hasM03 = data && typeof data === "object" && !Array.isArray(data) && Object.hasOwn(data, "m03");
      const financial = hasM03 || version === LEGACY_RECONCILIATION_M04_VERSION;
      return financial && !canReadFinancial ? { ...report, dimensions: {} } : report;
    });
    const expected = batchReports?.expectedVersions;
    const incomplete = expected !== undefined && (!Array.isArray(expected) || expected.length === 0 ||
      new Set(expected).size !== expected.length || !expected.every(version => groups.has(version)));
    const primary = reports[0];
    if (!primary && requestedVersion !== undefined && !issueReportOnly) {
      throw new LegacyReconciliationHttpError(404, "reconciliation_not_found");
    }
    const issueReport = await this.repository.batchIssueReport?.(actor.tenantId, batchId);
    const m05 = inspectM05PayoutSummary(await this.repository.payoutSummary?.(actor.tenantId, batchId));
    const m05Blocked = m05.blocked || m05.unrecognizedVersion;
    const m05Fields = {
      ...(m05.summary ? { m05PayoutSummary: m05.summary } : {}),
      ...(m05.unrecognizedVersion ? { m05PayoutSummaryBlockReason: "resumo de versão não reconhecida" } : {}),
    };
    if (!primary) {
      if (!issueReport) throw new LegacyReconciliationHttpError(404, "reconciliation_not_found");
      const { complete, updatedAt, summary } = issueReport;
      const status = complete && !incomplete && !m05Blocked && !summary.openBlocking ? "ready" : "blocked";
      return {
        batchId,
        version: LEGACY_BATCH_ISSUE_REPORT_VERSION,
        status,
        integritySha256: createHash("sha256").update(JSON.stringify([batchId, status, summary])).digest("hex"),
        generatedAt: updatedAt.toISOString(),
        dimensions: {},
        issueSummary: summary,
        ...m05Fields,
      };
    }
    const status = reports.length === 1 ? primary.status : reports.every(({ status }) => status === "ready" || status === "ok") ? "ready" : "blocked";
    // O formato de um relatório segue disponível para a consulta por versão e para lotes com uma só versão.
    return {
      batchId,
      ...primary,
      status: incomplete || m05Blocked || issueReport?.summary.openBlocking ? "blocked" : status,
      ...(issueReport ? { issueSummary: issueReport.summary } : {}),
      ...(reports.length > 1 ? { reports } : {}),
      ...m05Fields,
    };
  }
}

export function inspectM05PayoutSummary(value: unknown) {
  if (value === undefined) return { summary: undefined, blocked: false };
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { summary: undefined, blocked: true, unrecognizedVersion: true };
  }
  const source = value as Record<string, unknown>;
  const version = Object.hasOwn(source, "version") ? source.version : undefined;
  if (version !== 1) {
    const declaredFutureVersion = typeof version === "number" && Number.isSafeInteger(version) && version > 1;
    // A carga mantém a regra de compatibilidade para projeções que não solicitam M05.
    return { summary: undefined, blocked: !declaredFutureVersion, unrecognizedVersion: true };
  }
  const summary = projectPayoutSummary(source);
  return { summary, blocked: !summary || summary.rowsRead !== summary.rowsArchived };
}

function projectPayoutSummary(source: Record<string, unknown>) {
  const issues = source.issuesByCode;
  if (!issues || typeof issues !== "object" || Array.isArray(issues)) return undefined;
  const counts = issues as Record<string, unknown>;
  const keys = ["M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06"] as const;
  const valid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!valid(source.rowsRead) || !valid(source.rowsArchived) || !valid(source.draftsCreated) || !keys.every((key) => valid(counts[key]))) return undefined;
  return {
    version: 1 as const,
    rowsRead: source.rowsRead,
    rowsArchived: source.rowsArchived,
    draftsCreated: source.draftsCreated,
    issuesByCode: Object.fromEntries(keys.map((key) => [key, counts[key] as number])),
  };
}

function readReport(group: readonly LegacyReconciliationResult[]) {
  const first = group[0]!;
  const dimensions = dimensionsForVersion(first.report_version);
  if (!dimensions || group.length !== dimensions.length || new Set(group.map((row) => row.dimension)).size !== dimensions.length ||
      group.some((row) => !dimensions.includes(row.dimension) || row.integrity_sha256 !== first.integrity_sha256)) {
    throw new LegacyReconciliationHttpError(409, "reconciliation_integrity_mismatch");
  }
  const m10Statuses = first.report_version === M10_PARITY_REPORT_VERSION ? Object.fromEntries(group.map((row) => {
    const content = row.result;
    const savedStatus = content && typeof content === "object" && !Array.isArray(content) ? content.status : undefined;
    if (row.status === "blocked") return [row.dimension, savedStatus === "nothing_compared" ? savedStatus : "blocked"];
    if (savedStatus === "blocked") return [row.dimension, "blocked"];
    return [row.dimension, savedStatus === "ok" && provesM10Comparison(content) ? "ok" : "nothing_compared"];
  })) : undefined;
  const m10Values = m10Statuses ? Object.values(m10Statuses) : [];
  const m10Status = m10Values.includes("blocked") ? "blocked" : m10Values.includes("nothing_compared") ? "nothing_compared" : "ok";
  const parity = group.find(({ dimension }) => dimension === "parity")?.result;
  const data = parity && typeof parity === "object" && !Array.isArray(parity) ? parity.data : undefined;
  const retained = data && typeof data === "object" && !Array.isArray(data) ? data.retentions : undefined;
  const retentions = first.report_version === LEGACY_RECONCILIATION_M04_VERSION && Array.isArray(retained)
    ? retained.flatMap((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return [];
      const { reason, count } = row;
      return typeof reason === "string" && m04RetentionReasons(`m04_${reason}`)[0] === reason
        && typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? [{ reason, count }] : [];
    }) : [];
  return {
    version: first.report_version,
    status: m10Statuses ? m10Status : group.every((row) => row.status === "ready" || row.status === "ok") ? "ready" : "blocked",
    ...(m10Statuses ? { dimensionStatuses: m10Statuses } : {}),
    ...(retentions.length ? { retentions } : {}),
    integritySha256: first.integrity_sha256,
    generatedAt: group.reduce((latest, row) => row.updated_at > latest ? row.updated_at : latest, first.updated_at).toISOString(),
    dimensions: Object.fromEntries(group.map((row) => [row.dimension, row.result])),
  };
}

export function readCombinedCutoverReconciliation(
  batch: LegacyBatchReconciliationRows | undefined, identity: CutoverIdentity, batchId: string,
): CutoverOrigins["combinedReconciliation"] {
  if (batch?.expectedVersions === undefined) return;
  const expected = batch.expectedVersions;
  const versions = LEGACY_COMBINED_RECONCILIATION_VERSIONS;
  if (!batch.complete || !Array.isArray(expected) || expected.length !== versions.length ||
      !versions.every(version => expected.includes(version))) return { identity, content: null };
  const [primaryVersion, m06Version] = versions;
  const primary = readCutoverCounts(batch.rows, batchId, primaryVersion);
  const m06 = readCutoverCounts(batch.rows, batchId, m06Version);
  return { identity, content: primary && m06 ? { primary, m06 } : null };
}

function readCutoverCounts(
  rows: readonly LegacyReconciliationResult[], batchId: string, version: LegacyReconciliationVersion,
): CutoverReconciliationCounts | undefined {
  const group = rows.filter(row => row.report_version === version);
  if (!group.length) return;
  const { status, integritySha256, dimensions } = readReport(group);
  if (status !== "ready") return;
  const payloads: Record<string, unknown> = Object.fromEntries(Object.entries(dimensions).map(([dimension, payload]) => {
    const data = payload && typeof payload === "object" && !Array.isArray(payload) && payload.data;
    return [dimension, data];
  }));
  const unsigned = { version, batchId, status, ...payloads, blockers: [] };
  if (legacyReconciliationIntegrity(unsigned) !== integritySha256) return;
  const counts = payloads.counts as CutoverReconciliationCounts["counts"];
  if (!counts?.tables?.length) return;
  return { integritySha256, counts };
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
