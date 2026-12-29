import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { runCutoverCommand } from "../scripts/legacy-import/cutover.js";
import { readCutoverState, runCutoverDryRun } from "../src/modules/legacy-import/cutover.service.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import * as reconciliationService from "../src/modules/legacy-import/reconciliation.service.js";
import {
  LEGACY_RECONCILIATION_M06_VERSION,
  type LegacyReconciliationSnapshot,
} from "../src/modules/legacy-import/reconciliation.types.js";

const tenantId = "d5495f78-867c-436a-958c-396219308b50";
const batchId = "1d13a582-dbd9-4838-b2dd-6bbb06570b11";
const identity = {
  batch_ref: "cutover-rehearsal",
  snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v1",
};

function snapshot(sourceTable: string, keys: string[]): LegacyReconciliationSnapshot {
  return {
    batchId,
    tables: [{ sourceTable, sourceKeys: keys, preservedKeys: keys, heldKeys: [], structureOnlyKeys: [] }],
    money: [], fiscal: [], media: [], parity: [],
  };
}

test("CA-X1-3 · a virada lê as duas reconciliações persistidas e preserva as contagens da principal", async () => {
  class BatchRepository extends InMemoryLegacyReconciliationRepository {
    complete = false;
    alterCounts = false;

    async readBatchReports(tenant: string, batchId: string) {
      const rows = await this.list(tenant, batchId);
      if (this.alterCounts) {
        const primaryCounts = rows.find(row => row.report_version === "legacy_reconciliation@1" && row.dimension === "counts")!;
        primaryCounts.result = { data: { tables: [] }, blockers: [] };
      }
      return { rows, complete: this.complete, expectedVersions: ["legacy_reconciliation@1", LEGACY_RECONCILIATION_M06_VERSION] };
    }
  }
  const repository = new BatchRepository();
  const reconciliation = new reconciliationService.LegacyReconciliationService(repository);
  let reconciliationReads = 0;
  let hasWriteLock = true;
  let hasT0 = true;
  let hasRehearsal = true;
  const source = {
    async readUnderLock() {
      return {
        phase: { identity, content: "BEFORE_OPEN" as const, importBatchId: batchId },
        t0: hasT0 ? { identity, content: "2027-01-01T03:42:15.271Z" } : undefined,
        writeLock: hasWriteLock ? { identity, content: { held: true } } : undefined,
        rehearsal: hasRehearsal ? { identity, content: {
          execution_ref: "execution-a", phase_durations_ms: [32, 68],
          tests_and_acceptance_ms: 10, agreed_window_ms: 500,
        } } : undefined,
      };
    },
    async readCombinedReconciliation(_unit: object, tenant: string, boundIdentity: typeof identity, boundBatchId: string) {
      reconciliationReads += 1;
      assert.equal(boundBatchId, batchId);
      assert.equal(tenant, tenantId);
      return reconciliationService.readCombinedCutoverReconciliation(
        await repository.readBatchReports(tenant, boundBatchId), boundIdentity, boundBatchId,
      );
    },
  };
  const input = {
    tenantId, identity, unitOfWork: {}, expectedPhase: "BEFORE_OPEN", stage: "T-7",
  } as const;
  const dryRun = () => runCutoverDryRun(source, input);

  await reconciliation.generate(tenantId, null, snapshot("veiculos_apresentar", ["p1"]));
  assert.equal((await dryRun()).report.gates.gate_05.passed, false);
  repository.complete = true;
  assert.equal((await dryRun()).report.gates.gate_05.passed, false);
  repository.complete = false;
  await reconciliation.generate(tenantId, null, {
    ...snapshot("m06:leilao_nome:trabalho", ["a1", "a2"]),
    reportVersion: LEGACY_RECONCILIATION_M06_VERSION,
  });
  assert.equal((await dryRun()).report.gates.gate_05.passed, false);
  repository.complete = true;
  const result = await dryRun();
  assert.equal(result.status, "measured");
  assert.equal(result.report.gates.gate_05.passed, true);
  assert.equal(result.report.summary?.source_count, "1");
  assert.equal(result.report.summary?.target_count, "1");
  assert.equal(result.report.gates.gate_03.passed, false);
  assert.equal(result.report.gates.gate_04.passed, false);

  assert.equal(reconciliationReads, 4);

  hasWriteLock = false;
  const unlocked = await dryRun();
  assert.equal(unlocked.status, "blocked");
  assert.equal(unlocked.reason, "write_lock_missing");
  assert.equal(unlocked.report.gates.gate_05.passed, false);
  assert.equal(unlocked.report.summary?.status, "blocked");
  for (const key of ["source_count", "target_count", "held_count", "structure_only_count"] as const) {
    assert.equal(unlocked.report.summary?.[key], undefined, key);
  }
  assert.deepEqual(unlocked.report.gates.gate_01, { passed: false, reason: "legacy_write_freeze_probe_missing" });
  assert.equal(reconciliationReads, 4);
  assert.equal(unlocked.report.gates.gate_03.passed, false);
  assert.equal(unlocked.report.gates.gate_04.passed, false);
  assert.ok(unlocked.report.blockers.includes("write_lock_missing"));
  assert.deepEqual(await readCutoverState(source, input), { status: "blocked", reason: "write_lock_missing" });

  hasT0 = false;
  hasRehearsal = false;
  const incomplete = await dryRun();
  assert.equal(incomplete.report.gates.gate_05.passed, false);
  assert.equal(reconciliationReads, 4);
  for (const reason of ["t0_missing", "write_lock_missing", "rehearsal_measurement_missing"]) {
    assert.ok(incomplete.report.blockers.includes(reason), reason);
  }

  hasWriteLock = hasT0 = hasRehearsal = true;
  repository.alterCounts = true;
  assert.equal((await dryRun()).report.gates.gate_05.passed, false);
  assert.equal(reconciliationReads, 5);
});


test("J1-3 · o comando lê o estado na transação e bloqueia a leitura do lote sem a trava dos escritores", async () => {
  const repository = new InMemoryLegacyReconciliationRepository();
  const service = new reconciliationService.LegacyReconciliationService(repository);
  await service.generate(tenantId, null, snapshot("veiculos_apresentar", ["p1"]));
  await service.generate(tenantId, null, {
    ...snapshot("m06:leilao_nome:trabalho", ["a1", "a2"]),
    reportVersion: LEGACY_RECONCILIATION_M06_VERSION,
  });
  const saved = await repository.list(tenantId, batchId);
  const reads: string[] = [];
  const tx = {
    async $executeRaw(_sql: TemplateStringsArray, id: string) {
      assert.equal(id, tenantId);
      reads.push("contexto");
      return 1;
    },
    async $queryRaw(_sql: TemplateStringsArray, id: string) {
      assert.equal(id, tenantId);
      reads.push("estado");
      return [{ ...identity, phase: "BEFORE_OPEN", import_batch_id: batchId, t0: null, rehearsal_measurement: null }];
    },
    legacyImportBatch: {
      async findFirst({ where }: { where: unknown }) {
        assert.deepEqual(where, { tenant_id: tenantId, id: batchId });
        reads.push("lote");
        return {
          state: "done",
          checkpoint: { expectedReconciliationVersions: ["legacy_reconciliation@1", LEGACY_RECONCILIATION_M06_VERSION] },
          reconciliation_results: saved,
        };
      },
    },
  };
  const client = {
    async $transaction(work: (tx: unknown) => unknown, options: unknown) {
      assert.deepEqual(options, { isolationLevel: "RepeatableRead" });
      return work(tx);
    },
  } as unknown as Parameters<typeof runCutoverCommand>[0];
  const report = await runCutoverCommand(client, { tenantId, stage: "T0", identity });
  assert.deepEqual(reads, ["contexto", "estado"]);
  assert.equal(report.status, "blocked");
  assert.equal(report.gates.gate_05.passed, false);
  assert.equal(report.summary?.status, "blocked");
  for (const key of ["source_count", "target_count", "held_count", "structure_only_count"] as const) {
    assert.equal(report.summary?.[key], undefined, key);
  }
  assert.deepEqual(report.gates.gate_01, { passed: false, reason: "legacy_write_freeze_probe_missing" });
  for (const reason of ["write_lock_missing", "t0_missing", "rehearsal_measurement_missing"]) {
    assert.ok(report.blockers.includes(reason), reason);
  }
  assert.equal(report.gates.gate_03.passed, false);
  assert.equal(report.gates.gate_04.passed, false);
});

test("J1-3 · o executável recusa a ação real antes de ler a solicitação ou conectar", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/legacy-import/cutover.ts", "--execute"], {
    encoding: "utf8", env: { ...process.env, DATABASE_URL: "" }, timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stderr.trim(), "cutover_execute_unavailable");
  assert.equal(result.stdout.trim(), "");
});
