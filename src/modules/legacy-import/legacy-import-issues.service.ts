import { createHash } from "node:crypto";

import type { LegacyImportIssue, Prisma } from "@prisma/client";

import { resolveReadableBranchResourceScope, type YardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import { resolveEffectiveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { isPayoutPlatformIdentity } from "../payouts/payout-platform-identity.js";
import { LEGACY_ISSUE_POLICY, issueSeverity } from "./contracts/legacy-issue-policy.js";
import { canCompleteLegacyCriteria } from "./legacy-import-yard-completion-prisma.js";
import { LEGACY_M02_TABLE_SPECS } from "./importers/m02.js";
import type {
  LegacyImportIssueListFilters,
  LegacyImportIssueRepository,
  LegacyImportIssueScope,
  LegacyImportYardCompletionAnswers,
  LegacyImportUserCompletionAnswers,
  ResolveLegacyImportIssueInput,
} from "./legacy-import-issues.repository.js";
import { LegacyImportIssueRepositoryError } from "./legacy-import-issues.repository.js";
import type {
  LegacyImportIssueDraft,
  LegacyImportIssueDto,
  LegacyImportIssueSeverity,
} from "./legacy-import-issues.types.js";
import { M01_EXCLUDED_SIGNALS, type LegacyImportCounters } from "./legacy-import.types.js";

// B-LEG-M05-05 F3: a autorização acompanha o ator. O repositório decide pelo código da pendência na transação.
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
  constructor(
    private readonly repository: LegacyImportIssueRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly yardBranches?: YardBranchReader,
  ) {}

  async list(actor: AuthenticatedActor, filters: LegacyImportIssueListFilters): Promise<readonly LegacyImportIssueDto[]> {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_holds");
    const scope = await this.resolveScope(actor);
    return (await this.repository.list(actor.tenantId, filters, scope)).map(toLegacyImportIssueDto);
  }

  async listWithSummary(actor: AuthenticatedActor, filters: LegacyImportIssueListFilters) {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_holds");
    const scope = await this.resolveScope(actor);
    if (!scope.access.organizationWide) {
      const issues = await this.repository.list(actor.tenantId, filters, scope);
      return { data: holdView(issues, filters).data };
    }
    const includeYard = this.repository.completeYard && canCompleteLegacyCriteria(actor, scope.access, "yard");
    const includeUser = this.repository.completeUser && canCompleteLegacyCriteria(actor, scope.access, "user");
    const result = await this.repository.listWithSummary(actor.tenantId, filters, {
      ...scope,
      ...(includeYard && { includeCompletion: true }),
      ...(includeUser && { userCompletionActor: actor }),
    });
    return { ...holdView(result.data, filters), summary: result.summary };
  }

  async summary(actor: AuthenticatedActor, filters: LegacyImportIssueListFilters) {
    requirePermission(actor, "legacy_import:read");
    requirePermission(actor, "legacy_import:read_holds");
    const scope = await this.resolveScope(actor);
    return this.repository.summary(actor.tenantId, filters, scope);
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
    const scope = await this.resolveScope(actor);
    try {
      const resolved = await this.repository.resolveIssue(actor.tenantId, issueId, {
        ...input,
        resolutionNote: input.resolutionNote.trim(),
        actorUserId: actor.userId,
        canReconcilePayouts: actor.permissions.includes(PAYOUTS_RECONCILE_PERMISSION)
          && !isPayoutPlatformIdentity(actor.roles),
      }, scope);
      return toLegacyImportIssueDto(resolved);
    } catch (error) {
      if (error instanceof LegacyImportIssueRepositoryError) {
        throw new LegacyImportIssueError(legacyImportIssueRepositoryStatus(error.reason), error.reason);
      }
      throw error;
    }
  }

  async completeYard(
    actor: AuthenticatedActor,
    issueId: string,
    input: LegacyImportYardCompletionAnswers,
  ): Promise<{ readonly yardId: string }> {
    requirePermission(actor, "legacy_import:hold_resolve");
    if (!isUuid(issueId)) throw new LegacyImportIssueError(400, "issue_id_invalid");
    const scope = await this.resolveScope(actor);
    if (!canCompleteLegacyCriteria(actor, scope.access, "yard")) throw new LegacyImportIssueError(403, "legacy_import_yard_complete_forbidden");
    if (!this.repository.completeYard) throw new LegacyImportIssueError(503, "legacy_import_yard_complete_unavailable");

    const result = await this.repository.completeYard(actor, issueId, input, scope);
    // A tentativa posterior à decisão tem auditoria própria que precisa estar confirmada antes do 409.
    if (result.yardId === null) throw new LegacyImportIssueError(409, "issue_already_decided");
    return { yardId: result.yardId };
  }

  async completeUser(actor: AuthenticatedActor, issueId: string, answers: LegacyImportUserCompletionAnswers) {
    requirePermission(actor, "legacy_import:hold_resolve");
    if (!isUuid(issueId)) throw new LegacyImportIssueError(400, "issue_id_invalid");
    const scope = await this.resolveScope(actor);
    if (!canCompleteLegacyCriteria(actor, scope.access, "user")) throw new LegacyImportIssueError(403, "legacy_import_user_complete_forbidden");
    if (!this.repository.completeUser) throw new LegacyImportIssueError(503, "legacy_import_source_unavailable");
    const userId = await this.repository.completeUser(actor, issueId, answers, scope);
    if (!userId) throw new LegacyImportIssueError(409, "issue_already_decided");
    return { userId };
  }

  private async resolveScope(actor: AuthenticatedActor): Promise<LegacyImportIssueScope> {
    if (!this.accessScopes || !this.yardBranches) throw new LegacyImportIssueError(503, "scope_reader_unavailable");
    const access = await resolveEffectiveActorAccessScope(this.accessScopes, actor);
    const readable = await resolveReadableBranchResourceScope(access, this.yardBranches, actor.tenantId);
    return { access, readableBranchIds: readable.branchIds };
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

type StoredIssueReason = Pick<LegacyImportIssue, "issue_code" | "severity" | "source_table" | "reason" | "state">;
type BatchIssueReasonCount = {
  readonly code: string;
  readonly reason: string | null;
  readonly severity: LegacyImportIssueSeverity;
  count: number;
};

const issuePolicyOrigins = new Map(Object.entries(LEGACY_ISSUE_POLICY).flatMap(([origin, reasons]) =>
  Object.entries(reasons).flatMap(([reason, codes]) =>
    Object.keys(codes).map((code) => [JSON.stringify([code, reason]), origin] as const),
  ),
));
const m02TableSpecs = new Map(LEGACY_M02_TABLE_SPECS.map((spec) => [spec.name, spec]));
const m01ExcludedSignals = new Set<string>(M01_EXCLUDED_SIGNALS);
const m08BuyerReportReason = "comprador_em_branco_leilao_com_saida_no_legado";
const m08BuyerReportCode = "COMPRADOR_LEILAO_COM_SAIDA";

function normalizedStoredReason(sourceTable: string, code: string, reason: string): string {
  const spec = m02TableSpecs.get(sourceTable);
  if (spec) {
    const [column, detail] = reason.split(":");
    if (code === "DATE_IMPOSSIBLE" && column === spec.dateColumn) return "data_vistoria_invalida";
    if (code === "DATE_IMPOSSIBLE" && column === spec.timeColumn) return "hora_vistoria_invalida";
    if (code === "ORPHAN_PARENT" && column === spec.vehicleColumn) {
      if (detail === "absent") return "veiculo_ausente";
      if (detail === "ambiguous_destination") return "veiculo_em_espera";
      if (detail === "no_unique_destination") return "veiculo_inexistente";
    }
    if (code === "UNKNOWN_CODE" && column === spec.directionColumn) return "sentido_vistoria_invalido";
    if (code === "UNKNOWN_CODE" && column === spec.kmColumn) return "quilometragem_invalida";
    if (code === "UNKNOWN_CODE" && detail === "not_in_vocabulary" && column !== undefined && spec.columns.includes(column)) {
      return "item_vistoria_fora_do_vocabulario";
    }
  }
  if (sourceTable === "uf_atendida" && /^UF atendida "[\s\S]+" sem canônica no catálogo IBGE\.$/.test(reason)) {
    return "UF atendida sem canônica no catálogo IBGE.";
  }
  if (code === "AMBIGUOUS_OPEN_STATE" && sourceTable === "veiculos" && reason === "excluido_no_antigo") {
    return "excluido_com_dinheiro";
  }
  if (code === "MISSING_MEDIA" && (/^[^:]+:absent$/.test(reason) || /^[^:]+:stored_preserved:origin_absent$/.test(reason))) {
    return "arquivo_ausente";
  }
  return reason.replace(/ \([a-z][a-z0-9_]*\)$/, "");
}

export function summarizeLegacyBatchIssues(rows: readonly StoredIssueReason[], buyerAuctionExited = 0) {
  const reasons = new Map<string, BatchIssueReasonCount>();
  let openBlocking = 0;
  const add = (code: string, reason: string | null, severity: LegacyImportIssueSeverity, count = 1) => {
    const key = JSON.stringify([code, reason, severity]);
    const existing = reasons.get(key);
    if (existing) existing.count += count;
    else reasons.set(key, { code, reason, severity, count });
  };
  for (const { issue_code: code, source_table, reason, severity, state } of rows) {
    if (severity !== "blocking" && severity !== "review" && severity !== "info") {
      throw new Error("legacy_issue_severity_mismatch");
    }
    if (severity === "blocking" && state === "open") openBlocking += 1;
    let hasUnlistedReason = false;
    // O separador entre motivos gravados é ";" sem espaço. Alguns textos da política contêm "; ".
    const observations = new Set(reason.split(/;(?! )/));
    const hasExcludedMoney = code === "AMBIGUOUS_OPEN_STATE" && source_table === "veiculos" && observations.has("excluido_no_antigo");
    for (const observation of observations) {
      if (hasExcludedMoney && m01ExcludedSignals.has(observation)) continue;
      // Em lotes anteriores, M08 gravava o rótulo de recusa para o caso de revisão sem de-para informado.
      const normalized = code === "ORPHAN_PARENT" && severity === "review" && observation === "organizacao_sem_depara_aprovado"
        ? "organizacao_sem_depara_informado"
        : normalizedStoredReason(source_table, code, observation);
      const origin = issuePolicyOrigins.get(JSON.stringify([code, normalized]));
      if (!origin) {
        hasUnlistedReason = true;
        continue;
      }
      if (issueSeverity(origin, code, normalized) !== severity) {
        throw new Error("legacy_issue_severity_mismatch");
      }
      add(code, normalized, severity);
    }
    // Pendências de outros blocos mantêm o código e a gravidade. Seu texto pode conter dado de origem.
    if (hasUnlistedReason) add(code, null, severity);
  }
  if (Number.isSafeInteger(buyerAuctionExited) && buyerAuctionExited > 0) {
    add(m08BuyerReportCode, m08BuyerReportReason, "info", buyerAuctionExited);
  }
  return {
    openBlocking,
    reasons: [...reasons.values()].sort((left, right) =>
      left.code.localeCompare(right.code) || (left.reason ?? "").localeCompare(right.reason ?? "") ||
      left.severity.localeCompare(right.severity)),
  };
}

export async function readLegacyBatchIssueSummary(
  tx: Prisma.TransactionClient,
  tenantId: string,
  batchId: string,
  buyerAuctionExited?: number,
) {
  const rows = await tx.legacyImportIssue.findMany({
    where: { tenant_id: tenantId, import_batch_id: batchId },
    select: { issue_code: true, severity: true, source_table: true, reason: true, state: true },
  });
  return summarizeLegacyBatchIssues(rows, buyerAuctionExited);
}

/**
 * B-GRV-LEGADO-CONTEUDO (E1-04): união estável das razões de uma pendência, pelo delimitador canônico `;`.
 * Preserva a ordem de primeira aparição (a razão já gravada fica na frente), descarta parte vazia e não
 * repete razão. Não normaliza caixa, acento nem espaço. Sem razão nova, devolve a gravada intacta. Pura.
 */
export function mergeLegacyImportIssueReasons(existing: string, incoming: string): string {
  const existingParts = existing.split(";").filter((part) => part !== "");
  const incomingParts = incoming.split(";").filter((part) => part !== "");
  if (incomingParts.every((part) => existingParts.includes(part))) return existing;
  return [...new Set([...existingParts, ...incomingParts])].join(";");
}

export const LEGACY_IMPORT_ISSUE_REASON_AFTER_DECISION_ACTION = "legacy_import.issue.reason_after_decision";

export type LegacyImportIssueUpsertInput = {
  readonly tenantId: string;
  readonly importBatchId: string;
  readonly issue: LegacyImportIssueDraft;
  readonly actorUserId?: string | null;
  /** A mesma ficha F10d pode aparecer em mais de um recorte da organização. */
  readonly reuseOpenForOrigin?: boolean;
};

/**
 * B-GRV-LEGADO-CONTEUDO (E1-02/E1-03/E1-04): grava a pendência de uma carga do legado sem perder razão.
 * Roda dentro da transação já aberta pelo importador (sob `withTenantRls` da organização da carga).
 * - ausente: cria;
 * - aberta: incorpora a razão nova à gravada (`mergeLegacyImportIssueReasons`); sem razão nova, não escreve;
 * - já decidida (resolved/accepted/promoted): NÃO é alterada; a razão nova fica só no histórico da pendência
 *   (`audit_logs`, ação `legacy_import.issue.reason_after_decision`), para revisão — D-DONO-1812-RESPOSTAS-1045
 *   item 2. O histórico não repete a mesma razão num replay.
 * Prova de duas passagens SEQUENCIAIS: uma carga do legado por vez em cada organização
 * (D-DONO-1812-RESPOSTAS-MANHA item 12); corrida simultânea é do B-GRV-LEGADO-IDEMPOTENCIA.
 */
export async function upsertLegacyImportIssuePreservingReasons(
  tx: Prisma.TransactionClient,
  input: LegacyImportIssueUpsertInput,
): Promise<void> {
  const { tenantId, importBatchId, issue } = input;
  const actorUserId = input.actorUserId ?? null;
  const existing = await tx.legacyImportIssue.findFirst({
    where: {
      tenant_id: tenantId,
      source_table: issue.sourceTable,
      source_key_ref: issue.sourceKeyRef,
      issue_code: issue.issueCode,
      ...(input.reuseOpenForOrigin
        ? { OR: [{ state: "open" }, { import_batch_id: importBatchId }] }
        : { import_batch_id: importBatchId }),
    },
    ...(input.reuseOpenForOrigin && { orderBy: [{ created_at: "asc" }, { id: "asc" }] }),
    select: { id: true, state: true, reason: true },
  });
  if (existing === null) {
    await tx.legacyImportIssue.create({
      data: {
        tenant_id: tenantId,
        import_batch_id: importBatchId,
        source_table: issue.sourceTable,
        source_key_ref: issue.sourceKeyRef,
        issue_code: issue.issueCode,
        severity: issue.severity,
        reason: issue.reason,
        created_by: actorUserId,
        updated_by: actorUserId,
      },
    });
    return;
  }
  const merged = mergeLegacyImportIssueReasons(existing.reason, issue.reason);
  if (merged === existing.reason) return;
  const changed = await tx.legacyImportIssue.updateMany({
    where: { tenant_id: tenantId, id: existing.id, state: "open" },
    data: { reason: merged, updated_by: actorUserId },
  });
  if (changed.count === 1) return;

  // Pendência já decidida: a decisão humana fica intacta; a razão nova vai só para o histórico.
  const recorded = new Set<string>(existing.reason.split(";"));
  const previous = await tx.auditLog.findMany({
    where: {
      tenant_id: tenantId,
      entity: "legacy_import_issue",
      entity_id: existing.id,
      action: LEGACY_IMPORT_ISSUE_REASON_AFTER_DECISION_ACTION,
    },
    select: { metadata: true },
  });
  for (const entry of previous) {
    const reasons = (entry.metadata as { readonly new_reasons?: unknown } | null)?.new_reasons;
    if (Array.isArray(reasons)) for (const reason of reasons) if (typeof reason === "string") recorded.add(reason);
  }
  const newReasons = [...new Set(issue.reason.split(";").filter((part) => part !== "" && !recorded.has(part)))];
  if (newReasons.length === 0) return;
  await tx.auditLog.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: actorUserId,
      action: LEGACY_IMPORT_ISSUE_REASON_AFTER_DECISION_ACTION,
      entity: "legacy_import_issue",
      entity_id: existing.id,
      metadata: { issue_code: issue.issueCode, state: existing.state, new_reasons: newReasons },
    },
  });
}

export function reconcileLegacyImportCounters(counters: LegacyImportCounters): { rowsRead: bigint; accounted: bigint } {
  const accounted = counters.rowsWritten + counters.rowsHeld + counters.rowsSkippedStructureOnly;
  if (counters.rowsRead !== accounted) {
    throw new LegacyImportIssueError(409, "legacy_import_rows_not_reconciled");
  }
  return { rowsRead: counters.rowsRead, accounted };
}

export type LegacyImportSelectionByType = {
  readonly sourceTable: string;
  readonly sourceKeys: readonly string[];
};

export type LegacyImportRowOutcome = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly disposition: "entered" | "held";
};

type LegacyImportCountByType = {
  readonly sourceTable: string;
  readonly sourceCount: number;
  readonly wouldCreateCount: number;
  readonly holdCount: number;
};

/**
 * Fecha o mesmo recorte no ensaio e na escrita usando as chaves canônicas da
 * projeção, inclusive resultados já confirmados em uma retomada.
 */
export function reconcileLegacyImportCountsByType(
  selected: readonly LegacyImportSelectionByType[],
  results: readonly LegacyImportRowOutcome[],
): readonly LegacyImportCountByType[] {
  const tables = new Map<string, Map<string, LegacyImportRowOutcome["disposition"] | null>>();
  for (const { sourceTable, sourceKeys } of selected) {
    const rows = new Map(sourceKeys.map((key) => [key, null] as const));
    if (tables.has(sourceTable) || rows.size !== sourceKeys.length) {
      throw new LegacyImportCountMismatchError(sourceTable);
    }
    tables.set(sourceTable, rows);
  }

  for (const { sourceTable, sourceKey, disposition } of results) {
    const rows = tables.get(sourceTable);
    const previous = rows?.get(sourceKey);
    if (rows === undefined || previous === undefined || (previous !== null && previous !== disposition)) {
      throw new LegacyImportCountMismatchError(sourceTable);
    }
    // Várias razões de espera ou a repetição do mesmo resultado contam uma vez.
    rows.set(sourceKey, disposition);
  }

  return Array.from(tables, ([sourceTable, rows]) => {
    let holdCount = 0;
    for (const disposition of rows.values()) {
      if (disposition === null) throw new LegacyImportCountMismatchError(sourceTable);
      if (disposition === "held") holdCount += 1;
    }
    return { sourceTable, sourceCount: rows.size, wouldCreateCount: rows.size - holdCount, holdCount };
  });
}

export class LegacyImportCountMismatchError extends Error {
  readonly statusCode = 409;
  readonly reason = "legacy_import_count_mismatch";

  constructor(readonly sourceTable: string) {
    super("legacy_import_count_mismatch");
    this.name = "LegacyImportCountMismatchError";
  }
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

// A lista já vem recortada pela organização, pelo alcance do ator, pelo lote e pelo motivo.
function holdView(issues: readonly LegacyImportIssue[], { origin, situation }: LegacyImportIssueListFilters) {
  if (!origin && !situation) return { data: issues.map(toLegacyImportIssueDto) };
  const open: LegacyImportIssue[] = [];
  const decided: LegacyImportIssue[] = [];
  for (const issue of issues) {
    if (origin === "others" && ["patios", "usuarios"].includes(issue.source_table)) continue;
    if ((origin === "patios" || origin === "usuarios") && issue.source_table !== origin) continue;
    (issue.state === "open" ? open : decided).push(issue);
  }
  const groups = {
    open,
    blocking: open.filter(({ severity }) => severity === "blocking"),
    review: open.filter(({ severity }) => severity === "review"),
    decided,
  };
  const rows = situation ? groups[situation] : [...open, ...decided];
  return {
    data: rows.map(toLegacyImportIssueDto),
    view: {
      total: rows.length, open: open.length, blocking: groups.blocking.length,
      review: groups.review.length, decided: decided.length,
    },
  };
}

function toLegacyImportIssueDto(issueRecord: LegacyImportIssue): LegacyImportIssueDto {
  const issue = issueRecord as LegacyImportIssue & Pick<LegacyImportIssueDto, "completion" | "archiveRecordId">;
  return {
    id: issue.id,
    ...(issue.completion && { completion: issue.completion }),
    archiveRecordId: issue.archiveRecordId ?? null,
    importBatchId: issueRecord.import_batch_id,
    sourceTable: issueRecord.source_table,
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
