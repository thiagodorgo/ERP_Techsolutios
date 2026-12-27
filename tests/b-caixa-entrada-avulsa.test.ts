import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Server } from "node:http";

const session = "9a1a2a3a-1111-4111-8111-111111111111";
const action = "9a1a2a3a-2222-4222-8222-222222222222";
const registration = { amount: "50.00", reason: "Troco para o dia", brought_by: "Pessoa Exemplo", client_action_id: action };
const registerPath = `/yard-cash-sessions/${session}/cash-ins`;
const reversePath = `/yard-cash-sessions/cash-ins/${action}/reverse`;
const gate = "charging:settle,screen:impound_settlement";
let server: Server;
let url: string;

before(async () => {
  process.env.DATABASE_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
  const { app } = await import("../src/app.js");
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  url = `http://127.0.0.1:${address.port}/api/v1`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

function post(path: string, body: unknown, permissions = `${gate},charging:cash_out`) {
  return fetch(url + path, {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-role": "tenant_admin", "x-user-id": session,
      "x-tenant-id": session, "x-permissions": permissions,
    },
    body: JSON.stringify(body),
  });
}

test("T-03 · registro recusa dados inválidos e campos desconhecidos antes de gravar", async () => {
  const { parseCashIn } = await import("../src/modules/financial-cash-sessions/cash-in.js");
  assert.throws(() => parseCashIn({ ...registration, brought_by: undefined }), { reason: "cash_in_invalid" });
  const invalid = [
    { amount: 0 }, { amount: -1 }, { amount: "1.001" },
    { reason: " ab " }, { brought_by: " a " }, { brought_by: undefined },
    { client_action_id: undefined },
  ];
  for (const patch of invalid) {
    const response = await post(registerPath, { ...registration, ...patch });
    assert.equal(response.status, 422, JSON.stringify(patch));
    assert.equal((await response.json()).error.reason, "cash_in_invalid");
  }
  const unknown = await post(registerPath, { ...registration, receipt: action });
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error.reason, "invalid_body_field");
});

test("T-09 · as duas rotas exigem a permissão existente de movimentar a gaveta", async () => {
  for (const [path, body] of [[registerPath, registration], [reversePath, { reason: "Corrigir valor" }]] as const) {
    const response = await post(path, body, gate);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error.message, /charging:cash_out/);
  }
});
