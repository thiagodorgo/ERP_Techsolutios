import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { LegacyImportBatch, PrismaClient } from "@prisma/client";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { assertLegacyImportIssuePayoutGate } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { LegacyImportIssueSeverity } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { CommitLegacyImportTableInput, CreateLegacyImportBatchInput, ResumeLegacyImportBatchInput } from "../src/modules/legacy-import/legacy-import.types.js";

const receiverReason = "Falta definir recebedor: regra de repasse do pátio não cadastrada.";
const rawKey = "ficha-ficticia-privada";
const reviewReason = "documento_vazio_no_legado";

function fixture() {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const issueId = randomUUID();
  const actor = {
    tenantId, userId: randomUUID(), roles: ["tenant_admin"],
    permissions: ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve",
      "legacy_import:read_reconciliation", "payouts:reconcile"],
  } as AuthenticatedActor;
  const columns = compileLegacyColumnPlan(
    readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
      .trimEnd().split(/\r?\n/).slice(1).map((line) => {
        const [itemId, , , description, , usage] = line.split(";");
        return { itemId: itemId!, description: description!, usage: usage! };
      }),
  );
  const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
    name, keyColumns: [columns.find(({ table }) => table === name)!.column],
    rows: name === "teste" ? [{ te_id: rawKey, te_inicio: "2026-02-30", te_fim: "?" }] : [],
    ...(name === "teste" ? {
      keyColumns: ["te_id"], businessDateColumn: "te_inicio",
      cleanup: { stateColumn: "te_fim", ambiguousStates: ["?"] },
    } : {}),
  }));
  const input = {
    tenantId, columns, tables, sourceSystem: "sintetico", sourceSnapshot: "fecho",
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "teste",
    manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
  };
  let batch: LegacyImportBatch;
  const issues: Array<{
    issue_code: string; severity: LegacyImportIssueSeverity; reason: string; source_table: string;
    source_key_ref: string; state: "open" | "resolved";
  }> = [];
  const add = (issue_code: string, severity: LegacyImportIssueSeverity, reason: string, source_table = "veiculos") =>
    issues.push({ issue_code, severity, reason, source_table, source_key_ref: rawKey, state: "open" });
  add("DOCUMENTO_INVALIDO", "review", `${reviewReason} (ve_prop_cpfcnpj);${reviewReason} (ve_condutor_cpf)`);
  const transaction = {
    $executeRaw: async () => 0,
    legacyImportIssue: {
      findMany: async () => issues,
      count: async () => issues.filter(({ state, severity }) => state === "open" && severity === "blocking").length,
    },
    legacyImportBatch: { findFirst: async () => batch },
    legacyReconciliationResult: { findMany: async () => [] },
  };
  const client = { $transaction: async (work: (tx: typeof transaction) => unknown) => work(transaction) } as unknown as PrismaClient;
  const repository = new PrismaLegacyImportRepository(client);
  const save = (next: Pick<ResumeLegacyImportBatchInput, "checkpoint" | "counters" | "state">) => {
    const { rowsRead, rowsWritten, rowsHeld, rowsSkippedStructureOnly } = next.counters;
    batch = { ...batch, checkpoint: next.checkpoint, state: next.state, rows_read: rowsRead, rows_written: rowsWritten,
      rows_held: rowsHeld, rows_skipped_structure_only: rowsSkippedStructureOnly };
    return batch;
  };
  const lease = { batchId, ownerToken: randomUUID(), generation: 1n };
  Object.assign(repository, {
    readLegacyImportBranchBinding: async () => null,
    findBatch: async () => batch,
    createBatchAndAcquireLease: async (_tenantId: string, create: CreateLegacyImportBatchInput) => {
      batch = {
        id: batchId, tenant_id: tenantId, source_snapshot: input.sourceSnapshot, scope: input.scope,
        extractor_version: create.extractorVersion, transformer_version: create.transformerVersion, dictionary_version: create.dictionaryVersion,
        rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n, state: "planned",
        source_organization_map_version: null, target_yard_legacy_id: null, checkpoint: null, updated_at: new Date(),
      } as LegacyImportBatch;
      return { batch, lease };
    },
    acquireLeaseForBatch: async () => lease,
    failBatchAndReleaseLease: async () => { batch = { ...batch, state: "failed" }; },
    finishBatchAndReleaseLease: async (_tenantId: string, _id: string, next: ResumeLegacyImportBatchInput) => save(next),
    commitTable: async (_tenantId: string, next: CommitLegacyImportTableInput) => {
      for (const issue of next.issues) add(issue.issueCode, issue.severity, issue.reason, issue.sourceTable);
      return { batch: save({ checkpoint: { nextTableIndex: next.nextTableIndex }, counters: next.counters, state: "running" }), records: [] };
    },
  });
  let profileApproved = false;
  const accessScopes = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }] as never; } };
  const issueService = new LegacyImportIssuesService({
    async resolveIssue(_tenant, id, decision) {
      assert.equal(id, issueId);
      await assertLegacyImportIssuePayoutGate("M05_E07", decision.canReconcilePayouts === true, async () => profileApproved);
      const issue = issues.find(({ issue_code }) => issue_code === "M05_E07")!;
      issue.state = "resolved";
      return { ...issue, id, import_batch_id: batchId, created_at: new Date(), resolved_at: new Date() } as never;
    },
  } as ConstructorParameters<typeof LegacyImportIssuesService>[0], accessScopes, { async listYardBranches() { return []; } });
  const reportService = new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(client), accessScopes);
  return { input, batchId, issues, add, issueId, issueService, actor, approve: () => { profileApproved = true; },
    run: (existingBatchId?: string) => new LegacyImportBatchRunner(repository).run({ ...input, existingBatchId }),
    report: () => reportService.get(actor, batchId),
  };
}

function reasons(batch: LegacyImportBatch): Array<{ code: string; reason: string; severity: string; count: number }> {
  return (batch.checkpoint as { issueSummary: { reasons: ReturnType<typeof reasons> } }).issueSummary.reasons;
}

test("fecho conta os motivos, preserva uma ficha na partição e omite valores de origem", async () => {
  const f = fixture();
  const finished = await f.run();
  assert.equal(finished.state, "done");
  assert.deepEqual([finished.rows_read, finished.rows_written, finished.rows_held], [1n, 0n, 1n]);
  const result = reasons(finished);
  assert.ok(result.some(({ code, severity, reason, count }) =>
    code === "DOCUMENTO_INVALIDO" && severity === "review" && reason === reviewReason && count === 2));
  assert.ok(result.some(({ code, severity, count }) => code === "TEST_ROW" && severity === "info" && count === 1));
  assert.doesNotMatch(JSON.stringify(result), /ficha-ficticia-privada|ve_prop_cpfcnpj|ve_condutor_cpf/);
});

test("fecho recusa divergência entre classe persistida e motivo financeiro autorizado", async () => {
  const f = fixture();
  f.add("M05_E07", "review", receiverReason, "patios");
  await assert.rejects(f.run(), { message: "legacy_issue_severity_mismatch" });
});

test("fecho retoma o mesmo lote só após confirmação autorizada do recebedor e conserva o motivo", async () => {
  const f = fixture();
  f.add("M05_E07", "blocking", receiverReason, "patios");
  await assert.rejects(f.run(), { message: "legacy_import_blocking_issues_open" });
  const blocked = await f.report();
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.issueSummary?.openBlocking, 1);
  const decision = { state: "resolved", resolutionNote: "Confirmação fictícia" } as const;
  await assert.rejects(f.issueService.resolve(f.actor, f.issueId, decision), { reason: "payout_profile_missing" });
  f.approve();
  const withoutPayouts = { ...f.actor, permissions: f.actor.permissions.filter((key) => key !== "payouts:reconcile") };
  await assert.rejects(f.issueService.resolve(withoutPayouts, f.issueId, decision), { reason: "payouts_reconcile_required" });
  await f.issueService.resolve(f.actor, f.issueId, decision);
  const finished = await f.run(f.batchId);
  assert.equal(finished.id, f.batchId);
  assert.equal(finished.state, "done");
  assert.equal(finished.rows_read, 1n);
  const closed = await f.report();
  assert.equal(closed.status, "ready");
  assert.equal(closed.issueSummary?.openBlocking, 0);
  assert.deepEqual(closed.issueSummary?.reasons, blocked.issueSummary?.reasons);
  assert.ok(reasons(finished).some(({ code, reason, severity, count }) =>
    code === "M05_E07" && reason === receiverReason && severity === "blocking" && count === 1));
});
