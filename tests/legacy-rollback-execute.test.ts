import assert from "node:assert/strict";
import test from "node:test";

import { executeBeforeOpenRollback, type RollbackExecutePorts } from "../src/modules/legacy-import/rollback.service.js";
import {
  assertNoForbiddenRollbackField,
  sanitizeRollbackReason,
  validateRollbackClientActionId,
  validateRollbackRef,
} from "../src/modules/legacy-import/rollback.validators.js";

const scope = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  importBatchId: "00000000-0000-4000-8000-000000000002",
  rollbackId: "rollback_1",
};

const approvedLedger = [
  { eventType: "REQUESTED", metadata: {} },
  { eventType: "PLATFORM_APPROVED", metadata: {} },
  { eventType: "GROUP_APPROVED", metadata: {} },
  { eventType: "PREOPEN_READY", metadata: { rehearsalRef: "rehearsal_1" } },
];

function makePorts(mode: string, ledger = approvedLedger) {
  const calls: string[] = [];
  const ports: RollbackExecutePorts = {
    readEvents: async () => ledger,
    append: async (_scope, eventType) => {
      calls.push(`append:${eventType}`);
    },
    readCurrentMode: async () => mode,
    markBatchRolledBack: async () => {
      calls.push("markBatch");
    },
    deactivateCutover: async () => {
      calls.push("deactivate");
    },
  };
  return { ports, calls };
}

test("F1 executa antes da abertura: finaliza, marca lote e desativa corte na ordem", async () => {
  const { ports, calls } = makePorts("FROZEN_FOR_LOAD");
  await executeBeforeOpenRollback(ports, scope);
  assert.deepEqual(calls, [
    "append:PREOPEN_EXECUTED", "append:LEGACY_REOPEN_AUTHORIZED",
    "append:LEGACY_REOPEN_CONFIRMED", "append:FINALIZED", "markBatch", "deactivate",
  ]);
});

test("F1 recusa fora do congelamento para carga", async () => {
  const { ports, calls } = makePorts("OPEN");
  await assert.rejects(() => executeBeforeOpenRollback(ports, scope), /cutover_not_frozen/);
  assert.deepEqual(calls, []);
});

test("F1 recusa ledger sem aprovação completa", async () => {
  const { ports, calls } = makePorts("FROZEN_FOR_LOAD", [
    { eventType: "REQUESTED", metadata: {} },
  ]);
  await assert.rejects(() => executeBeforeOpenRollback(ports, scope), /legacy_rollback_not_approved/);
  assert.deepEqual(calls, []);
});

test("F1 falha no meio não marca lote nem desativa corte (efeitos só após o ledger)", async () => {
  const ledger = approvedLedger;
  const calls: string[] = [];
  const ports: RollbackExecutePorts = {
    readEvents: async () => ledger,
    append: async (_scope, eventType) => {
      calls.push(`append:${eventType}`);
      if (eventType === "LEGACY_REOPEN_AUTHORIZED") throw new Error("ledger_failed");
    },
    readCurrentMode: async () => "FROZEN_FOR_LOAD",
    markBatchRolledBack: async () => calls.push("markBatch"),
    deactivateCutover: async () => calls.push("deactivate"),
  };
  await assert.rejects(() => executeBeforeOpenRollback(ports, scope), /ledger_failed/);
  assert.ok(!calls.includes("markBatch") && !calls.includes("deactivate"),
    "efeito irreversível não pode ocorrer após falha do ledger");
});

test("DTO da volta: motivo sanitizado, idempotência e denylist", () => {
  assert.deepEqual(sanitizeRollbackReason("legacy_rollback_executed", "  nota válida  "),
    { reasonCode: "legacy_rollback_executed", reasonNote: "nota válida" });
  assert.throws(() => sanitizeRollbackReason("Not Valid!", "x"));
  assert.throws(() => sanitizeRollbackReason("ok", "a".repeat(501)));
  assert.throws(() => sanitizeRollbackReason("ok", "quebra\nlinha"));
  assert.equal(validateRollbackClientActionId("act_1"), "act_1");
  assert.throws(() => validateRollbackClientActionId("bad ref!"));
  assert.equal(validateRollbackRef("rollback_1", "rollback_id"), "rollback_1");
  assert.throws(() => validateRollbackRef("bucket/key", "rollback_id"));
  assert.throws(() => assertNoForbiddenRollbackField({ storageKey: "s3://x" }, ["storageKey"]));
  assertNoForbiddenRollbackField({ reasonCode: "a", reasonNote: "b" }, ["reasonCode", "reasonNote"]);
  assert.throws(() => assertNoForbiddenRollbackField({ token: "t" }, ["token"]));
});