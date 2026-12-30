import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { evaluateFinancialCutover } from "../src/modules/legacy-import/financial-cutover-gate.js";
import type { FinancialCutoverEvidence } from "../src/modules/legacy-import/financial-cutover.types.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

const CONTEXT = { publicRunId: "run-db-0001", utcAt: "2026-12-20T12:00:00.000Z" };

function evidenceForWitness(snapshot: LegacyReconciliationSnapshot, integritySha256: string): FinancialCutoverEvidence {
  return {
    mode: "rehearsal1",
    sourceSnapshotSha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    manifestSha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    transformerVersions: ["transformers@1"],
    dictionaryVersions: ["dictionaries@1"],
    approvedHead: "6938f372eabe912d9230fc775e4ef9f81ee6984c",
    reconciliationWitness: {
      batchId: snapshot.batchId,
      integritySha256,
      generatedAtMs: 2,
      executorId: "executor-opaque",
      financeDesigneeId: "designee-opaque",
      canAcceptFinancialDifferenceAtAct: true,
      attemptStartedAtMs: 1,
      readCompletedAtMs: 2,
      generateOutcome: "committed",
    },
    snapshot,
    destinations: {
      tables: [{ sourceTable: "synthetic_records", sourceKeys: ["row-1", "row-2"], workKeys: ["row-1"], historyKeys: [], holdKeys: [], structureOnlyKeys: [] }],
      archive: [{ sourceKey: "row-1", sha256: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", verified: true }],
    },
    holds: [],
    acceptances: [{ id: "acc-m14", module: "M14", capabilityId: "m14-lote", head: "6938f372eabe912d9230fc775e4ef9f81ee6984c", job: "backend", status: "passed" }],
    routeAtomicity: [{ route: "POST /settle", errorStatus: 422, beforeSha256: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd", afterSha256: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd" }],
    printParity: [],
    screenMatrix: [{ category: "financeiro", screen: "FinanceiroPage", action: "view", permissionKey: "legacy:fin:read", serverProved: true, uiProved: true, appearances: ["A", "B", "C"], respectsActorAccessUnit: true }],
    gatewayProbe: { credentialRemoved: true, importerOldGatewayCalls: 0 },
    rehearsals: [{ id: "reh-1", environment: "desc-1", capacityPercent: 160, freezeConfirmed: true, startedAt: "2026-12-20T00:00:00.000Z", endedAt: "2026-12-20T01:00:00.000Z", restoreSeconds: 5, postOpenSeconds: 5, snapshotSha256: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", rollbackSha256: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", postOpenFactsRecoveredOnce: true }],
    financialEffects: [],
    openChargesAtCutover: [],
    moneyGroups: [],
    moneyAcceptances: [],
    legacyCloudKeyRotated: { confirmed: true, emittedByRef: "resp-tecnico-legado", effectiveAt: "2026-12-19T00:00:00.000Z" },
  };
}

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
    const snapshotA: LegacyReconciliationSnapshot = { ...syntheticReconciliationSnapshot(), batchId: batches[0]!.id };
    const reportA = reconcileLegacySnapshot(snapshotA);
    await repository.save(h.tenantIds[0]!, null, reportA);

    const rowsA = await repository.list(h.tenantIds[0]!, batches[0]!.id);
    assert.ok(rowsA.length > 0);

    const ready = evaluateFinancialCutover(evidenceForWitness(snapshotA, reportA.integritySha256), CONTEXT);
    assert.equal(ready.overall, "ready");

    const diverged = evaluateFinancialCutover(
      evidenceForWitness(snapshotA, "0".repeat(64)),
      CONTEXT,
    );
    assert.ok(diverged.blockers.includes("RECONCILIATION_WITNESS"));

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