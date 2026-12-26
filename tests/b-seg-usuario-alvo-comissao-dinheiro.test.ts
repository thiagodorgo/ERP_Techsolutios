import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import type { CommissionRepository } from "../src/modules/commissions/commission.types.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const a = randomUUID();
const b = randomUUID();
const ab = randomUUID();

function fixture(organizationWide = false) {
  const rows = [a, b, ab].map(id => ({
    id, payeeId: id, createdAt: new Date(), calculationSnapshot: {}, idempotencyKey: id, status: "approved",
    amountCents: "125", settledAt: null as Date | null, settlementRef: "",
  }));
  const select = (_tenant: string, ids: string[]) => rows.filter(row => ids.includes(row.id));
  const credits: string[] = [];
  let scans = 0;
  const unit = {
    findOperatorProfileIdByUser: async () => a,
    lockCommissionPayee: async () => true,
    lockAndReadCalculationsByIds: select,
    evaluateCalculationWorkOrderEligibility: async () => "eligible",
    postStatementCreditInUnit: async (_actor: unknown, input: { sourceId: string }) => {
      credits.push(input.sourceId);
      return { groupId: randomUUID() };
    },
    markCommissionSettled: async (_tenant: string, id: string, settledAt: Date, settlementRef: string) =>
      Object.assign(rows.find(row => row.id === id)!, { settledAt, settlementRef }),
  };
  const repository = {
    findCalculationsByIds: select,
    runCommissionUnit: async (_tenant: string, run: (value: typeof unit) => Promise<unknown>) => run(unit),
    readReconcileScope: async () => {
      scans++;
      return { policies: [], candidates: [] };
    },
  };
  const local = resolveUserAccessScope([]);
  const yardIds = new Set([a]);
  const service = new CommissionService(repository as unknown as CommissionRepository, undefined, async () => ({
    actorScope: { ...local, yardIds, organizationWide },
    scopeOf: (id: string) => ({ ...local, yardIds: new Set(id === ab ? [a,b] : [id]) }),
  }));
  const settle = (...calculationIds: string[]) => service.settleCalculations(actor, { calculationIds });
  const state = () => JSON.stringify({ rows, credits, scans });
  return { settle, service, state, credits, rows };
}

for (const [name, ids] of [
  ["40a", [b]], ["40b", [a, ab]], ["40e", [a, b]], ["prioridade", [ab, b]],
] as const) {
  test("T-USR-" + name + " recusa o lote antes de qualquer crédito", async () => {
    const { settle, state } = fixture();
    const before = state();
    try {
      await assert.rejects(settle(...ids), ids.some(id => id === b)
        ? { statusCode: 404, reason: "calculation_not_found" }
        : { statusCode: 403, reason: "target_not_manageable" });
    } finally {
      assert.equal(state(), before);
    }
  });
}

test("replay invisível equivale ao cálculo ausente mesmo com filtro", async () => {
  const { rows, service, settle } = fixture();
  rows[1]!.settledAt = new Date();
  const missing = await settle(randomUUID()).catch(error => error);
  assert.equal(missing.statusCode, 404);
  for (const payeeId of [undefined, a]) {
    await assert.rejects(service.settleCalculations(actor, { calculationIds: [b], payeeId }),
      { statusCode: 404, reason: missing.reason, code: missing.code, message: missing.message });
  }
});

test("T-USR-40d organização liquida uma vez e reconcilia", async () => {
  const { settle, credits, service } = fixture(true);
  assert.equal((await settle(a,b)).settledCount, 2);
  assert.equal((await settle(a,b)).settledCount, 0);
  assert.deepEqual(credits, [a,b]);
  assert.equal((await service.reconcileCommissions(actor)).created, 0);
});

test("T-USR-40c restrito não inicia a varredura", async () => {
  const { service, state } = fixture();
  const before = state();
  try {
    await assert.rejects(service.reconcileCommissions(actor), { statusCode: 403, reason: "organization_scope_required" });
  } finally {
    assert.equal(state(), before);
  }
});

test("pátio local liquida e a falha de leitura interrompe as duas portas", async () => {
  const { settle, credits } = fixture();
  assert.equal((await settle(a)).settledCount, 1);
  assert.deepEqual(credits, [a]);
  const unavailable = new Error("alcance indisponível");
  const service = new CommissionService({
    findCalculationsByIds: async () => [{ id: a, payeeId: a }],
  } as unknown as CommissionRepository, undefined, async () => { throw unavailable; });
  await assert.rejects(service.settleCalculations(actor, { calculationIds: [a] }), unavailable);
  await assert.rejects(service.reconcileCommissions(actor), unavailable);
});
