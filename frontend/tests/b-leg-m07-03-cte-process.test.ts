import assert from "node:assert/strict";
import test from "node:test";

import {
  cteCancellationUncertain,
  listCteForProcess,
  requestCteCancellation,
} from "../src/modules/finance/fiscal-documents/cte-process.service";

process.env.VITE_USE_MOCKS = "false";

const row = { id: "cte-01", number: 76, status: "CONFIRMED", issuedAt: null, canCancel: false };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" },
});

test("a consulta de CT-e respeita a capacidade que o servidor declarou", async (t) => {
  t.mock.method(globalThis, "fetch", async (input) => {
    assert.ok(String(input).endsWith("/impound-processes/processo%20de%20teste/cte"));
    return json({ data: [{ ...row, documentType: "CTE", privateField: "fora do contrato" }] });
  });
  assert.deepEqual(await listCteForProcess({}, "processo de teste"), [{ ...row, details: null }]);
});

test("a ficha recebe somente as propriedades do CT-e necessárias ao detalhe", async (t) => {
  const details = {
    totalAmount: "120.00", currency: "BRL", recipientName: "Tomador Exemplo",
    origin: "Campinas/SP", destination: "Curitiba/PR", accessKey: null, yardName: "Pátio Exemplo",
  };
  t.mock.method(globalThis, "fetch", async () => json({
    data: [{ ...row, details: { ...details, privateField: "fora do contrato" } }],
  }));
  assert.deepEqual(await listCteForProcess({}, "processo"), [{ ...row, details }]);
});

test("uma resposta inválida da consulta de CT-e é erro", async (t) => {
  t.mock.method(globalThis, "fetch", async () => json({ data: [{ ...row, canCancel: "false" }] }));
  await assert.rejects(listCteForProcess({}, "processo"), /Documento de transporte inválido/);
});

test("o pedido de cancelamento conserva a identidade e distingue aceitação pendente", async (t) => {
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.ok(String(input).endsWith("/fiscal/documents/cte-01/cancel"));
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      reason: "Cancelamento de teste", client_action_id: "acao-01",
    });
    return json({ data: { id: row.id, status: "CONFIRMED", cancelPending: true } }, 202);
  });
  assert.equal(await requestCteCancellation({}, row.id, "Cancelamento de teste", "acao-01"), "pending");
});

test("emissor fechado tem resposta conhecida, falha de rede mantém o resultado em dúvida", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => json({
    error: { code: "CTE_DISPATCH_CLOSED", reason: "cte_dispatch_closed" },
  }, 503));
  const cancel = () => requestCteCancellation({}, row.id, "Cancelamento de teste", "acao-01");
  await assert.rejects(cancel, (error) => !cteCancellationUncertain(error));
  fetch.mock.mockImplementation(async () => { throw new TypeError("conexão interrompida"); });
  await assert.rejects(cancel, cteCancellationUncertain);
});

test("a resposta sem confirmação nem pendência deixa o resultado em dúvida", async (t) => {
  t.mock.method(globalThis, "fetch", async () => json({ data: { status: "CONFIRMED" } }));
  await assert.rejects(
    requestCteCancellation({}, row.id, "Cancelamento de teste", "acao-01"),
    cteCancellationUncertain,
  );
});
