import assert from "node:assert/strict";
import test from "node:test";

import { acceptVehicleConnectNotice, processVehicleConnectNotice, reconcileVehicleApplicationFee, recoverVehicleConnectNoticePage, type VehicleNoticeRecovery, type VehicleNoticeReprocessor } from "../src/modules/impound-payments/vehicle-connect-notice.service.js";
import type { VehicleDirectAttempt } from "../src/modules/impound-payments/vehicle-direct-charge.service.js";

const scope = { tenantId: "empresa", environment: "test", accountId: "acct_Empresa" } as const;
const notice = { ...scope, id: "evt_Exemplo", objectId: "pi_Exemplo", kind: "payment_intent.succeeded", destination: "connected" } as const;

test("T-9 · confirmação de entrada ocorre depois de persistir o aviso verificado", async () => {
  let accepted = 0;
  const inbox = {
    resolveHistoricalScope: async () => scope,
    async accept() { accepted++; },
  };
  const verify = async (body: Uint8Array, signature: string) =>
    signature === "fixture-válida" && body[0] === 32 ? notice : null;
  const body = new TextEncoder().encode(" {}");
  assert.equal(await acceptVehicleConnectNotice(inbox, verify, { kind: "connected", environment: "live" }, body, "fixture-válida"), "invalid");
  assert.equal(accepted, 0);
  assert.equal(await acceptVehicleConnectNotice(inbox, verify, { kind: "connected", environment: "test" }, body, "fixture-válida"), "accepted");
  assert.equal(accepted, 1);
  await assert.rejects(acceptVehicleConnectNotice({
    ...inbox, accept: async () => { throw new Error("banco indisponível"); },
  }, verify, { kind: "connected", environment: "test" }, body, "fixture-válida"), { message: "banco indisponível" });
});

test("T-9 · pagamento confirmado e taxa pendente ainda não são margem recebida", () => {
  const attempt = { ...scope, marginCents: 250 } as VehicleDirectAttempt;
  const fee = {
    ...scope, chargeId: "ch_Exemplo", feeId: "fee_Exemplo", balanceTransactionId: "txn_Exemplo",
    amountCents: 250, refundedCents: 0, currency: "brl", balanceStatus: "available",
  } as const;
  assert.deepEqual(reconcileVehicleApplicationFee(attempt, fee.chargeId, 250, null), { state: "pending", receivedCents: 0 });
  assert.deepEqual(reconcileVehicleApplicationFee(attempt, fee.chargeId, 250, { ...fee, balanceStatus: "pending" }),
    { state: "pending", receivedCents: 0 });
  assert.deepEqual(reconcileVehicleApplicationFee(attempt, fee.chargeId, 250, fee), { state: "received", receivedCents: 250 });
  assert.deepEqual(reconcileVehicleApplicationFee(attempt, fee.chargeId, 150, { ...fee, refundedCents: 100 }),
    { state: "received", receivedCents: 150 });
});

test("T-9 · reconsulta separa charge aplicada da fee, retoma falha e valida a conta histórica", async () => {
  const attempt = { ...scope, id: "tentativa", marginCents: 250, amountCents: 10350 } as VehicleDirectAttempt;
  const charge = { ...scope, attemptId: attempt.id, intentId: "pi_Exemplo", chargeId: "ch_Exemplo",
    currency: "brl", amountCents: 10350, paidAt: new Date("2027-01-01T12:00:00Z") };
  const fee = { ...scope, chargeId: charge.chargeId, feeId: "fee_Exemplo", balanceTransactionId: "txn_Exemplo",
    amountCents: 250, refundedCents: 0, currency: "brl", balanceStatus: "available" } as const;
  const payments = new Set<string>();
  const decisions: string[] = [];
  let reconciled = 0;
  const store: VehicleNoticeReprocessor = {
    find: async () => ({ ...notice, scope }),
    findAttempt: async () => ({ attempt, providerIntentId: charge.intentId }),
    async finish(_scope, _id, outcome) { decisions.push(outcome); },
    async apply(_attempt, fact) { payments.add(fact.chargeId); return "applied"; },
    async reconcile(_attempt, _charge, observed) {
      if (!observed) return "pending";
      reconciled++;
      return "processed";
    },
  };

  assert.equal(await processVehicleConnectNotice(store, async () => ({ kind: "unpaid" }), scope, notice.id), "processed");
  assert.equal(payments.size, 0);
  assert.equal(await processVehicleConnectNotice(store, async () => ({
    kind: "captured", charge: { ...charge, accountId: "acct_Outra" }, fee,
  }), scope, notice.id), "review");
  assert.equal(payments.size, 0);
  assert.equal(await processVehicleConnectNotice(store, async () => ({ kind: "captured", charge, fee: null }), scope, notice.id), "pending");
  assert.equal(payments.size, 1);
  assert.equal(reconciled, 0);
  await assert.rejects(processVehicleConnectNotice(store, async () => { throw new Error("consulta indisponível"); }, scope, notice.id));
  assert.deepEqual(decisions, ["processed", "review", "pending"]);
  assert.equal(await processVehicleConnectNotice(store, async () => ({ kind: "captured", charge, fee }), scope, notice.id), "processed");
  assert.equal(payments.size, 1);
  assert.equal(reconciled, 1);
});

test("T-9 · página de recuperação só avança com os avisos gravados na mesma conta", async () => {
  const saved: string[] = [];
  const recovery: VehicleNoticeRecovery = {
    readCursor: async () => "anterior",
    async savePage(_scope, previous, next, notices) {
      assert.equal(previous, "anterior");
      saved.push(next, ...notices.map(event => event.scope.accountId));
      return true;
    },
  };
  assert.equal(await recoverVehicleConnectNoticePage(recovery, async () => ({
    next: "posterior", notices: [{ ...notice, accountId: "acct_Outra" }],
  }), scope), "review");
  assert.deepEqual(saved, []);
  assert.equal(await recoverVehicleConnectNoticePage(recovery, async (_scope, cursor, limit) => {
    assert.equal(cursor, "anterior");
    assert.equal(limit, 100);
    return { next: "posterior", notices: [notice] };
  }, scope), "saved");
  assert.deepEqual(saved, ["posterior", scope.accountId]);
});
