import assert from "node:assert/strict";
import test from "node:test";
import * as ownerApi from "../portals/owner-portal/src/api.js";

const payer = {
  payerName: "Pessoa de Teste",
  payerDocument: "52998224725",
  phone: "11900000000",
  postalCode: "01001000",
  street: "Rua de Teste",
  number: "12",
  neighborhood: "Centro",
  city: "São Paulo",
  state: "SP",
};

test("CA-4: o cliente registra o pagador com a sessão e somente os campos do formulário", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: { received: true } }),
  );

  const unrelatedFields = { ...payer, processId: "fora-do-contrato", tenantId: "fora-do-contrato" };
  assert.deepEqual(await ownerApi.submitPayer("sessao-de-teste", unrelatedFields), { kind: "ok" });
  assert.equal(fetchMock.mock.callCount(), 1);
  const [path, request] = fetchMock.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.equal(path, "/portal/v1/owner/payer");
  assert.equal(request.method, "POST");
  assert.equal(new Headers(request.headers).get("authorization"), "Bearer sessao-de-teste");
  assert.equal(new Headers(request.headers).get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(String(request.body)), payer);
});

test("CA-4: o cliente distingue sessão expirada, espera e erro sem avançar a jornada", async (t) => {
  const replies = [
    new Response(null, { status: 401 }),
    new Response(null, { status: 429 }),
    new Response(null, { status: 409 }),
    Response.json({ data: { received: false } }),
  ];
  t.mock.method(globalThis, "fetch", async () => {
    const response = replies.shift();
    if (!response) throw new Error("offline");
    return response;
  });

  for (const kind of ["session_invalid", "rate_limited", "error", "error", "error"]) {
    assert.deepEqual(await ownerApi.submitPayer("sessao-de-teste", payer), { kind });
  }
});
