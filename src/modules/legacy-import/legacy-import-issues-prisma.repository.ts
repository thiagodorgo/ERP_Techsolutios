import { Prisma, type LegacyImportIssue, type PrismaClient } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { creationRequirementMissing } from "../creation-requirements/creation-requirements.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { projectYardCreationPreview } from "./importers/yard-creation.js";
import { projectYardCompletion } from "./importers/yard-completion.js";
import { persistLegacyYardCreation } from "./importers/yard-persistence.js";
import { projectYardHoldSource, type YardHoldArchiveSource } from "./importers/yard-hold-source.js";
import type {
  LegacyImportIssueListFilters,
  LegacyImportIssueRepository,
  LegacyImportIssueScope,
  LegacyImportYardCompletionAnswers,
  ResolveLegacyImportIssueInput,
} from "./legacy-import-issues.repository.js";
import {
  assertLegacyImportIssueDecision,
  assertLegacyImportIssuePayoutGate,
  LegacyImportIssueRepositoryError,
} from "./legacy-import-issues.repository.js";
import type { LegacyImportApprovedSource } from "./legacy-import-approved-source.port.js";
import { completeLegacyUserHold, readLegacyUserCompletionFields } from "./legacy-import-user-completion.js";
import { legacyIssueKeyRef, LegacyImportIssueError } from "./legacy-import-issues.service.js";
import { completeLegacyYardInTransaction } from "./legacy-import-yard-completion-prisma.js";
import { hasValidActivePayoutProfileInTransaction } from "./legacy-import-payout-gate.js";
import type { LegacyImportIssueDto, LegacyImportIssueCode } from "./legacy-import-issues.types.js";
import { isLegacyUserAuthorityReviewReason, legacyUserPermissionReview, legacyUserReviewState } from "./legacy-user-reconciliation.js";

export class PrismaLegacyImportIssueRepository implements LegacyImportIssueRepository {
  readonly completeUser?: LegacyImportIssueRepository["completeUser"];

  constructor(
    private readonly client: PrismaClient,
    private readonly source?: LegacyImportApprovedSource,
    private readonly readCutoverDate?: () => string | undefined,
  ) {
    if (source) {
      this.completeUser = (actor, issueId, answers, scope) =>
        completeLegacyUserHold(client, source, actor, issueId, answers, scope.access, readCutoverDate);
    }
  }

  list(tenantId: string, filters: LegacyImportIssueListFilters, scope?: LegacyImportIssueScope) {
    return withTenantRls(this.client, tenantId, (tx) => listIssues(tx, tenantId, filters, scope));
  }

  summary(tenantId: string, filters: LegacyImportIssueListFilters, scope?: LegacyImportIssueScope) {
    return this.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      return summarize(tx, tenantId, filters, scope);
    }, { isolationLevel: "RepeatableRead", timeout: 60000 });
  }

  listWithSummary(tenantId: string, filters: LegacyImportIssueListFilters, scope?: LegacyImportIssueScope) {
    return this.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      // segrecorte:F13:list-with-summary predicate
      const data = await listIssues(tx, tenantId, filters, scope, this.source, this.readCutoverDate);
      const summary = await summarize(tx, tenantId, filters, scope);
      return { data, summary };
    }, { isolationLevel: "RepeatableRead", timeout: 60000 });
  }

  countOpenBlockingIssues(tenantId: string, batchId: string): Promise<number> {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyImportIssue.count({
      where: { tenant_id: tenantId, import_batch_id: batchId, severity: "blocking", state: "open" },
    }));
  }

  completeYard(
    actor: AuthenticatedActor,
    issueId: string,
    input: LegacyImportYardCompletionAnswers,
    scope: LegacyImportIssueScope,
  ) {
    return withTenantRls(this.client, actor.tenantId, async (tx) => {
      // A carga trava o original antes de tocar o mapa ou a espera. O complete segue essa ordem.
      const original = await findYardHoldOriginInTransaction(tx, actor.tenantId, issueId, scope);
      const branchId = original && await lockYardHoldArchive(tx, actor.tenantId, original.archiveId);
      return completeLegacyYardInTransaction(tx, { actor, scope: scope.access, issueId }, async (transaction, hold) => {
        if (!original || original.sourceKeyRef !== hold.sourceKeyRef ||
            original.source.importBatchId !== hold.importBatchId) {
          throw new LegacyImportIssueError(409, "legacy_import_yard_original_unavailable");
        }

        const { row, sourceSystem } = original.source;
        const company = String(row.pa_empresa ?? "").trim();
        const decision = projectYardCompletion({
          row,
          answers: input.answers,
          validatedBranchByCompany: new Map([[company, branchId]]),
          // A carga arquiva a filial do de-para. Os demais critérios são respostas da empresa para este pátio.
          criteriaByCompany: new Map(),
        });
        if (decision.kind !== "create") throw creationRequirementMissing("yard", decision.field);

        const result = await persistLegacyYardCreation(transaction, {
          tenantId: hold.tenantId,
          actorUserId: hold.actorUserId,
          importBatchId: hold.importBatchId,
          sourceSystem,
          decision,
          confirmSharedAccount: input.confirmSharedAccount,
        });
        if (result.kind === "hold") throw new LegacyImportIssueError(409, result.reason);
      });
    }, { isolationLevel: "ReadCommitted" });
  }

  resolveIssue(tenantId: string, issueId: string, input: ResolveLegacyImportIssueInput, scope?: LegacyImportIssueScope) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const review = input.permissionReview === undefined ? null : legacyUserPermissionReview.parse(input.permissionReview);
      if (review) {
        await acquireScopedTransactionLock(tx, `legacy_user_review:${tenantId}`, "exclusive");
      }
      // segrecorte:F13:resolve predicate
      const current = await findIssueForDecisionInTransaction(tx, tenantId, issueId, scope);
      if (!current) throw new LegacyImportIssueRepositoryError("issue_not_found");
      if (review && (input.state !== "resolved" || current.source_table !== "usuarios" ||
        current.issue_code !== "hold_missing_criteria" || current.severity !== "review" ||
        !isLegacyUserAuthorityReviewReason(current.reason))) {
        throw new LegacyImportIssueRepositoryError("permission_review_not_applicable");
      }
      // A resolução registra a deliberação. O importador valida a ficha corrente ao reaplicar a decisão.
      const canRecordReview = review && legacyUserReviewState({
        sheet: null,
        sourceRef: current.source_key_ref,
        decisions: [],
        requiresReview: true,
        issueState: current.state,
        linked: false,
      }).queue === "reopen";
      if (current.state !== "open" && !canRecordReview) {
        throw new LegacyImportIssueRepositoryError("issue_already_decided");
      }
      assertLegacyImportIssueDecision(current.issue_code as LegacyImportIssueCode, input.state);
      // EM-1130: portão financeiro no MESMO tx que decide; o perfil fica travado (FOR SHARE) até o commit.
      await assertLegacyImportIssuePayoutGate(current.issue_code as LegacyImportIssueCode, input.canReconcilePayouts,
        () => hasValidActivePayoutProfileInTransaction(tx, tenantId, current));
      const testArchiveId = current.issue_code === "M05_E02"
        ? await requireTestRecipientArchive(tx, current)
        : undefined;
      const resolvedAt = new Date();
      const changed = await tx.legacyImportIssue.updateMany({
        where: { tenant_id: tenantId, id: issueId, state: current.state, resolved_at: current.resolved_at },
        data: {
          state: input.state,
          resolution_note: input.resolutionNote,
          resolved_by: input.actorUserId,
          resolved_at: resolvedAt,
          updated_by: input.actorUserId,
        },
      });
      if (changed.count !== 1) throw new LegacyImportIssueRepositoryError("issue_already_decided");
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: input.actorUserId,
          action: "legacy_import.issue.decided",
          entity: "legacy_import_issue",
          entity_id: issueId,
          metadata: {
            issue_code: current.issue_code,
            previous_state: current.state,
            next_state: input.state,
            ...(testArchiveId && {
              historical_record_id: testArchiveId,
              reconciliation_decision: "preserve_test_outside_financial_totals",
            }),
            ...(review && {
              permission_review: { ...review, source_key_ref: current.source_key_ref, decided_at: resolvedAt.toISOString() },
            }),
          },
        },
      });
      return tx.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenantId, id: issueId } });
    });
  }
}

async function requireTestRecipientArchive(tx: Prisma.TransactionClient, issue: LegacyImportIssue) {
  // Uma repetição da carga pode ter preservado o original em um lote anterior.
  const [archive, ambiguous] = await tx.$queryRaw<{ id: string; record_class: string }[]>`
    SELECT r.id, r.record_class
    FROM historical_records r
    WHERE r.tenant_id = ${issue.tenant_id}::uuid AND r.source_table = ${issue.source_table}
      AND r.source_table IN ('patio_split', 'pessoas')
      AND encode(sha256(convert_to(r.source_system || chr(10) || r.source_table || chr(10) || r.source_key, 'UTF8')), 'hex') = ${issue.source_key_ref}
    LIMIT 2 FOR SHARE`;
  if (ambiguous || archive?.record_class !== "test") {
    throw new LegacyImportIssueRepositoryError("test_recipient_archive_proof_required");
  }
  return archive.id;
}

async function findIssueForDecisionInTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  issueId: string,
  scope?: LegacyImportIssueScope,
) {
  if (scope && !scope.access.organizationWide) {
    const [issue] = await queryScopedIssues<LegacyImportIssue>(
      tx, tenantId, {}, scope, Prisma.sql`SELECT * FROM scoped_issues`, issueId,
    );
    return issue ?? null;
  }
  return tx.legacyImportIssue.findFirst({ where: { tenant_id: tenantId, id: issueId } });
}

/** Leitura interna no tx da organização, com o escopo real de quem decide a espera. */
export async function readYardHoldSourceInTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  issueId: string,
  scope: LegacyImportIssueScope,
) {
  const origin = await findYardHoldOriginInTransaction(tx, tenantId, issueId, scope);
  return origin?.source ?? null;
}

async function findYardHoldOriginInTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  issueId: string,
  scope: LegacyImportIssueScope,
) {
  const issue = await findIssueForDecisionInTransaction(tx, tenantId, issueId, scope);
  if (!issue || issue.source_table !== "patios" || issue.issue_code !== "hold_missing_criteria") return null;

  // O lote da espera fornece o pátio alvo. A referência canônica inclui o sistema do arquivo,
  // que pode ter sido gravado por uma carga anterior.
  const origins = await tx.$queryRaw<(YardHoldArchiveSource & { id: string })[]>`
    SELECT r.id, r.source_system, r.source_key, r.payload, b.target_yard_legacy_id
    FROM historical_records r
    JOIN legacy_import_batches b ON b.tenant_id = r.tenant_id AND b.id = ${issue.import_batch_id}::uuid
    WHERE r.tenant_id = ${tenantId}::uuid AND r.source_table = 'patios'
      AND encode(sha256(convert_to(r.source_system || chr(10) || r.source_table || chr(10) || r.source_key, 'UTF8')), 'hex') = ${issue.source_key_ref}
    LIMIT 2`;
  if (origins.length !== 1) return null;

  const origin = origins[0]!;
  const row = projectYardHoldSource(origin);
  return row && {
    source: { importBatchId: issue.import_batch_id, sourceSystem: origin.source_system, row },
    sourceKeyRef: issue.source_key_ref,
    archiveId: origin.id,
  };
}

async function lockYardHoldArchive(tx: Prisma.TransactionClient, tenantId: string, archiveId: string) {
  const [archive] = await tx.$queryRaw<{ branch_id: string | null }[]>`
    SELECT branch_id FROM historical_records
    WHERE tenant_id = ${tenantId}::uuid AND id = ${archiveId}::uuid
    FOR UPDATE`;
  return archive?.branch_id ?? null;
}

async function listIssues(
  tx: Prisma.TransactionClient,
  tenantId: string,
  filters: LegacyImportIssueListFilters,
  scope?: LegacyImportIssueScope,
  source?: LegacyImportApprovedSource,
  readCutoverDate?: () => string | undefined,
) {
  // segrecorte:F13:list predicate
  const issues = scope && !scope.access.organizationWide
    ? await queryScopedIssues<LegacyImportIssue>(tx, tenantId, filters, scope,
      Prisma.sql`SELECT * FROM scoped_issues ORDER BY created_at ASC, id ASC`)
    : await tx.legacyImportIssue.findMany({
    where: issueWhere(tenantId, filters),
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
  });
  if (issues.length === 0) return [];
  const matches = await tx.$queryRaw<Array<{ issue_id: string; record_id: string }>>`
    SELECT i.id AS issue_id, min(r.id::text) AS record_id
    FROM legacy_import_issues i JOIN historical_records r
      ON r.tenant_id = i.tenant_id AND r.import_batch_id = i.import_batch_id
      AND r.source_table = i.source_table
      AND encode(sha256(convert_to(r.source_system || chr(10) || r.source_table || chr(10) || r.source_key, 'UTF8')), 'hex') = i.source_key_ref
    WHERE i.tenant_id = ${tenantId}::uuid AND i.id = ANY(${issues.map((i) => i.id)}::uuid[])
    GROUP BY i.id HAVING count(*) = 1`;
  const byIssue = new Map(matches.map((row) => [row.issue_id, row.record_id]));
  const completionByIssue = scope?.includeCompletion
    ? await readYardCompletionFields(tx, tenantId, issues)
    : new Map<string, NonNullable<LegacyImportIssueDto["completion"]>>();
  if (scope?.userCompletionActor && source) {
    const users = await readLegacyUserCompletionFields(tx, source, scope.userCompletionActor, issues, readCutoverDate);
    for (const [id, completion] of users) completionByIssue.set(id, completion);
  }
  return issues.map((issue) => ({
    ...issue, archiveRecordId: byIssue.get(issue.id) ?? null, completion: completionByIssue.get(issue.id),
  }));
}

async function readYardCompletionFields(tx: Prisma.TransactionClient, tenantId: string, issues: readonly LegacyImportIssue[]) {
  const eligible = issues.filter((issue) =>
    issue.source_table === "patios" && issue.issue_code === "hold_missing_criteria" &&
    issue.state === "open" && issue.severity === "review",
  );
  const completions = new Map<string, NonNullable<LegacyImportIssueDto["completion"]>>();
  if (!eligible.length) return completions;
  const originals = await tx.$queryRaw<(YardHoldArchiveSource & { issue_id: string; branch_id: string | null })[]>`
    SELECT i.id AS issue_id, r.branch_id, r.source_system, r.source_key, r.payload, b.target_yard_legacy_id
    FROM legacy_import_issues i
    JOIN legacy_import_batches b ON b.tenant_id = i.tenant_id AND b.id = i.import_batch_id
    JOIN historical_records r ON r.tenant_id = i.tenant_id AND r.source_table = i.source_table
      AND encode(sha256(convert_to(r.source_system || chr(10) || r.source_table || chr(10) || r.source_key, 'UTF8')), 'hex') = i.source_key_ref
    WHERE i.tenant_id = ${tenantId}::uuid AND i.id = ANY(${eligible.map(({ id }) => id)}::uuid[])
  `;
  const origins = new Map<string, typeof originals>();
  for (const original of originals) {
    const candidates = origins.get(original.issue_id) ?? [];
    candidates.push(original);
    origins.set(original.issue_id, candidates);
  }
  for (const [id, candidates] of origins) {
    const [original] = candidates;
    if (candidates.length !== 1 || !original?.branch_id) continue;
    const row = projectYardHoldSource(original);
    if (!row) continue;
    const company = String(row.pa_empresa ?? "").trim();
    const { holds } = projectYardCreationPreview({
      patios: [row], validatedBranchByCompany: new Map([[company, original.branch_id]]), criteriaByCompany: new Map(),
    });
    const label = typeof row.pa_descricao === "string" ? row.pa_descricao.trim() : "";
    const yardName = label || "Pátio sem nome";
    completions.set(id, {
      kind: "yard", label: yardName, yardName, fields: holds[0]?.fields ?? [],
      yardRef: legacyIssueKeyRef(original.source_system, "patios", original.source_key),
    });
  }
  return completions;
}

function queryScopedIssues<T>(
  tx: Prisma.TransactionClient,
  tenantId: string,
  filters: LegacyImportIssueListFilters,
  scope: LegacyImportIssueScope,
  selection: Prisma.Sql,
  issueId?: string,
): Promise<T[]> {
  const yardIds = [...scope.access.yardIds];
  const branchIds = [...scope.readableBranchIds];
  const batchFilter = filters.batchId ? Prisma.sql`AND i.import_batch_id = ${filters.batchId}::uuid` : Prisma.empty;
  const codeFilter = filters.issueCode ? Prisma.sql`AND i.issue_code = ${filters.issueCode}` : Prisma.empty;
  const stateFilter = filters.state ? Prisma.sql`AND i.state = ${filters.state}` : Prisma.empty;
  const idFilter = issueId ? Prisma.sql`AND i.id = ${issueId}::uuid` : Prisma.empty;

  // Uma origem pode ter sido gravada por outra carga. A tabela da pendência
  // limita os registros antes do hash; o lote da pendência não identifica a origem.
  return tx.$queryRaw<T[]>`
    WITH candidate_issues AS MATERIALIZED (
      SELECT i.* FROM legacy_import_issues i
      WHERE i.tenant_id = ${tenantId}::uuid ${batchFilter} ${codeFilter} ${stateFilter} ${idFilter}
    ), source_records AS MATERIALIZED (
      SELECT r.id, r.tenant_id, r.branch_id, r.source_system, r.source_table, r.source_key, r.payload,
             encode(sha256(convert_to(r.source_system || chr(10) || r.source_table || chr(10) || r.source_key, 'UTF8')), 'hex') AS key_ref
      FROM historical_records r
      WHERE r.tenant_id = ${tenantId}::uuid
        AND r.source_table IN (SELECT DISTINCT source_table FROM candidate_issues)
    ), visible_issues AS (
      SELECT i.id
      FROM candidate_issues i
      LEFT JOIN source_records r
        ON r.tenant_id = i.tenant_id AND r.source_table = i.source_table AND r.key_ref = i.source_key_ref
        AND NOT (i.issue_code = 'M05_E03' AND i.source_table IN ('patio_split', 'itens_planilha_setor_split'))
      LEFT JOIN LATERAL (SELECT CASE r.source_table
        WHEN 'veiculos' THEN r.source_key
        WHEN 'veiculos_adicional' THEN r.payload->>'vea_id_veic'
        WHEN 'veiculos_custo' THEN r.payload->>'vc_id_veic'
        WHEN 'veiculos_documentos' THEN r.payload->>'vd_id_veiculo'
        WHEN 'veiculos_itens' THEN r.payload->>'vei_id_veic'
        WHEN 'leilao_veiculos' THEN btrim(r.payload->>'lv_id_veic')
      END AS source_key) vehicle ON TRUE
      LEFT JOIN historical_records parent
        ON parent.tenant_id = r.tenant_id AND parent.source_system = r.source_system
        AND parent.source_table = 'veiculos' AND parent.source_key = vehicle.source_key
        AND r.source_table <> 'veiculos'
      LEFT JOIN LATERAL (
        SELECT l.target_entity_id AS yard_id, FALSE AS unresolved_or_ambiguous
        FROM historical_links l
        WHERE l.tenant_id = r.tenant_id AND l.historical_record_id IN (r.id, parent.id)
          AND l.target_entity_type = 'Yard' AND l.relation = 'record_yard'
        UNION ALL
        SELECT mapped_yard.id, mapped_yard.id IS NULL
        FROM legacy_record_maps m
        LEFT JOIN yards mapped_yard ON mapped_yard.tenant_id = m.tenant_id AND mapped_yard.id = m.target_id
        WHERE m.tenant_id = i.tenant_id AND m.target_model = 'Yard'
          AND (
            (m.source_system = r.source_system AND m.source_table = r.source_table AND m.source_key = r.source_key)
            OR (m.source_system = r.source_system AND m.source_table = 'patios' AND m.source_key = CASE r.source_table
              WHEN 'patio_split' THEN NULLIF(btrim(r.payload->>'ps_patio'), '0')
              WHEN 'itens_planilha_setor_split' THEN NULLIF(btrim(r.payload->>'ips_patio'), '0')
              WHEN 'patios_planilha' THEN r.payload->>'pap_patio'
              WHEN 'veiculos' THEN r.payload->>'ve_patio'
              ELSE parent.payload->>'ve_patio'
            END)
            -- M05_E03 usa a chave do pátio no hash, não a da linha de split.
            OR (i.issue_code = 'M05_E03' AND i.source_table IN ('patio_split', 'itens_planilha_setor_split')
              AND m.source_table = 'patios'
              AND encode(sha256(convert_to(m.source_system || chr(10) || i.source_table || chr(10) || m.source_key, 'UTF8')), 'hex') = i.source_key_ref)
          )
        UNION ALL
        SELECT p.yard_id, p.yard_id IS NULL OR count(*) OVER () > 1
        FROM legacy_record_maps m
        LEFT JOIN impound_processes p ON p.tenant_id = m.tenant_id AND p.id = m.target_id
        WHERE m.tenant_id = r.tenant_id AND m.source_system = r.source_system
          AND m.target_model = 'ImpoundProcess' AND m.source_table = 'veiculos'
          AND m.source_key = vehicle.source_key
        UNION ALL
        SELECT w.yard_id, w.yard_id IS NULL OR count(*) OVER () > 1
        FROM legacy_record_maps m
        LEFT JOIN work_orders w ON w.tenant_id = m.tenant_id AND w.id = m.target_id
        WHERE m.tenant_id = r.tenant_id AND m.source_system = r.source_system AND m.source_table = r.source_table
          AND m.source_key = r.source_key AND m.target_model = 'WorkOrder'
      ) y ON TRUE
      GROUP BY i.id, i.issue_code, i.source_table
      HAVING (count(DISTINCT r.id) = 1
              OR (i.issue_code = 'M05_E03' AND i.source_table IN ('patio_split', 'itens_planilha_setor_split')))
        AND CASE count(DISTINCT y.yard_id)
          WHEN 0 THEN bool_or(r.branch_id = ANY(${branchIds}::uuid[]))
          WHEN 1 THEN bool_or(y.yard_id = ANY(${yardIds}::uuid[]))
          ELSE FALSE
        END
        -- Sem destino, o LEFT JOIN produz NULL no indicador e permite avaliar a filial.
        -- Um destino sem pátio conhecido bloqueia mesmo quando outra via aponta para um pátio.
        AND bool_or(y.unresolved_or_ambiguous) IS NOT TRUE
    ), scoped_issues AS (
      SELECT i.* FROM candidate_issues i JOIN visible_issues v ON v.id = i.id
    )
    ${selection}`;
}

function issueWhere(tenantId: string, filters: LegacyImportIssueListFilters): Prisma.LegacyImportIssueWhereInput {
  return {
    tenant_id: tenantId,
    ...(filters.batchId ? { import_batch_id: filters.batchId } : {}),
    ...(filters.issueCode ? { issue_code: filters.issueCode } : {}),
    ...(filters.state ? { state: filters.state } : {}),
  };
}

async function summarize(
  tx: Prisma.TransactionClient,
  tenantId: string,
  filters: LegacyImportIssueListFilters,
  scope?: LegacyImportIssueScope,
) {
  const restricted = scope && !scope.access.organizationWide ? scope : undefined;
  // O finalizador grava state "done" (import-batch.runner.ts) e o CHECK legacy_import_batches_state_chk
  // só aceita planned|running|paused|done|failed|rolled_back — qualquer outro estado deixa o resumo vazio.
  // A seleção vale também para o ator restrito: ela amarra a contagem de não identificados à última
  // carga, sem misturar lotes; o que o recorte omite são os NÚMEROS da organização (lastLoad, CA-13).
  const batch = await tx.legacyImportBatch.findFirst({
    where: { tenant_id: tenantId, ...(filters.batchId ? { id: filters.batchId } : {}), state: "done" },
    orderBy: [{ finished_at: "desc" }, { id: "desc" }],
    select: { id: true, checkpoint: true },
  });
  const checkpoint = batch?.checkpoint;
  const m01 = checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint) ? checkpoint.m01 : null;
  const counters = m01 && typeof m01 === "object" && !Array.isArray(m01) ? m01 : null;
  const number = (value: Prisma.JsonValue | undefined) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  // Conservação da carga (legacy-import.types.ts): total = projected + held + alreadyLoaded + excluded;
  // alreadyLoaded é processo que o MESMO lote já tinha criado (retomada), então entra em "processos".
  // CA-13: os números da organização inteira não vão para quem tem recorte de pátio; o lote continua
  // selecionado para o ator restrito só para amarrar a contagem de não identificados à última carga.
  const lastLoad = !restricted && batch && counters ? { batchId: batch.id, processes: number(counters.projected) + number(counters.alreadyLoaded), waiting: number(counters.held), excluded: number(counters.excluded) } : null;
  // segrecorte:F13:summary predicate
  const byCode = restricted
    ? await queryScopedIssues<{ issueCode: string; count: number }>(tx, tenantId, filters, restricted, Prisma.sql`
        SELECT issue_code AS "issueCode", count(*)::int AS count
        FROM scoped_issues GROUP BY issue_code ORDER BY issue_code ASC`)
    : (await tx.legacyImportIssue.groupBy({
        by: ["issue_code"], where: issueWhere(tenantId, filters),
        _count: { _all: true }, orderBy: { issue_code: "asc" },
      })).map((group) => ({ issueCode: group.issue_code, count: group._count._all }));
  // A contagem de veículos é de processos. A filial dos processos é derivada do pátio no alcance canônico.
  const processScope: Prisma.ImpoundProcessWhereInput = restricted
    ? { yard_id: { in: [...restricted.access.yardIds] } }
    : {};
  let after: string | undefined;
  let unidentifiedVehicles = 0;
  for (;;) {
    const maps = await tx.legacyRecordMap.groupBy({
      by: ["target_id"],
      where: {
        tenant_id: tenantId, target_model: "ImpoundProcess",
        import_batch_id: batch?.id ?? "00000000-0000-0000-0000-000000000000",
        ...(after ? { target_id: { gt: after } } : {}),
      },
      orderBy: { target_id: "asc" }, take: 5000,
    });
    if (maps.length === 0) break;
    unidentifiedVehicles += await tx.impoundProcess.count({
      where: { tenant_id: tenantId, vehicle_unidentified: true, id: { in: maps.map((map) => map.target_id) }, ...processScope },
    });
    after = maps[maps.length - 1]!.target_id;
    if (maps.length < 5000) break;
  }
  return { total: byCode.reduce((sum, group) => sum + group.count, 0), byCode, unidentifiedVehicles, lastLoad };
}
