import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { saveLegacyReconciliationTx } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import {
  planAfterOpenCapture,
} from "../src/modules/legacy-import/rollback.service.js";
import { readAfterOpenFacts, resolvePrismaAfterOpenFacts } from "../src/modules/legacy-import/rollback-fact-sources.js";
import { ROLLBACK_T0, seedRollbackAfterOpenFacts } from "./helpers/rollback-after-open-seed.js";

const identity = {
  batch_ref: "fixture-batch-ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};

/** G2 · o resolver REAL (resolvePrismaAfterOpenFacts) lê do banco a conciliação
 * persistida e a reativação; as portas sem fonte durável continuam fail-closed.
 * Roda no backend-postgres. */
test("G2: resolver real lê reconciliação persistida e recusa alçada/reentrada sem fonte", {
  timeout: 900_000,
}, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const rollbackId = randomUUID();
  const scope = { tenantId, importBatchId: batchId, rollbackId };

  await db.tenant.create({ data: { id: tenantId, name: "Organização síntese", slug: tenantId } });
  const refs = await seedRollbackAfterOpenFacts(db, tenantId, "A", "t0");
  assert.equal(refs.length, 3, "três fatos pós-T0 (custódia, pagamento, fiscal)");

  await withTenantRls(db, tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${batchId}::uuid, ${tenantId}::uuid, 'synthetic', 'v1', 'v2', 'v1', 'archive')
    `;
    await tx.$executeRaw`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, t0, phase, operational_mode, policy_version)
      VALUES (${tenantId}::uuid, ${batchId}::uuid, ${identity.batch_ref}, ${identity.snapshot_sha256},
              ${identity.manifest_sha256}, ${identity.approved_head}, ${identity.contract_version},
              ${identity.transformer_version}, true, ${ROLLBACK_T0}, 'AFTER_OPEN', 'OPEN', 2)
    `;

    // A captura que o serviço teria persistido: mesmas leituras, mesmas chaves, mesmo digest.
    const capture = planAfterOpenCapture(scope, ROLLBACK_T0, await readAfterOpenFacts(tx, tenantId, ROLLBACK_T0));
    assert.equal(capture.factRefs.length, 3);

    // Conciliação ready persistida de verdade, para o mesmo lote.
    const report = reconcileLegacySnapshot({
      batchId,
      tables: [{ sourceTable: "synthetic", sourceKeys: ["fact_1", "fact_2", "fact_3"], preservedKeys: ["fact_1", "fact_2", "fact_3"], heldKeys: [], structureOnlyKeys: [] }],
      money: [], fiscal: [], media: [],
      parity: [{ reportCode: "synthetic_total", sourceCents: "107200", targetCents: "107200" }],
    });
    assert.equal(report.status, "ready");
    await saveLegacyReconciliationTx(tx, tenantId, null, report);

    // O resolver REAL (não porta substituta): conciliação vem do banco; alçada/reentrada seguem recusadas.
    const sources = resolvePrismaAfterOpenFacts(tx, scope, randomUUID());
    assert.equal(await sources.revalidateApprovals(false), false, "alçada viva sem fonte durável recusa");
    assert.equal(await sources.revalidateApprovals(true), false);
    assert.equal(await sources.verifyReentry({ factRef: "f", decision: "REENTER_OLD" }, "dest"), false, "reentrada sem fonte durável recusa");

    const reconciliation = await sources.readReconciliation(capture);
    assert.ok(reconciliation, "readReconciliation lê a conciliação persistida");
    assert.equal(reconciliation.report.status, "ready");
    assert.equal(reconciliation.report.integritySha256, report.integritySha256);
    assert.equal(reconciliation.captureDigest, capture.captureDigest);
    // Reativação: relê os fatos desde T0 e acha o MESMO digest/count (nada foi perdido).
    assert.equal(reconciliation.reactivation.before.count, 3);
    assert.equal(reconciliation.reactivation.after.count, 3);
    assert.equal(reconciliation.reactivation.before.digest, capture.captureDigest);
    assert.equal(reconciliation.reactivation.after.digest, capture.captureDigest);
  });

  // Sem conciliação persistida, a finalização continua bloqueada (não vira "ready").
  const emptyTenant = randomUUID();
  const emptyBatch = randomUUID();
  await db.tenant.create({ data: { id: emptyTenant, name: "Organização vazia", slug: emptyTenant } });
  await withTenantRls(db, emptyTenant, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${emptyBatch}::uuid, ${emptyTenant}::uuid, 'synthetic', 'v1', 'v2', 'v1', 'archive')
    `;
    const emptyScope = { tenantId: emptyTenant, importBatchId: emptyBatch, rollbackId: randomUUID() };
    const emptyCapture = planAfterOpenCapture(emptyScope, ROLLBACK_T0, []);
    const sources = resolvePrismaAfterOpenFacts(tx, emptyScope, randomUUID());
    assert.equal(await sources.readReconciliation(emptyCapture), undefined, "sem linhas de conciliação → pendente");
  });
});