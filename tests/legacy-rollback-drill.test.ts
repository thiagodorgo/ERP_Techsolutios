import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ROLLBACK_PRE_T0, ROLLBACK_T0 } from "./helpers/rollback-after-open-seed.js";
import { createRollbackDrillMemory } from "./helpers/rollback-drill-memory.js";
import { runAfterOpenDrill, runBeforeOpenDrill } from "./helpers/rollback-drill.js";

// O mesmo percurso que a suíte `-db` roda no PostgreSQL. Aqui ele prova, sem banco, que o ensaio
// chega ao fim pelos serviços do produto: cadeia do ledger, ordem dos atos e releitura.
function drill(reconciledAt?: Date) {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const at = new Date(ROLLBACK_T0);
  const facts = {
    custody: [
      { id: randomUUID(), tenant_id: tenantId, occurred_at: at },
      { id: randomUUID(), tenant_id: tenantId, occurred_at: new Date(ROLLBACK_PRE_T0) },
    ],
    payments: [{ id: randomUUID(), tenant_id: tenantId, provider_paid_at: at, gross_cents: 10_000n }],
    fiscal: [{ id: randomUUID(), tenant_id: tenantId, confirmed_at: at, total_amount: "200.00" }],
    dispatches: [],
  };
  const target = { tenantId, batchId, people: { platform: randomUUID(), group: randomUUID(), finance: randomUUID() } };
  return { db: createRollbackDrillMemory(tenantId, batchId, facts, reconciledAt), target, readPreserved: async () => structuredClone(facts) };
}

test("ensaio antes da abertura chega à conclusão e relê o estado preservado com o ERP fechado", async () => {
  const { db, target, readPreserved } = drill();
  const result = await runBeforeOpenDrill(db, target, readPreserved);
  assert.deepEqual(result.after, result.before);
  assert.ok(result.recoveryMs > 0);
});

test("ensaio depois da abertura chega à conclusão e relê os mesmos fatos com o ERP fechado", async () => {
  const { db, target, readPreserved } = drill();
  const result = await runAfterOpenDrill(db, target, readPreserved);
  assert.equal(result.capture.factRefs.length, 3, "o fato anterior a T0 fica fora");
  assert.equal(result.capture.totalCents, 30_000);
  assert.equal(result.reread.captureDigest, result.capture.captureDigest);
  assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.ledger.map(({ previous_hash }) => previous_hash),
    [null, ...result.ledger.slice(0, -1).map(({ integrity_sha256 }) => integrity_sha256)]);
  assert.ok(result.recoveryMs > 0);
});

test("conciliação medida antes do último destino não conclui a volta", async () => {
  const { db, target, readPreserved } = drill(new Date(ROLLBACK_PRE_T0));
  await assert.rejects(runAfterOpenDrill(db, target, readPreserved), { reason: "legacy_rollback_reconciliation_pending" });
});
