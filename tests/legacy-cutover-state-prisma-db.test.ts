import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { countDatabaseWrites } from "../scripts/legacy-import/operational-evidence.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { prismaCutoverStateRepository, runPrismaCutoverDryRun } from "../src/modules/legacy-import/cutover-state-prisma.repository.js";
import { readCutoverState } from "../src/modules/legacy-import/cutover.service.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { saveLegacyReconciliationTx } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LEGACY_COMBINED_RECONCILIATION_VERSIONS } from "../src/modules/legacy-import/reconciliation.types.js";

const identity = {
  batch_ref: "fixture-batch-ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
const t0 = "2027-01-01T03:42:15.271Z";
const measurement = {
  execution_ref: "fixture-execution",
  phase_durations_ms: [32, 68],
  tests_and_acceptance_ms: 10,
  agreed_window_ms: 500,
};

test("T-10B-EST-DB: caller transaction reads its evidence, scopes it to its tenant and rolls it back on failure", {
  timeout: 900_000,
}, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  const emptyTenantId = randomUUID();
  const batchId = randomUUID();
  const failedAfterConfirmation = new Error("fixture: operation failed after confirmation");
  try {
    await assert.rejects(withTenantRls(db, tenantId, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO public.tenants (id, name, slug) VALUES
          (${tenantId}::uuid, 'Cutover fixture', ${`cutover-${tenantId}`}),
          (${emptyTenantId}::uuid, 'Empty cutover fixture', ${`cutover-${emptyTenantId}`})
      `;
      await tx.$executeRaw`
        INSERT INTO public.legacy_import_batches
          (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
        VALUES (${batchId}::uuid, ${tenantId}::uuid, 'frozen-fixture', 'v1', 'v2', 'v1', 'archive')
      `;
      await tx.$executeRaw`
        INSERT INTO public.legacy_cutover_states
          (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
           contract_version, transformer_version)
        VALUES (${tenantId}::uuid, ${batchId}::uuid, ${identity.batch_ref}, ${identity.snapshot_sha256},
                ${identity.manifest_sha256}, ${identity.approved_head}, ${identity.contract_version},
                ${identity.transformer_version})
      `;
      const input = { unitOfWork: tx, tenantId, identity, expectedPhase: "BEFORE_OPEN" } as const;
      assert.deepEqual(await readCutoverState(prismaCutoverStateRepository, input), {
        status: "blocked", reason: "phase_missing",
      });
      await tx.$executeRaw`
        UPDATE public.legacy_cutover_states SET is_current = true
        WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
      `;
      assert.deepEqual(await readCutoverState(prismaCutoverStateRepository, input), {
        status: "blocked", reason: "t0_missing",
      });

      await tx.$executeRaw`
        UPDATE public.legacy_cutover_states SET t0 = ${t0}, rehearsal_measurement = ${JSON.stringify(measurement)}::jsonb
        WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
      `;
      assert.deepEqual(await prismaCutoverStateRepository.readUnderLock(tx, tenantId), {
        phase: { identity, content: "BEFORE_OPEN", importBatchId: batchId },
        t0: { identity, content: t0 },
        rehearsal: { identity, content: measurement },
      });
      assert.deepEqual(await readCutoverState(prismaCutoverStateRepository, input), {
        status: "blocked", reason: "write_lock_missing",
      });

      const request = { ...input, stage: "T0" } as const;
      await tx.legacyImportBatch.update({
        where: { id: batchId },
        data: { state: "done", checkpoint: { expectedReconciliationVersions: [...LEGACY_COMBINED_RECONCILIATION_VERSIONS] } },
      });
      for (const [index, reportVersion] of LEGACY_COMBINED_RECONCILIATION_VERSIONS.entries()) {
        const keys = Array.from({ length: index + 1 }, (_, ordinal) => String(ordinal));
        const report = reconcileLegacySnapshot({
          batchId,
          reportVersion: reportVersion === "legacy_reconciliation@1" ? undefined : reportVersion,
          money: [], fiscal: [], media: [], parity: [],
          tables: [{ sourceTable: index ? "m06:leilao_nome:trabalho" : "veiculos_apresentar",
            sourceKeys: keys, preservedKeys: keys, heldKeys: [], structureOnlyKeys: [] }],
        });
        assert.equal(report.version, reportVersion);
        await saveLegacyReconciliationTx(tx, tenantId, null, report);
        const combined = await prismaCutoverStateRepository.readCombinedReconciliation!(tx, tenantId, identity, batchId);
        assert.deepEqual(combined?.identity, identity);
        if (index === 0) {
          assert.equal(combined?.content, null);
        } else {
          assert.equal(combined?.content?.primary.counts.tables[0]?.sourceCount, 1);
          assert.equal(combined?.content?.m06.counts.tables[0]?.sourceCount, 2);
        }
        const writes = await countDatabaseWrites(tx);
        assert.ok(writes > 0, "a contagem enxerga as gravações desta transação");
        const dry = await runPrismaCutoverDryRun(request);
        assert.equal(await countDatabaseWrites(tx), writes, "o ensaio seco não grava");
        assert.equal(dry.status, "blocked");
        assert.equal(dry.reason, "write_lock_missing");
        assert.equal(dry.report.status, "blocked");
        assert.equal(dry.report.gates.gate_05.passed, false);
        assert.equal(dry.report.gates.gate_03.passed, false);
        assert.equal(dry.report.gates.gate_04.passed, false);
        assert.equal(dry.report.summary?.source_count, undefined);
      }
      assert.equal((await prismaCutoverStateRepository.readUnderLock(tx, tenantId))?.phase?.content, "BEFORE_OPEN");

      await setTenantRlsContext(tx, emptyTenantId);
      assert.equal(await prismaCutoverStateRepository.readUnderLock(tx, emptyTenantId), undefined);
      throw failedAfterConfirmation;
    }), (error) => error === failedAfterConfirmation);

    await withTenantRls(db, tenantId, async (tx) => {
      assert.equal(await prismaCutoverStateRepository.readUnderLock(tx, tenantId), undefined);
      const [count] = await tx.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM public.legacy_cutover_states
        WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
      `;
      assert.equal(count.count, 0);
    });
  } finally {
    await db.$disconnect();
  }
});
