import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-06 · RLS exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.admin.auditLog.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.user.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M14-06 R1: a tabela tem ENABLE + FORCE e USING/WITH CHECK", async () => {
    const h = await harness();
    const rows = await h.admin.$queryRawUnsafe<
      Array<{ enabled: boolean; forced: boolean; policies: number; using_count: number; check_count: number }>
    >(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.qual LIKE '%app.current_tenant_id%') AS using_count,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.with_check LIKE '%app.current_tenant_id%') AS check_count
         FROM pg_class c
        WHERE c.relname = 'legacy_import_issues'`,
    );
    assert.deepEqual(rows, [{ enabled: true, forced: true, policies: 1, using_count: 1, check_count: 1 }]);
  });

  test("B-LEG-M14-06 R2: A não lista nem decide pendência de B sob RLS real", async () => {
    const h = await harness();
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const batchA = await h.admin.legacyImportBatch.create({ data: {
      tenant_id: h.tenantIds[0]!,
      source_snapshot: "synthetic-snapshot",
      extractor_version: "v1",
      transformer_version: "v1",
      dictionary_version: "v1",
      scope: "archive",
    }});
    const batchB = await h.admin.legacyImportBatch.create({ data: {
      tenant_id: h.tenantIds[1]!,
      source_snapshot: "synthetic-snapshot",
      extractor_version: "v1",
      transformer_version: "v1",
      dictionary_version: "v1",
      scope: "archive",
    }});
    const issueA = await h.admin.legacyImportIssue.create({ data: {
      tenant_id: h.tenantIds[0]!, import_batch_id: batchA.id, source_table: "veiculos", source_key_ref: "ref-a",
      issue_code: "DATE_IMPOSSIBLE", severity: "review", state: "open", reason: "synthetic",
    }});
    const issueB = await h.admin.legacyImportIssue.create({ data: {
      tenant_id: h.tenantIds[1]!, import_batch_id: batchB.id, source_table: "veiculos", source_key_ref: "ref-b",
      issue_code: "DATE_IMPOSSIBLE", severity: "review", state: "open", reason: "synthetic",
    }});

    const visibleFromA = await withTenantRls(h.role.client as PrismaClient, h.tenantIds[0]!, (tx) =>
      tx.$queryRawUnsafe<Array<{ id: string }>>("SELECT id FROM legacy_import_issues"));
    assert.deepEqual(visibleFromA.map((row) => row.id), [issueA.id]);

    const repository = new PrismaLegacyImportIssueRepository(h.role.client as PrismaClient);
    const listA = await repository.list(h.tenantIds[0]!, {});
    assert.deepEqual(listA.map((issue) => issue.id), [issueA.id]);

    await assert.rejects(
      repository.resolveIssue(h.tenantIds[0]!, issueB.id, {
        state: "accepted",
        resolutionNote: "tentativa cruzada de organização",
        actorUserId: randomUUID(),
      }),
      (error: unknown) => error instanceof Error && "reason" in error && error.reason === "issue_not_found",
    );
    const untouched = await h.admin.legacyImportIssue.findFirstOrThrow({ where: { id: issueB.id } });
    assert.equal(untouched.state, "open");
  });

  test("B-LEG-M14-06 C2/C4: decisão Prisma audita e dinheiro não explicado não pode ser aceito", async () => {
    const h = await harness();
    const tenantId = h.tenantIds[0]!;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const actor = await h.admin.user.create({
      data: {
        tenant_id: tenantId,
        name: `Gestor sintético ${suffix}`,
        email: `legacy-import-issue-${suffix}@example.invalid`,
      },
    });
    const batch = await h.admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId,
      source_snapshot: `synthetic-decision-${suffix}`,
      extractor_version: "v1",
      transformer_version: "v1",
      dictionary_version: "v1",
      scope: "archive",
    }});
    const reviewIssue = await h.admin.legacyImportIssue.create({ data: {
      tenant_id: tenantId,
      import_batch_id: batch.id,
      source_table: "veiculos",
      source_key_ref: `review-${suffix}`,
      issue_code: "DATE_IMPOSSIBLE",
      severity: "review",
      state: "open",
      reason: "synthetic",
    }});
    const moneyIssue = await h.admin.legacyImportIssue.create({ data: {
      tenant_id: tenantId,
      import_batch_id: batch.id,
      source_table: "contas",
      source_key_ref: `money-${suffix}`,
      issue_code: "MONEY_UNEXPLAINED",
      severity: "blocking",
      state: "open",
      reason: "synthetic",
    }});
    const repository = new PrismaLegacyImportIssueRepository(h.role.client as PrismaClient);

    const resolved = await repository.resolveIssue(tenantId, reviewIssue.id, {
      state: "resolved",
      resolutionNote: "Conferência sintética autorizada.",
      actorUserId: actor.id,
    });
    assert.equal(resolved.state, "resolved");
    const audit = await h.admin.auditLog.findFirstOrThrow({
      where: { tenant_id: tenantId, entity: "legacy_import_issue", entity_id: reviewIssue.id },
    });
    assert.equal(audit.actor_user_id, actor.id);
    assert.deepEqual(audit.metadata, {
      issue_code: "DATE_IMPOSSIBLE",
      previous_state: "open",
      next_state: "resolved",
    });

    await assert.rejects(
      repository.resolveIssue(tenantId, moneyIssue.id, {
        state: "accepted",
        resolutionNote: "Diferença financeira não resolvida.",
        actorUserId: actor.id,
      }),
      (error: unknown) => error instanceof Error
        && "reason" in error
        && error.reason === "money_unexplained_cannot_be_accepted",
    );
    const stillBlocking = await h.admin.legacyImportIssue.findFirstOrThrow({ where: { id: moneyIssue.id } });
    assert.equal(stillBlocking.state, "open");
    assert.equal(await repository.countOpenBlockingIssues(tenantId, batch.id), 1);
    assert.equal(await h.admin.auditLog.count({ where: { entity_id: moneyIssue.id } }), 0);
  });

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const tenantIds: string[] = [];
    for (const tag of ["a", "b"]) {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const tenant = await admin.tenant.create({
        data: { name: `RLS espera ${tag}-${suffix}`, slug: `legacy-import-issues-rls-${tag}-${suffix}` },
      });
      tenantIds.push(tenant.id);
    }
    return { admin, role, tenantIds };
  }
}
