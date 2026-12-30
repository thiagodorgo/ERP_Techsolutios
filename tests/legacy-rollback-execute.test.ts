import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { finalizeWithMeasurement } from "../src/modules/legacy-import/rollback.controller.js";
import { executeBeforeOpenRollback, LegacyRollbackConflict, type RollbackExecutePorts } from "../src/modules/legacy-import/rollback.service.js";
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

test("JP-5 · operação de volta exige papel de plataforma além da permissão", async (t) => {
  const [{ createLegacyRollbackRouter }, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("../src/modules/legacy-import/rollback.routes.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const app = express();
  const tenantUser = randomUUID();
  const platformUser = randomUUID();
  const calls: string[] = [];
  app.use(express.json(), attachAuthenticatedActor());
  app.use(createLegacyRollbackRouter(async () => ({
    async readState() { throw new Error("unneeded_read"); },
    async executeBeforeOpen(_tenant, _batch, _rollback, context) {
      calls.push(context.actorUserId);
      return { status: "executed" };
    },
  }), {
    async resolveAuthorization({ userId }) {
      return {
        roles: [userId === platformUser ? "platform_admin" : "tenant_admin"],
        permissions: ["platform:legacy-import:run"],
        source: "persistent_rbac",
      };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const rollbackId = randomUUID();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/batches/${scope.importBatchId}/rollback/${rollbackId}/execute-before-open`;
  async function post(userId: string, role: string) {
    const token = await signAccessToken({
      user_id: userId, tenant_id: scope.tenantId, email: "fixture@example.invalid", roles: [role],
    });
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ reasonCode: "legacy_rollback_executed" }),
    });
    return { status: response.status, body: await response.json() as { error?: { reason?: string } } };
  }
  const denied = await post(tenantUser, "tenant_admin");
  assert.deepEqual([denied.status, denied.body.error?.reason], [403, "platform_role_required"]);
  assert.deepEqual(calls, []);
  assert.equal((await post(platformUser, "platform_admin")).status, 200);
  assert.deepEqual(calls, [platformUser]);
});

test("concluir mede de novo só quando falta a conciliação, e a diferença mantém a volta pendente", async () => {
  const pending = new LegacyRollbackConflict("legacy_rollback_reconciliation_pending");
  const attempt = async (answers: (Error | "ok")[], measured = true) => {
    const calls: string[] = [];
    const finalize = async () => { calls.push("concluir"); const next = answers.shift()!; if (next !== "ok") throw next; return next; };
    const result = await finalizeWithMeasurement(finalize, measured ? async () => { calls.push("medir"); } : undefined).catch((error: Error) => error);
    return { calls, result };
  };
  assert.deepEqual(await attempt(["ok"]), { calls: ["concluir"], result: "ok" });
  assert.deepEqual(await attempt([pending, "ok"]), { calls: ["concluir", "medir", "concluir"], result: "ok" });
  assert.deepEqual(await attempt([pending, pending]), { calls: ["concluir", "medir", "concluir"], result: pending });
  assert.deepEqual(await attempt([pending], false), { calls: ["concluir"], result: pending });
  const other = new LegacyRollbackConflict("legacy_rollback_invalid_transition");
  assert.deepEqual(await attempt([other]), { calls: ["concluir"], result: other });
});

test("a rota de concluir mede pela organização e pela pessoa da sessão; as outras não medem", async (t) => {
  const [{ createLegacyRollbackRouter }, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("../src/modules/legacy-import/rollback.routes.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const platformUser = randomUUID();
  const rollbackId = randomUUID();
  const measured: unknown[] = [];
  const app = express();
  app.use(express.json(), attachAuthenticatedActor(), createLegacyRollbackRouter(async () => ({
    async readState() { throw new Error("unused"); },
    async executeBeforeOpen() { throw new Error("unused"); },
    async executeAfterOpen(_tenant, _batch, _rollback, { eventType }) {
      if (measured.length === 0) throw new LegacyRollbackConflict("legacy_rollback_reconciliation_pending");
      return { phase: "AFTER_OPEN", status: eventType } as never;
    },
    async remeasureReconciliation(...args) { measured.push(args); },
  }), {
    async resolveAuthorization() { return { roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], source: "persistent_rbac" }; },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const token = await signAccessToken({ user_id: platformUser, tenant_id: scope.tenantId, email: "fixture@example.invalid", roles: ["platform_admin"] });
  const post = async (path: string) => (await fetch(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/batches/${scope.importBatchId}/rollback/${rollbackId}/${path}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ reasonCode: "fixture", clientActionId: "acao_1" }),
    })).status;
  assert.equal(await post("capture-after-open"), 409);
  assert.deepEqual(measured, []);
  assert.equal(await post("finalize-after-open"), 200);
  assert.deepEqual(measured, [[scope.tenantId, scope.importBatchId, rollbackId, platformUser]]);
});

function makePorts(mode: string, ledger = approvedLedger, batchId = scope.importBatchId) {
  const calls: string[] = [];
  const ports: RollbackExecutePorts = {
    readEvents: async () => ledger,
    append: async (eventType) => {
      calls.push(`append:${eventType}`);
    },
    readCurrentCutover: async () => ({ mode, batchId, phase: "BEFORE_OPEN" }),
    revalidateApprovals: async () => true,
    markBatchRolledBack: async () => {
      calls.push("markBatch");
    },
    deactivateCutover: async () => {
      calls.push("deactivate");
    },
  };
  return { ports, calls };
}

test("G4 · F1 executa a volta sem registrar atos do gestor ou do responsável técnico", async () => {
  const { ports, calls } = makePorts("FROZEN_FOR_LOAD");
  await executeBeforeOpenRollback(ports, scope);
  assert.deepEqual(calls, [
    "append:PREOPEN_EXECUTED", "markBatch", "deactivate",
  ]);
});

test("JP-7 · F1 recusa a volta de um lote diferente do corrente", async () => {
  const { ports, calls } = makePorts("FROZEN_FOR_LOAD", approvedLedger, "other-batch");
  await assert.rejects(() => executeBeforeOpenRollback(ports, scope), /legacy_rollback_batch_conflict/);
  assert.deepEqual(calls, []);
});

test("A-06 · F1 recusa se a alçada dos carimbos não for confirmada no ato", async () => {
  const { ports, calls } = makePorts("FROZEN_FOR_LOAD");
  ports.revalidateApprovals = async () => false;
  await assert.rejects(() => executeBeforeOpenRollback(ports, scope), /legacy_rollback_not_approved/);
  assert.deepEqual(calls, []);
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
    append: async (eventType) => {
      calls.push(`append:${eventType}`);
      if (eventType === "PREOPEN_EXECUTED") throw new Error("ledger_failed");
    },
    readCurrentCutover: async () => ({
      mode: "FROZEN_FOR_LOAD", batchId: scope.importBatchId, phase: "BEFORE_OPEN",
    }),
    revalidateApprovals: async () => true,
    markBatchRolledBack: async () => { calls.push("markBatch"); },
    deactivateCutover: async () => { calls.push("deactivate"); },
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
test("T5 · leitura da volta usa a sessão e só descreve indisponibilidade ao operador autorizado", async (t) => {
  const [{ createLegacyRollbackRouter }, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("../src/modules/legacy-import/rollback.routes.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const users = { noRead: randomUUID(), viewer: randomUUID(), operator: randomUUID() };
  const reads: Array<[string, string]> = [];
  const app = express();
  app.use(attachAuthenticatedActor(), createLegacyRollbackRouter(async () => ({
    async readState() { throw new Error("unused"); },
    async executeBeforeOpen() { throw new Error("unused"); },
    async readCurrent(tenantId, actorUserId) {
      reads.push([tenantId, actorUserId]);
      return {
        batchId: scope.importBatchId, rollbackId: scope.rollbackId, actions: ["CAPTURE"],
        state: { phase: "AFTER_OPEN", status: "WRITES_FROZEN", captured: 0, confirmed: 0 },
        events: [{ kind: "WRITES_FROZEN", when: "2026-12-29T15:44:12Z", decision: null, factRef: null, destinationConfirmed: false }],
        pending: { code: "legacy_rollback_finance_pending", message: "Aguardando carimbo do Financeiro." },
        operationsUnavailable: true,
      };
    },
  }), {
    async resolveAuthorization({ userId }) {
      return { roles: [userId === users.operator ? "platform_admin" : "finance"],
        permissions: userId === users.noRead ? [] : ["legacy_import:read", "screen:tenant.legacyRollback", "platform:legacy-import:run"],
        source: "persistent_rbac" };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/legacy-import/rollback/current";
  async function get(userId: string) {
    const token = await signAccessToken({
      user_id: userId, tenant_id: scope.tenantId, email: "fixture@example.invalid", roles: ["finance"],
    });
    return fetch(url, { headers: { authorization: "Bearer " + token } });
  }
  const refused = await get(users.noRead);
  assert.equal(refused.status, 403);
  await refused.json();
  assert.deepEqual(reads, []);
  const reader = await get(users.viewer);
  assert.equal(reader.status, 200);
  const { data: readerView } = await reader.json();
  assert.equal(readerView.operationsUnavailableForOperator, false);
  assert.equal(readerView.pending.code, "legacy_rollback_finance_pending");
  assert.ok(!Object.hasOwn(readerView, "operationsUnavailable"));
  const operator = await get(users.operator);
  assert.equal(operator.status, 200);
  const { data: operatorView } = await operator.json();
  assert.equal(operatorView.operationsUnavailableForOperator, true);
  assert.deepEqual(reads, [[scope.tenantId, users.viewer], [scope.tenantId, users.operator]]);
});

test("F1 · autorização, confirmação técnica e conclusão são atos separados", async () => {
  const { advanceBeforeOpenReopening } = await import("../src/modules/legacy-import/rollback.service.js");
  const events = [...approvedLedger, { eventType: "PREOPEN_EXECUTED", metadata: {} }];
  let authorized = false;
  let technicalConfirmed = false;
  const calls: string[] = [];
  const ports = {
    readCurrentCutover: async () => ({ mode: "FROZEN_FOR_ROLLBACK", phase: "BEFORE_OPEN", batchId: scope.importBatchId }),
    readEvents: async () => events,
    revalidateGroupManager: async () => { calls.push("group"); return authorized; },
    verifyTechnicalConfirmation: async (ref: string) => {
      calls.push(ref);
      return technicalConfirmed && ref === "technical_receipt";
    },
    append: async (eventType: string, metadata: Record<string, unknown>) => {
      events.push({ eventType, metadata });
    },
  };
  const confirmation = { eventType: "LEGACY_REOPEN_CONFIRMED", confirmationRef: "technical_receipt" } as const;
  const authorize = { eventType: "LEGACY_REOPEN_AUTHORIZED" } as const;
  const finalize = { eventType: "FINALIZED" } as const;

  await assert.rejects(() => advanceBeforeOpenReopening(ports, scope, confirmation), /legacy_rollback_invalid_transition/);
  assert.deepEqual(calls, []);
  await assert.rejects(() => advanceBeforeOpenReopening(ports, scope, authorize), /legacy_rollback_not_approved/);
  assert.equal(events.at(-1)?.eventType, "PREOPEN_EXECUTED");

  authorized = true;
  assert.equal((await advanceBeforeOpenReopening(ports, scope, authorize)).status, "LEGACY_REOPEN_AUTHORIZED");
  await assert.rejects(() => advanceBeforeOpenReopening(ports, scope, finalize), /legacy_rollback_invalid_transition/);
  await assert.rejects(() => advanceBeforeOpenReopening(ports, scope, confirmation), /legacy_rollback_not_approved/);
  assert.equal(events.at(-1)?.eventType, "LEGACY_REOPEN_AUTHORIZED");

  technicalConfirmed = true;
  await advanceBeforeOpenReopening(ports, scope, confirmation);
  assert.deepEqual(events.at(-1), { eventType: "LEGACY_REOPEN_CONFIRMED", metadata: { confirmationRef: "technical_receipt" } });
  await advanceBeforeOpenReopening(ports, scope, finalize);
  assert.deepEqual(events.slice(-4).map(({ eventType }) => eventType), [
    "PREOPEN_EXECUTED", "LEGACY_REOPEN_AUTHORIZED", "LEGACY_REOPEN_CONFIRMED", "FINALIZED",
  ]);
});