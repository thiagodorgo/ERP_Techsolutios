import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PayoutError } from "../src/modules/payouts/payout.types.js";

// T-21 (B-LEG-M05-03 F3) — `payouts:reconcile` por papel na rota de escrita do estorno/retorno:
// tenant_admin e finance reconciliam; manager/auditor/operator/inventory/field_technician/support
// são recusados com 403 antes de tocar o serviço. (Modo memory: a permissão resolve do catálogo.)

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const intentId = randomUUID();
const body = {
  paymentRef: "ch_refund", currency: "BRL", accumulatedCents: 10_250, confirmedAt: "2026-12-28T12:00:00Z",
  evidenceRef: "evi-1", obligationKey: "org:ob", expectedCents: 10_250, recipientCredits: [], state: "PAID",
};

test("T-21 · payouts:reconcile: tenant_admin/finance chegam ao serviço; demais papéis levam 403", async () => {
  const [{ default: express }, { createPayoutRouter }, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("express"), import("../src/modules/payouts/payout.routes.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const tenantId = randomUUID(), userId = randomUUID(), chargeId = randomUUID();
  const refunds: unknown[] = [];
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createPayoutRouter(undefined, undefined, undefined, async () => {
    // Serviço de reconciliação trocado: se a requisição chegar aqui é porque passou pela permissão.
    const stub = {
      reconcile: async (_actor: unknown, _id: string, _b: unknown) => {
        throw new PayoutError(404, "not_found", "stub resolve");
      },
    };
    return {
      ...stub,
      requestRefund: async (_actor: unknown, id: string, input: unknown) => {
        refunds.push({ id, input });
        return { status: "CREATED", refundId: chargeId, totalCents: 5000n };
      },
    } as never;
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts`;
  const refund = { refundRef: "pedido-1", reason: "Cancelamento confirmado", amountCents: 5000 };
  const post = async (role: Role, path = `/reconciliation/${intentId}`, data: unknown = body) => {
    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "conferencia@example.invalid", roles: [role] });
    const response = await fetch(url + path, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(data),
    });
    await response.text();
    return response.status;
  };
  try {
    for (const role of ["tenant_admin", "finance"] as const) {
      assert.equal(await post(role), 404, `${role} deve passar a permissão e chegar ao serviço (stub responde 404)`);
    }
    for (const role of ["manager", "auditor", "operator", "inventory", "field_technician", "support"] as const) {
      assert.equal(await post(role), 403, `${role} deve ser recusado por faltar payouts:reconcile`);
    }
    const refundPath = `/charges/${chargeId}/refunds`;
    assert.equal(await post("operator", refundPath, refund), 403);
    assert.equal(await post("finance", refundPath, { ...refund, amountCents: 5.5 }), 422);
    assert.equal(await post("finance", refundPath, { ...refund, parts: [] }), 422);
    assert.equal(await post("finance", refundPath, refund), 202);
    assert.deepEqual(refunds, [{ id: chargeId, input: { ...refund, amountCents: 5000n } }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});