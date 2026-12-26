import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

test("T-A-01: quitação exige poder, escrita financeira e tela; cada ausência dá 403 antes do serviço", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${randomUUID()}/charges/settle`;
    const all = ["charging:settle", "financial_entries:create", "screen:impound_settlement"];
    for (const omitted of all) {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": "tenant_admin", "x-permissions": all.filter((key) => key !== omitted).join(",") }, body: "{}" });
      assert.equal(response.status, 403, `sem ${omitted}`);
    }
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": "tenant_admin", "x-permissions": all.join(",") }, body: "{}" });
    assert.notEqual(response.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-A-02: POST settle preserva allowlist, agregados no topo e settlement objeto/null na projeção HTTP real", async () => {
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const receipt = { version: 1, settlementId: ids[0], processId: ids[1], titleId: ids[2], entryId: ids[3], accountId: ids[4], paymentMethod: "cash", amount: "123.45", currency: "BRL", paidAt: "2026-12-25T12:00:00.000Z", partyName: "Responsável", lines: [], settledTotal: "123.45", settledCount: 1, estornoCount: 0, chargeIds: [], tenant_id: "dado-interno" };
  let zero = false;
  const resolver = async () => ({ settle: async () => zero
    ? { kind: "reconciliation", settledTotal: "0.00", settledCount: 1, estornoCount: 0, chargeIds: [] }
    : { kind: "settlement", replayed: false, receipt }, getSettlementReceiptDetail: async () => ({ receipt, reversal: null }) }) as unknown as import("../src/modules/charging/charge.service.js").ChargeService;
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter(resolver));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${ids[1]}/charges/settle`;
    const headers = { "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": "tenant_admin", "x-permissions": "charging:settle,financial_entries:create,screen:impound_settlement" };
    const response = await fetch(url, { method: "POST", headers, body: "{}" });
    assert.equal(response.status, 200);
    const { data } = await response.json() as { data: Record<string, any> };
    assert.deepEqual(Object.keys(data).sort(), ["chargeIds", "estornoCount", "replayed", "settledCount", "settledTotal", "settlement"].sort());
    assert.deepEqual(Object.keys(data.settlement).sort(), ["id", "titleId", "entryId", "accountId", "paymentMethod", "amount", "currency", "paidAt"].sort());
    assert.equal(data.settlement.entryId, ids[3]);
    assert.equal(data.settledTotal, "123.45");
    const detailUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${ids[1]}/settlement-receipt/${ids[0]}`;
    const readKeys = ["impound:read", "screen:financial_receipt_detail"];
    for (const omitted of readKeys) {
      const denied = await fetch(detailUrl, { headers: { ...headers, "x-permissions": readKeys.filter((key) => key !== omitted).join(",") } });
      assert.equal(denied.status, 403, `detalhe sem ${omitted}`);
    }
    const detail = await fetch(detailUrl, { headers: { ...headers, "x-permissions": readKeys.join(",") } });
    assert.equal(detail.status, 200);
    const detailBody = await detail.json() as { data: Record<string, unknown> };
    assert.equal(detailBody.data.id, ids[0]);
    assert.equal(detailBody.data.entryId, ids[3]);
    assert.equal(detailBody.data.paidAmount, "123.45");
    assert.equal(detailBody.data.tenant_id, undefined);
    zero = true;
    const reconciled = await fetch(url, { method: "POST", headers, body: "{}" });
    assert.equal(reconciled.status, 200);
    const result = await reconciled.json() as { data: Record<string, unknown> };
    assert.equal(result.data.settlement, null);
    assert.deepEqual(Object.keys(result.data).sort(), Object.keys(data).sort());
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
