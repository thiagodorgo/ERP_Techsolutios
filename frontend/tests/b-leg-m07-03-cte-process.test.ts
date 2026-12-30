import assert from "node:assert/strict";
import test from "node:test";

import {
  confirmCteTransport,
  cteCancellationUncertain,
  loadCteTransportConfirmation,
  requestCteIssue,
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

test("T-16 confirmação envia somente os municípios e a versão que o usuário revisou", async (t) => {
  const origin = { city: "Recife", uf: "PE", ibge: "2611606" };
  const destination = { city: "Olinda", uf: "PE", ibge: "2609600" };
  const fetch = t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.ok(String(input).endsWith("/impound-processes/proc/cte/transport-confirmation"));
    if (init?.method === "PUT") {
      assert.deepEqual(JSON.parse(String(init.body)), { expectedVersion: 0, origin, destination });
      return json({ data: { version: 1, origin, destination, confirmedByUserId: "private" } });
    }
    return json({ data: null });
  });
  assert.equal(await loadCteTransportConfirmation({}, "proc"), null);
  assert.deepEqual(await confirmCteTransport({}, "proc", { version: 0, origin, destination }), { version: 1, origin, destination });
  assert.equal(fetch.mock.callCount(), 2);
});

test("T-16 envia o tomador e a IE com a versão confirmada e mantém a recusa do emissor", async (t) => {
  const origin = { city: "Recife", uf: "PE", ibge: "2611606" };
  const destination = { city: "Olinda", uf: "PE", ibge: "2609600" };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.ok(String(input).endsWith("/impound-processes/proc/cte"));
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      confirmationVersion: 1, origin, destination, recipientRole: "OWNER",
      client_action_id: "action-123", stateRegistration: "123456789",
    });
    return json({ error: { code: "CTE_DISPATCH_CLOSED", reason: "cte_dispatch_closed" } }, 503);
  });
  await assert.rejects(
    requestCteIssue({}, "proc", { version: 1, origin, destination }, "OWNER", "123456789", "action-123"),
    { status: 503, reason: "cte_dispatch_closed" },
  );
});
