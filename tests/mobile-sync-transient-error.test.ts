import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { sendRouteError } from "../src/modules/core-saas/routes/http.js";
import { syncMobileWorkOrderActions } from "../src/modules/mobile/mobile-work-order-sync.js";
import { syncMobileChecklistActions } from "../src/modules/mobile/mobile-checklist-sync.js";
import { syncMobileEvidenceActions } from "../src/modules/mobile/mobile-evidence-sync.js";
import { syncMobileInventoryActions } from "../src/modules/mobile/mobile-inventory-sync.js";

const actor = {
  tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"],
  permissions: ["work_orders:status", "work_orders:update", "checklist_runs:create", "stock_movements:create"],
} as AuthenticatedActor;

// Os serviços são a fronteira de IO: o adaptador real recebe o erro que o banco produziria.
function failingService(error: unknown, calls: string[]) {
  return new Proxy({}, {
    get: (_target, key) => key === "then" ? undefined : async () => { calls.push(String(key)); throw error; },
  });
}

const cases = [
  {
    name: "OS", type: "work_order.status_change",
    status: 503, reason: "sync_busy", message: "O sistema está ocupado. Tente de novo em instantes.",
    payload: { work_order_id: randomUUID(), status: "in_progress" },
    run: (body: unknown, service: object) => syncMobileWorkOrderActions(actor, body, async () => service as never),
  },
  {
    name: "vistoria", type: "checklist.run_create",
    status: 503, reason: "sync_busy", message: "O sistema está ocupado. Tente de novo em instantes.",
    payload: { checklist_id: randomUUID(), local_run_id: randomUUID() },
    run: (body: unknown, service: object) => syncMobileChecklistActions(actor, body, async () => service as never),
  },
  {
    name: "evidência", type: "evidence.work_order_observation",
    status: 503, reason: "sync_busy", message: "O sistema está ocupado. Tente de novo em instantes.",
    payload: { work_order_id: randomUUID(), observation: "Observação de teste" },
    run: (body: unknown, service: object) => syncMobileEvidenceActions(actor, body, async () => service as never, {
      findByClientEvidenceId: async () => undefined,
    } as never),
  },
  {
    name: "material", type: "work_order_material.add",
    status: 500, reason: "unexpected_error", message: "Unexpected error.",
    payload: { work_order_id: randomUUID(), sku: "MATERIAL-TESTE", quantity: 1 },
    run: (body: unknown, service: object) => syncMobileInventoryActions(actor, body, {
      workOrders: service as never,
      inventory: service as never,
      workOrdersModuleEnabled: async () => true,
    }),
  },
];

for (const entry of cases) {
  test(`P-SYNC-P2028 ${entry.name}: timeout retorna ${entry.status} seguro e permite reenviar a mesma ação`, async () => {
    const body = { actions: [{
      client_action_id: randomUUID(), client_evidence_id: randomUUID(), type: entry.type,
      local_created_at: "2026-12-01T12:00:00.000Z", payload: entry.payload,
    }] };
    for (const error of [
      Object.assign(new Error("Transaction expired; internal database details"), { code: "P2028" }),
      { code: "P2010", meta: { code: "55P03" } },
    ]) {
      const calls: string[] = [];
      const attempt = entry.run(body, failingService(error, calls)).then((result) => {
        console.log(`P2028 ${entry.name}: resposta recebida`, {
          summary: result.summary, reasons: result.rejected.map((item) => item.error?.reason),
        });
        return result;
      });
      await assert.rejects(attempt, (failure: unknown) => {
        let status = 0;
        let response: unknown;
        sendRouteError({
          status(value: number) { status = value; return this; },
          json(value: unknown) { response = value; return this; },
        } as never, failure);
        assert.equal(status, entry.status);
        assert.deepEqual(response, { error: {
          code: entry.status === 503 ? "SERVICE_UNAVAILABLE" : "INTERNAL_SERVER_ERROR", reason: entry.reason,
          message: entry.message,
        } });
        return true;
      });
      assert.ok(calls.length > 0, "a ação precisa chegar à fronteira de IO");
    }
    // Reenviar não consulta um recibo de rejeição: a validação do serviço roda novamente.
    const calls: string[] = [];
    const invalid = Object.assign(new Error("Pedido inválido."), {
      statusCode: 400, code: "BAD_REQUEST", reason: "invalid_test_input",
    });
    const response = await entry.run(body, failingService(invalid, calls));
    assert.ok(calls.length > 0);
    assert.equal(response.rejected[0]?.error?.reason, "invalid_test_input");
  });
}

test("P-SYNC-P2028 lote: reenvio preserva a ação anterior e não duplica o efeito", async () => {
  const ids = [randomUUID(), randomUUID()];
  const calls = new Map<string, number>();
  let busy = true;
  const service = {
    async changeStatusWithOutcome(_actor: unknown, id: string) {
      calls.set(id, (calls.get(id) ?? 0) + 1);
      if (id === ids[1] && busy) throw Object.assign(new Error("Transaction expired"), { code: "P2028" });
      return { status: "accepted", workOrder: {
        id, code: "OS-TESTE", title: "Ordem de teste", status: "in_progress", priority: "normal",
        createdAt: new Date("2026-12-01T12:00:00.000Z"), updatedAt: new Date("2026-12-01T12:00:00.000Z"),
      } };
    },
  };
  const body = { actions: ids.map((id) => ({
    client_action_id: randomUUID(), type: "work_order.status_change",
    payload: { work_order_id: id, status: "in_progress" },
  })) };
  await assert.rejects(
    syncMobileWorkOrderActions(actor, body, async () => service as never).then((result) => {
      console.log("P2028 lote: resposta recebida", { summary: result.summary, reasons: result.rejected.map((item) => item.error?.reason) });
      return result;
    }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 503,
  );
  busy = false;
  const result = await syncMobileWorkOrderActions(actor, body, async () => service as never);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.already_applied.length, 1);
  assert.equal(result.rejected.length, 0);
  assert.equal(calls.get(ids[0]!), 1, "a ação anterior ao timeout não deve ser aplicada duas vezes");
  assert.equal(calls.get(ids[1]!), 2, "só a ação sem sucesso é executada novamente");
});
