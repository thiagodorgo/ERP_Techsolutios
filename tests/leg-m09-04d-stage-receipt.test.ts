import assert from "node:assert/strict";
import test from "node:test";
import { withMobileStageReceipt } from "../src/modules/field-dispatch/mobile-stage-receipt.js";

test("recibo da etapa é persistido na mesma unidade e reenvio não repete efeito", async () => {
  let receipt: any;
  let effects = 0;
  const tx = { mobileActionReceipt: {
    createMany: async ({ data }: any) => { if (receipt) return { count: 0 }; receipt = { ...data }; return { count: 1 }; },
    findUnique: async () => receipt,
    update: async ({ data }: any) => { Object.assign(receipt, data); return receipt; },
  } };
  const input = { tenantId: "org", actorUserId: "ator", clientActionId: "acao", fingerprint: "pedido", dispatchId: "despacho" };
  const effect = async () => { effects++; return { dispatchId: "despacho", workOrderId: "os" }; };
  assert.deepEqual(await withMobileStageReceipt(tx as never, input, effect), { kind: "accepted", dispatchId: "despacho", workOrderId: "os" });
  assert.deepEqual(await withMobileStageReceipt(tx as never, input, effect), { kind: "already_applied", dispatchId: "despacho", workOrderId: "os" });
  assert.equal(effects, 1);
  await assert.rejects(withMobileStageReceipt(tx as never, { ...input, actorUserId: "outro" }, effect), (error: unknown) => (error as {reason?: string}).reason === "idempotency_payload_mismatch");
  assert.equal(effects, 1);
});
