import { createHash } from "node:crypto";

import type { LegacyImportIssue } from "@prisma/client";

import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type {
  LegacyImportIssueListFilters,
  LegacyImportIssueRepository,
  ResolveLegacyImportIssueInput,
} from "./legacy-import-issues.repository.js";
import { LegacyImportIssueRepositoryError } from "./legacy-import-issues.repository.js";
import type {
  LegacyImportIssueDraft,
  LegacyImportIssueDto,
} from "./legacy-import-issues.types.js";
import type { LegacyImportCounters } from "./legacy-import.types.js";

// B-LEG-M05-05 F2a (EM-1130): a chave entra no catálogo na F3; até lá nenhum ator a tem e o portão fica fechado.
const PAYOUTS_RECONCILE_PERMISSION = "payouts:reconcile";

export type LegacyRowClassificationInput = {
  readonly sourceTable: string;
  readonly sourceKeyRef: string;
  readonly businessDateValue: unknown;
  readonly isTestRow: boolean;
  readonly isClosedWithoutExit: boolean;
  readonly isAmbiguousOpenState: boolean;
};

export type LegacyRowClassification = {
  readonly businessDate: Date | null;
  readonly recordClass: "historical" | "test";
  readonly preserveRecord: true;
  readonly issues: readonly LegacyImportIssueDraft[];
};

export class LegacyImportIssuesService {
  constructor(private readonly repository: LegacyImportIssueRepository) {}

  async list(actor: AuthenticatedActor, filters: LegacyImportIssueListFilters): Promise<readonly LegacyImportIssueDto[]> {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_holds");
    return (await this.repository.list(actor.tenantId, filters)).map(toLegacyImportIssueDto);
  }

  async resolve(
    actor: AuthenticatedActor,
    issueId: string,
    input: Omit<ResolveLegacyImportIssueInput, "actorUserId" | "canReconcilePayouts">,
  ): Promise<LegacyImportIssueDto> {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_holds");
    requirePermission(actor, "legacy_import:hold_resolve");
    if (!isUuid(issueId)) throw new LegacyImportIssueError(400, "issue_id_invalid");
    if (!input.resolutionNote.trim()) throw new LegacyImportIssueError(400, "resolution_note_required");
    try {
      const resolved = await this.repository.resolveIssue(actor.tenantId, issueId, {
        ...input,
        resolutionNote: input.resolutionNote.trim(),
        actorUserId: actor.userId,
        canReconcilePayouts: actor.permissions.includes(PAYOUTS_RECONCILE_PERMISSION as never),
      });
      return toLegacyImportIssueDto(resolved);
    } catch (error) {
      if (error instanceof LegacyImportIssueRepositoryError) {
        throw new LegacyImportIssueError(legacyImportIssueRepositoryStatus(error.reason), error.reason);
      }
      throw error;
    }
  }

  async assertBatchCanClose(tenantId: string, batchId: string): Promise<void> {
    const open = await this.repository.countOpenBlockingIssues(tenantId, batchId);
    if (open > 0) throw new LegacyImportIssueError(409, "legacy_import_blocking_issues_open");
  }
}

export function classifyLegacyImportRow(input: LegacyRowClassificationInput): LegacyRowClassification {
  const issues: LegacyImportIssueDraft[] = [];
  const parsedDate = parseBusinessDate(input.businessDateValue);
  if (input.businessDateValue !== null && input.businessDateValue !== "" && parsedDate === null) {
    issues.push(issue(input, "DATE_IMPOSSIBLE", "review", "Data inválida preservada para decisão humana."));
  }
  if (input.isTestRow) {
    issues.push(issue(input, "TEST_ROW", "info", "Linha de teste preservada e excluída dos totais."));
  }
  if (input.isClosedWithoutExit) {
    issues.push(issue(input, "NO_EXIT_DATE", "review", "Registro encerrado sem data de saída preservado para revisão."));
  }
  if (input.isAmbiguousOpenState) {
    issues.push(issue(input, "AMBIGUOUS_OPEN_STATE", "review", "Situação de abertura ambígua preservada para revisão."));
  }
  return {
    businessDate: parsedDate,
    recordClass: input.isTestRow ? "test" : "historical",
    preserveRecord: true,
    issues,
  };
}

export function legacyIssueKeyRef(sourceSystem: string, sourceTable: string, sourceKey: string): string {
  return createHash("sha256").update(`${sourceSystem}\n${sourceTable}\n${sourceKey}`, "utf8").digest("hex");
}

export function reconcileLegacyImportCounters(counters: LegacyImportCounters): { rowsRead: bigint; accounted: bigint } {
  const accounted = counters.rowsWritten + counters.rowsHeld + counters.rowsSkippedStructureOnly;
  if (counters.rowsRead !== accounted) {
    throw new LegacyImportIssueError(409, "legacy_import_rows_not_reconciled");
  }
  return { rowsRead: counters.rowsRead, accounted };
}

export function sumLegacyMoneyCents(
  rows: readonly { readonly recordClass: string; readonly cents: string | null }[],
): { readonly includedCents: string; readonly excludedTestRows: number; readonly note: string } {
  let total = 0n;
  let excluded = 0;
  for (const row of rows) {
    if (row.recordClass === "test") {
      excluded += 1;
      continue;
    }
    if (row.cents !== null) total += BigInt(row.cents);
  }
  return {
    includedCents: total.toString(),
    excludedTestRows: excluded,
    note: `${excluded} ${excluded === 1 ? "linha" : "linhas"} de teste ${excluded === 1 ? "preservada" : "preservadas"} e ${excluded === 1 ? "excluída" : "excluídas"} do total.`,
  };
}

export class LegacyImportIssueError extends Error {
  readonly code = "LEGACY_IMPORT_ISSUE_ERROR";
  constructor(readonly statusCode: number, readonly reason: string) {
    super(reason === "legacy_import_blocking_issues_open" ? "O lote possui pendência bloqueante aberta." : "A decisão da área de espera é inválida.");
    this.name = "LegacyImportIssueError";
  }
}

function issue(
  input: Pick<LegacyRowClassificationInput, "sourceTable" | "sourceKeyRef">,
  issueCode: LegacyImportIssueDraft["issueCode"],
  severity: LegacyImportIssueDraft["severity"],
  reason: string,
): LegacyImportIssueDraft {
  return { sourceTable: input.sourceTable, sourceKeyRef: input.sourceKeyRef, issueCode, severity, reason };
}

const MIN_PLAUSIBLE_BUSINESS_YEAR = 1900;
const MAX_PLAUSIBLE_BUSINESS_YEAR = 2099;

function parseBusinessDate(value: unknown): Date | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T12:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  const year = parsed.getUTCFullYear();
  if (year < MIN_PLAUSIBLE_BUSINESS_YEAR || year > MAX_PLAUSIBLE_BUSINESS_YEAR) return null;
  return parsed;
}

function requirePermission(actor: AuthenticatedActor, permission: string): void {
  if (!actor.permissions.includes(permission as never)) throw new LegacyImportIssueError(403, "permission_required");
}

function toLegacyImportIssueDto(issueRecord: LegacyImportIssue): LegacyImportIssueDto {
  return {
    id: issueRecord.id,
    importBatchId: issueRecord.import_batch_id,
    sourceTable: issueRecord.source_table,
    sourceKeyRef: issueRecord.source_key_ref,
    issueCode: issueRecord.issue_code as LegacyImportIssueDto["issueCode"],
    severity: issueRecord.severity as LegacyImportIssueDto["severity"],
    state: issueRecord.state as LegacyImportIssueDto["state"],
    reason: issueRecord.reason,
    resolutionNote: issueRecord.resolution_note,
    resolvedBy: issueRecord.resolved_by,
    resolvedAt: issueRecord.resolved_at?.toISOString() ?? null,
    createdAt: issueRecord.created_at.toISOString(),
  };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function legacyImportIssueRepositoryStatus(reason: LegacyImportIssueRepositoryError["reason"]): number {
  if (reason === "issue_not_found") return 404;
  if (reason === "payouts_reconcile_required") return 403;
  return 409;
}
