import assert from "node:assert/strict";
import test from "node:test";
import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import { dispatchNextPendingCte, resolveStalledCteDispatch } from "../src/modules/fiscal/cte-dispatch.jobs.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2027-01-10T12:00:00Z");

function gate(open: boolean) {
  const calls: string[] = [];
  return {
    calls,
    async begin(tenantId: string, edge: string) { calls.push(`${tenantId} ${edge}`); return open ? "recibo" : undefined; },
    async complete() { calls.push("baixa"); },
  };
}

function patio(createCharge: () => Promise<unknown>) {
  const row = { id: "linha", tenantId: TENANT, status: "LEASED", attempts: 1, leaseUntil: NOW };
  let pending = true;
  const trace: string[] = [];
  const step = (name: string) => async () => { trace.push(name); return true; };
  return {
    trace,
    repo: {
      async claimNext() { if (!pending) return null; pending = false; return row; },
      async loadContext() { return { intentId: "i", provider: "stripe", method: "pix", platformMarginCents: 0, amountCents: 100, externalReference: "r" }; },
      confirmLease: step("posse"), markDone: step("registro"), reschedule: step("reagenda"), markRetry: step("reagenda"), markFailed: step("falha"),
    },
    ports: { stripe: {
      async ensureCustomer() { trace.push("cliente"); return { customerId: "c" }; },
      async createCharge() { trace.push("cobrança"); return createCharge(); },
    } },
  };
}

test("a cobrança do pátio não chega ao provedor durante a virada", async () => {
  const w = patio(async () => assert.fail("chamou o provedor"));
  const admission = gate(false);
  const result = await runPatioChargeDispatch({ ...w, admission, now: () => NOW } as never);
  assert.equal(result.outcomes.lease_lost, 1);
  assert.deepEqual([w.trace, admission.calls], [[], [`${TENANT} dispatch`]]);
});

test("a cobrança admitida dá baixa no sucesso e guarda o recibo quando o envio é incerto", async () => {
  const sent = gate(true);
  const ok = await runPatioChargeDispatch({ ...patio(async () => ({ chargeId: "ch", status: "pending" })), admission: sent, now: () => NOW } as never);
  assert.equal(ok.outcomes.sent, 1);
  assert.deepEqual(sent.calls, [`${TENANT} dispatch`, "baixa"]);
  const lost = gate(true);
  const retry = await runPatioChargeDispatch({ ...patio(async () => { throw new Error("tempo esgotado"); }), admission: lost, now: () => NOW } as never);
  assert.equal(retry.outcomes.retry, 1);
  assert.deepEqual(lost.calls, [`${TENANT} dispatch`]);
});

test("com a organização congelada a fila não reserva, não gasta tentativa e não confirma a posse", async () => {
  for (const frozen of [true, false]) {
    const writes: string[] = [];
    const state = frozen
      ? { operational_mode: "FROZEN_FOR_LOAD", phase: "BEFORE_OPEN", t0: "2027-01-10T00:00:00.000Z" }
      : { operational_mode: "OPEN", phase: "AFTER_OPEN", t0: "2027-01-10T00:00:00.000Z" };
    const query = async (strings: TemplateStringsArray) => {
      const sql = strings.join("");
      if (sql.includes("legacy_cutover_states")) return [state];
      if (sql.includes("UPDATE patio_charge_outbox")) { writes.push("reserva"); return []; }
      return sql.includes("patio_charge_outbox") ? [{ tenant_id: TENANT }] : [];
    };
    const execute = async (strings: TemplateStringsArray) => {
      if (strings.join("").includes("UPDATE patio_charge_outbox")) writes.push("vencida");
      return 0;
    };
    const client = { $queryRaw: query, $executeRaw: execute, $transaction: (work: (tx: unknown) => unknown) => work({ $queryRaw: query, $executeRaw: execute }) };
    const repo = new PrismaPatioChargeRepository(client as never);
    assert.equal(await repo.claimNext(NOW, 1000), null);
    assert.equal(await repo.confirmLease({ id: TENANT, tenantId: TENANT } as never, { attempt: 1 } as never), false);
    assert.deepEqual(writes, frozen ? [] : ["vencida", "reserva", "reserva"]);
  }
});

test("o conhecimento de transporte respeita a virada na emissão e na retomada", async () => {
  for (const run of [dispatchNextPendingCte, resolveStalledCteDispatch]) {
    const claim = { tenantId: TENANT, documentId: "d", processId: "p", generation: 1 };
    const claimed: string[] = [];
    const repository = {
      claimPending: async () => { claimed.push("reserva"); return claim; }, claimStalled: async () => { claimed.push("reserva"); return claim; },
      markSent: async () => true, markUnknown: async () => true,
    };
    const issuer = { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ kind: "unknown" }) };
    const closed = gate(false);
    await assert.rejects(run(TENANT, { repository, issuer, channelOpen: () => true, admission: closed } as never), { reason: "cutover_in_progress" });
    assert.deepEqual(claimed, []);
    const open = gate(true);
    assert.equal(await run(TENANT, { repository, issuer, channelOpen: () => true, admission: open } as never), "unknown");
    assert.deepEqual(open.calls, [`${TENANT} dispatch`]);
  }
});
