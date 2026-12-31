import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { evaluateFinancialCutover } from "../src/modules/legacy-import/financial-cutover-gate.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";
import { cutoverEvidenceFor, rereadable } from "./helpers/m04-financial-cutover-evidence.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

const CONTEXT = { publicRunId: "run-db-0001", utcAt: "2026-12-20T12:00:00.000Z" };

if (!connectionString) {
  test("B-LEG-M04-09 T-D1: exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.admin.legacyReconciliationResult.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("B-LEG-M04-09 T-D1: reconciliação persistida relida alimenta a catraca sob RLS", async () => {
    const h = await harness();
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const batches: Array<{ id: string; tenant_id: string }> = [];
    for (const tenantId of h.tenantIds) {
      batches.push(await h.admin.legacyImportBatch.create({ data: {
        tenant_id: tenantId,
        source_snapshot: "synthetic-snapshot",
        extractor_version: "v1",
        transformer_version: "v1",
        dictionary_version: "v1",
        scope: "archive",
      }}));
    }

    const repository = new PrismaLegacyReconciliationRepository(h.role.client as PrismaClient);
    const snapshotA: LegacyReconciliationSnapshot = { ...rereadable(syntheticReconciliationSnapshot()), batchId: batches[0]!.id };
    const reportA = reconcileLegacySnapshot(snapshotA);
    await repository.save(h.tenantIds[0]!, null, reportA);

    const rowsA = await repository.list(h.tenantIds[0]!, batches[0]!.id);
    assert.ok(rowsA.length > 0);

    // O testemunho sai das linhas relidas sob RLS, não do relatório em memória.
    const [persistedSha256, ...otherSha256] = [...new Set(rowsA.map((row) => row.integrity_sha256))];
    assert.deepEqual(otherSha256, []);
    const evidence = cutoverEvidenceFor(snapshotA);
    const witness = { ...evidence.reconciliationWitness, integritySha256: persistedSha256! };
    const ready = evaluateFinancialCutover({ ...evidence, reconciliationWitness: witness }, CONTEXT);
    assert.deepEqual(ready.blockers, []);
    assert.equal(ready.overall, "ready");

    const diverged = evaluateFinancialCutover(
      { ...evidence, reconciliationWitness: { ...witness, integritySha256: "0".repeat(64) } },
      CONTEXT,
    );
    assert.deepEqual(diverged.blockers, ["RECONCILIATION_WITNESS"]);

    const listB = await repository.list(h.tenantIds[0]!, batches[1]!.id);
    assert.deepEqual(listB, []);

    const visibleFromA = await withTenantRls(h.role.client as PrismaClient, h.tenantIds[0]!, (tx) =>
      tx.$queryRawUnsafe<Array<{ tenant_id: string }>>("SELECT tenant_id FROM legacy_reconciliation_results"));
    assert.deepEqual([...new Set(visibleFromA.map((row) => row.tenant_id))], [h.tenantIds[0]!]);
  });

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const tenantIds: string[] = [];
    for (const tag of ["a", "b"]) {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const tenant = await admin.tenant.create({
        data: { name: `catraca M04-09 ${tag}-${suffix}`, slug: `cutover-gate-${tag}-${suffix}` },
      });
      tenantIds.push(tenant.id);
    }
    return { admin, role, tenantIds };
  }
}
