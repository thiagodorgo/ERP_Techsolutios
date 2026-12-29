import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import { openCallsWorld } from "./helpers/authority-calls-mundo.js";

const connectionString = process.env.DATABASE_URL;
const accepted = new Date("2026-12-28T12:00:00.000Z");

if (!connectionString) {
  test("B-LEG-M10-02a corrida da confirmação exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-02A-08 dois confirmadores parados na mesma trava: um grava, o outro lê o que foi gravado", async () => {
    const w = await openCallsWorld(connectionString);
    try {
      const unitId = await w.a.unit();
      const people = [await w.a.credential(unitId), await w.a.credential(unitId)];
      const call = await w.a.call({ unitId, credentialId: people[0]!, dispatch: { status: "on_route", acceptedAt: accepted } });
      const { attempts } = await w.admin.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM authority_removal_requests WHERE id = ${call.id}::uuid FOR UPDATE`;
        const attempts = Promise.allSettled(people.map((credentialId, index) => w.calls.confirmArrivalAtomic({
          tenantId: w.a.tenantId, unitIds: [unitId], callRef: call.callRef, credentialId, confirmedAt: new Date(accepted.getTime() + (index + 1) * 60_000),
        })));
        await w.waitBlocked(2);
        return { attempts }; // dentro de um objeto, para a transação não esperar por quem espera por ela
      }, { timeout: 20_000 });
      const results = (await attempts).map((attempt) => {
        assert.equal(attempt.status, "fulfilled");
        return attempt.value;
      });
      assert.deepEqual(results.map((result) => result.kind).sort(), ["already_confirmed", "confirmed"]);
      const winner = results.findIndex((result) => result.kind === "confirmed");
      const confirmedAt = new Date(accepted.getTime() + (winner + 1) * 60_000);
      assert.deepEqual(results.map((result) => "confirmedAt" in result && result.confirmedAt), [confirmedAt, confirmedAt]);
      assert.deepEqual(await w.a.stored(call.id), {
        status: "DISPATCHED", authority_arrival_confirmed_at: confirmedAt, authority_arrival_confirmed_by: people[winner],
      });
      assert.equal((await w.a.audits(call.id)).length, 1);
    } finally {
      await w.close();
    }
  });

  test("T-02A-11 cancelamento em curso ganha da confirmação que o esperava; depois dela, só encerra", async () => {
    const w = await openCallsWorld(connectionString);
    try {
      const unitId = await w.a.unit();
      const credentialId = await w.a.credential(unitId);
      const seed = { unitId, credentialId, dispatch: { status: "on_route", acceptedAt: accepted } };
      const confirm = (callRef: string) => w.calls.confirmArrivalAtomic({ tenantId: w.a.tenantId, unitIds: [unitId], callRef, credentialId, confirmedAt: accepted });
      const cancel = (call: { readonly id: string; readonly workOrderId: string | null }, during?: () => Promise<unknown>) =>
        w.admin.$transaction(async (tx) => {
          // A mesma ordem do cancelamento do produto: a OS e, na mesma transação, o pedido.
          await tx.workOrder.update({
            where: { tenant_id_id: { tenant_id: w.a.tenantId, id: call.workOrderId! } },
            data: { status: "cancelled", financial_cancellation_decision: "keep" },
          });
          await tx.authorityRemovalRequest.update({ where: { tenant_id_id: { tenant_id: w.a.tenantId, id: call.id } }, data: { status: "CANCELLED" } });
          await during?.();
        }, { timeout: 20_000 });

      const cancelledFirst = await w.a.call(seed);
      const race: { late?: Promise<unknown> } = {};
      await cancel(cancelledFirst, async () => {
        race.late = confirm(cancelledFirst.callRef);
        race.late.catch(() => {});
        await w.waitBlocked(1);
      });
      assert.deepEqual(await race.late, { kind: "call_cancelled" });
      assert.deepEqual(await w.a.stored(cancelledFirst.id), { status: "CANCELLED", authority_arrival_confirmed_at: null, authority_arrival_confirmed_by: null });
      assert.equal((await w.a.audits(cancelledFirst.id)).length, 0);

      const confirmedFirst = await w.a.call(seed);
      assert.equal((await confirm(confirmedFirst.callRef)).kind, "confirmed");
      await cancel(confirmedFirst);
      assert.deepEqual(await w.a.stored(confirmedFirst.id), { status: "CANCELLED", authority_arrival_confirmed_at: accepted, authority_arrival_confirmed_by: credentialId });
      assert.deepEqual(await confirm(confirmedFirst.callRef), { kind: "already_confirmed", confirmedAt: accepted });
    } finally {
      await w.close();
    }
  });
}
