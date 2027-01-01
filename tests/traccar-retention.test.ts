import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import type { PrismaClient } from "@prisma/client";
import { runTrackingRetentionBatch } from "../src/modules/field-location/tracking-retention.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
function harness(failAudit = false, empty = false) {
  const calls: string[] = [];
  const bindings: unknown[][] = [];
  let committed = false;
  const tx = {
    async $executeRaw(strings: TemplateStringsArray) { calls.push(strings.join("?")); return 1; },
    async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const sql = strings.join("?"); calls.push(sql); bindings.push(values);
      if (sql.includes("INSERT INTO tracking_retention_runs")) {
        if (failAudit) throw new Error("audit unavailable");
        return [{ id: "run", cutoff_at: new Date("2026-10-01T00:00:00Z") }];
      }
      if (sql.includes("count(*)")) return [{ receipts: 2n, positions: 1n }];
      if (sql.includes("DELETE FROM traccar_ingress_receipts")) return empty ? [] : [{ id: "receipt" }];
      if (sql.includes("DELETE FROM field_operator_locations")) return empty ? [] : [{ id: "position" }];
      return [];
    },
  };
  const db = { async $transaction(work: (tx: unknown) => Promise<unknown>) {
    const result = await work(tx); committed = true; return result;
  } } as unknown as PrismaClient;
  return { db, calls, bindings, committed: () => committed };
}

test("T-01 nasce desligado, sem abrir transação", async () => {
  const h = harness();
  assert.deepEqual(await runTrackingRetentionBatch(h.db, { tenantId }), { status: "disabled" });
  assert.equal(h.calls.length, 0);
});

test("T-02 rejeita organização inválida e lote fora do limite antes de tocar banco", async () => {
  for (const input of [{ tenantId: "" }, { tenantId, batchSize: 0 }, { tenantId, batchSize: 501 }, { tenantId, batchSize: 1.5 }]) {
    const h = harness();
    await assert.rejects(runTrackingRetentionBatch(h.db, { ...input, enabled: true }));
    assert.equal(h.calls.length, 0);
  }
});

test("T-03 exclusões e registro usam a mesma transação; recibo antes de posição", async () => {
  const h = harness();
  const result = await runTrackingRetentionBatch(h.db, { tenantId, enabled: true, batchSize: 2 });
  assert.equal(result.status, "completed");
  if (result.status !== "completed") return;
  assert.equal(result.deletedReceipts, 1);
  assert.equal(result.deletedPositions, 1);
  assert.equal(result.retainedReceipts, 2);
  assert.equal(result.retainedPositions, 1);
  const receipt = h.calls.findIndex(sql => sql.includes("DELETE FROM traccar_ingress_receipts"));
  const position = h.calls.findIndex(sql => sql.includes("DELETE FROM field_operator_locations"));
  const audit = h.calls.findIndex(sql => sql.includes("INSERT INTO tracking_retention_runs"));
  assert.ok(receipt >= 0 && receipt < position && position < audit);
  assert.equal(h.committed(), true);
});

test("T-04 falha do registro rejeita a transação", async () => {
  const h = harness(true);
  await assert.rejects(runTrackingRetentionBatch(h.db, { tenantId, enabled: true }), /audit unavailable/);
  assert.equal(h.committed(), false);
});

test("T-05 lote vazio ainda registra a execução", async () => {
  const h = harness(false, true);
  const result = await runTrackingRetentionBatch(h.db, { tenantId, enabled: true });
  assert.equal(result.status, "completed");
  if (result.status === "completed") {
    assert.equal(result.deletedPositions, 0);
    assert.equal(result.deletedReceipts, 0);
  }
  assert.equal(h.calls.filter(sql => sql.includes("INSERT INTO tracking_retention_runs")).length, 1);
});

test("T-06 somente o booleano true habilita a rotina", async () => {
  for (const enabled of [false, undefined, "true", 1]) {
    const h = harness();
    const result = await runTrackingRetentionBatch(h.db, { tenantId, enabled: enabled as boolean });
    assert.equal(result.status, "disabled");
    assert.equal(h.calls.length, 0);
  }
});

test("T-07 comando desligado não precisa de conexão com banco", () => {
  for (const flag of ["", "false", "TRUE", "1"]) {
    const output = execFileSync(process.execPath, ["--import", "tsx", "scripts/tracking-retention.ts"], {
      encoding: "utf8", timeout: 10_000,
      env: { ...process.env, DATABASE_URL: "", TRACCAR_RETENTION_ENABLED: flag },
    });
    assert.deepEqual(JSON.parse(output), { status: "disabled" });
  }
});

test("T-08 padrão 100 e máximo 500 chegam como parâmetros ao banco", async () => {
  for (const batchSize of [undefined, 500]) {
    const h = harness();
    await runTrackingRetentionBatch(h.db, { tenantId, enabled: true, batchSize });
    assert.equal(h.bindings.filter(values => values.includes(batchSize ?? 100)).length, 3);
    assert.ok(h.bindings.every(values => values.includes(tenantId)));
  }
});
