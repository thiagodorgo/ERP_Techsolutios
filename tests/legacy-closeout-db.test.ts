import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { AuditLogRepository } from "../src/modules/core-saas/repositories/audit-log.repository.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyCloseoutRepository } from "../src/modules/legacy-import/closeout-prisma.repository.js";
import {
  evaluateLegacyCloseout,
  LegacyCloseoutHttpError,
} from "../src/modules/legacy-import/closeout.service.js";
import type { LegacyCloseoutChecklistInput } from "../src/modules/legacy-import/closeout.types.js";

const DIGEST = "a".repeat(64);
const DIMENSIONS = ["counts", "money", "fiscal", "media", "parity"] as const;

function checklist(batchId: string, cutoverReceiptSha256 = DIGEST): LegacyCloseoutChecklistInput {
  const domain = { receipts: "passed", transfers: "passed", fiscal: "passed", photos: "passed", queues: "passed" } as const;
  return {
    batchId,
    clientActionId: randomUUID(),
    approvedHead: "b".repeat(40),
    cutoverReceiptSha256,
    openedAt: "2027-01-05T00:00:00.000Z",
    approvedBusinessDaysUtc: ["2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-12"],
    businessDayReceipts: ["2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-12"].map((businessDayUtc) => ({
      approvedHead: "b".repeat(40), cutoverReceiptSha256,
      businessDayUtc, domains: { ...domain },
    })),
    finalConfirmations: (["group_admin", "operations_lead", "finance_lead"] as const).map((role) => ({
      role, written: true, atUtc: "2027-01-12T09:00:00.000Z", digestSha256: DIGEST,
    })),
    proofs: (["backup", "restore", "rollback_pre_open", "rollback_post_open"] as const).map((kind) => ({
      kind, digestSha256: DIGEST, status: "passed",
    })),
    accessProbes: [
      { kind: "history_authorized", outcome: "passed", digestSha256: DIGEST, atUtc: "2027-01-12T09:00:00.000Z" },
      { kind: "history_unauthorized", outcome: "denied", digestSha256: DIGEST, atUtc: "2027-01-12T09:00:00.000Z" },
    ],
    temporaryCredentials: "revoked",
    temporaryCredentialsDigest: DIGEST,
    orphanCounts: { orphanProcesses: 0, orphanTestDatabases: 0, orphanJobs: 0 },
    activeFlowCount: 89,
    activeFlowReceiptSha256: DIGEST,
    retentionMode: "retain_indefinitely",
    incidents: [],
  };
}

type SeedCounters = { read: number; written: number; held: number; skipped: number };

async function seedBatch(
  db: PrismaClient,
  opts: {
    tenantId: string;
    batchId: string;
    state?: string;
    counters?: SeedCounters;
    openIssue?: boolean;
    reconciliation?: "ready" | "blocked";
  },
): Promise<string> {
  const actorId = randomUUID();
  const counters = opts.counters ?? { read: 10, written: 5, held: 3, skipped: 2 };
  await withTenantRls(db, opts.tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.tenants (id, name, slug) VALUES (${opts.tenantId}::uuid, 'Closeout fixture', ${`closeout-${opts.batchId}`})
      ON CONFLICT DO NOTHING
    `;
    await tx.$executeRaw`
      INSERT INTO public.users (id, tenant_id, name, email)
      VALUES (${actorId}::uuid, ${opts.tenantId}::uuid, 'Closeout actor', ${`actor-${actorId}@example.invalid`})
    `;
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope, state, rows_read, rows_written, rows_held, rows_skipped_structure_only)
      VALUES (${opts.batchId}::uuid, ${opts.tenantId}::uuid, 'frozen-fixture', 'v1', 'v2', 'v1', 'archive', ${opts.state ?? "done"},
              ${counters.read}, ${counters.written}, ${counters.held}, ${counters.skipped})
    `;
    if (opts.openIssue) {
      await tx.$executeRaw`
        INSERT INTO public.legacy_import_issues
          (id, tenant_id, import_batch_id, source_table, source_key_ref, issue_code, severity, state, reason)
        VALUES (${randomUUID()}::uuid, ${opts.tenantId}::uuid, ${opts.batchId}::uuid, 'veiculos', 'k-1', 'DATE_IMPOSSIBLE', 'blocking', 'open', 'data invalida')
      `;
    }
    if (opts.reconciliation) {
      const status = opts.reconciliation;
      const result = opts.reconciliation === "ready"
        ? { data: {}, blockers: [] }
        : { data: {}, blockers: [{ code: "COUNT_UNEXPLAINED", dimension: "counts" }] };
      for (const dimension of DIMENSIONS) {
        await tx.$executeRaw`
          INSERT INTO public.legacy_reconciliation_results
            (id, tenant_id, import_batch_id, report_version, dimension, status, result, integrity_sha256)
          VALUES (${randomUUID()}::uuid, ${opts.tenantId}::uuid, ${opts.batchId}::uuid, 'legacy_reconciliation@1', ${dimension}, ${status}, ${JSON.stringify(result)}::jsonb, ${DIGEST})
        `;
      }
    }
  });
  return actorId;
}

test("closeout transaction rechecks counters issues and reconciliation", {
  timeout: 900_000,
}, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const repo = new PrismaLegacyCloseoutRepository(db);
  const now = new Date("2027-01-12T10:00:00.000Z");

  for (const [scenario, counters, openIssue, reconciliation] of [
    ["counters", { read: 11, written: 5, held: 3, skipped: 2 }, false, "ready"],
    ["issues", { read: 10, written: 5, held: 3, skipped: 2 }, true, "ready"],
    ["reconciliation", { read: 10, written: 5, held: 3, skipped: 2 }, false, "blocked"],
  ] as const) {
    const tenantId = randomUUID();
    const evaluation = evaluateLegacyCloseout(checklist(randomUUID()), now);
    const actorId = await seedBatch(db, { tenantId, batchId: evaluation.batchId, counters, openIssue, reconciliation });
    const expected = scenario === "counters" ? "legacy_import_rows_not_reconciled"
      : scenario === "issues" ? "legacy_import_blocking_issues_open" : "reconciliation_not_ready";
    await assert.rejects(
      repo.closeAtomically(tenantId, actorId, evaluation),
      (error: unknown) => error instanceof LegacyCloseoutHttpError && error.reason === expected,
      `cenário ${scenario}`,
    );
  }

  await db.$disconnect();
});

test("closeout audit failure leaves no closeout record and retry succeeds once", {
  timeout: 900_000,
}, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  const evaluation = evaluateLegacyCloseout(checklist(randomUUID()), new Date("2027-01-12T10:00:00.000Z"));
  const actorId = await seedBatch(db, { tenantId, batchId: evaluation.batchId, reconciliation: "ready" });

  class FailingOnce extends PrismaLegacyCloseoutRepository {
    failures = 1;
    protected override writeCloseoutAudit(tx: Prisma.TransactionClient, data: Parameters<AuditLogRepository["create"]>[0]) {
      if (this.failures > 0) { this.failures -= 1; throw new Error("fixture: audit write failed"); }
      return super.writeCloseoutAudit(tx, data);
    }
  }
  const repo = new FailingOnce(db);
  await assert.rejects(repo.closeAtomically(tenantId, actorId, evaluation), /fixture: audit write failed/);

  const auditCountAfterFailure = await withTenantRls(db, tenantId, async (tx) =>
    tx.auditLog.count({ where: { tenant_id: tenantId, action: "legacy_import.closeout_completed" } }));
  assert.equal(auditCountAfterFailure, 0);

  const receipt = await repo.closeAtomically(tenantId, actorId, evaluation);
  assert.equal(receipt.status, "closed");
  assert.equal(receipt.idempotentReplay, false);

  const auditCountAfterRetry = await withTenantRls(db, tenantId, async (tx) =>
    tx.auditLog.count({ where: { tenant_id: tenantId, action: "legacy_import.closeout_completed" } }));
  assert.equal(auditCountAfterRetry, 1);

  await db.$disconnect();
});

test("closeout replay returns same receipt and divergent digest conflicts", {
  timeout: 900_000,
}, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const repo = new PrismaLegacyCloseoutRepository(db);
  const tenantId = randomUUID();
  const firstInput = checklist(randomUUID());
  const first = evaluateLegacyCloseout(firstInput, new Date("2027-01-12T10:00:00.000Z"));
  const actorId = await seedBatch(db, { tenantId, batchId: first.batchId, reconciliation: "ready" });

  const receipt = await repo.closeAtomically(tenantId, actorId, first);
  assert.equal(receipt.idempotentReplay, false);

  const replay = await repo.closeAtomically(tenantId, actorId, first);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.evidenceSha256, receipt.evidenceSha256);
  assert.equal(replay.closedAt, receipt.closedAt);

  const divergentInput = checklist(firstInput.batchId, "b".repeat(64));
  const divergent = evaluateLegacyCloseout(divergentInput, new Date("2027-01-12T10:00:00.000Z"));
  await assert.rejects(
    repo.closeAtomically(tenantId, actorId, divergent),
    (error: unknown) => error instanceof LegacyCloseoutHttpError && error.reason === "closeout_idempotency_conflict",
  );

  await db.$disconnect();
});

test("closeout sees only the authenticated tenant batch", {
  timeout: 900_000,
}, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const repo = new PrismaLegacyCloseoutRepository(db);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const batchB = randomUUID();

  await withTenantRls(db, tenantA, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.tenants (id, name, slug) VALUES
        (${tenantA}::uuid, 'Closeout A', ${`a-${tenantA}`}),
        (${tenantB}::uuid, 'Closeout B', ${`b-${tenantB}`})
      ON CONFLICT DO NOTHING
    `;
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope, state, rows_read, rows_written, rows_held, rows_skipped_structure_only)
      VALUES
        (${batchB}::uuid, ${tenantB}::uuid, 'frozen-fixture', 'v1', 'v2', 'v1', 'archive', 'done', 10, 5, 3, 2)
    `;
  });
  const evaluationA = evaluateLegacyCloseout(checklist(randomUUID()), new Date("2027-01-12T10:00:00.000Z"));
  const actorId = await seedBatch(db, { tenantId: tenantA, batchId: evaluationA.batchId, reconciliation: "ready" });

  const receipt = await repo.closeAtomically(tenantA, actorId, evaluationA);
  assert.equal(receipt.status, "closed");

  // O lote da organização B não pode fechar pela organização A.
  const bInA = evaluateLegacyCloseout(checklist(batchB), new Date("2027-01-12T10:00:00.000Z"));
  await assert.rejects(
    repo.closeAtomically(tenantA, actorId, bInA),
    (error: unknown) => error instanceof LegacyCloseoutHttpError && error.reason === "batch_not_found",
  );

  await db.$disconnect();
});