import assert from "node:assert/strict";
import test from "node:test";
import { AddressSuggestionsService } from "../src/modules/geo/address-suggestions.service.js";

test("T-A01 e T-A03: limites e falha fechada antes da chamada", async () => {
  let calls = 0;
  const service = new AddressSuggestionsService({ enabled: true, client: { autocomplete: async () => { calls++; return { ResultItems: [{ Title: "Rua A" }] }; } }, consumeCap: async () => false });
  assert.deepEqual(await service.suggest("org-a", "Rua A"), { suggestions: [], reason: "daily_cap" });
  assert.equal(calls, 0);
});

test("T-A02: resposta usa somente rótulos e pedido restrito ao Brasil", async () => {
  let input: unknown;
  const service = new AddressSuggestionsService({ enabled: true, client: { autocomplete: async (value) => { input = value; return { ResultItems: [{ Title: "Rua A", PlaceId: "x" }] }; } }, consumeCap: async () => true });
  assert.deepEqual(await service.suggest("org-a", "Rua A"), { suggestions: ["Rua A"] });
  assert.deepEqual(input, { QueryText: "Rua A", Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR" });
});

test("T-A03: falha de contador ou provedor não propaga texto", async () => {
  for (const failure of ["cap", "client"]) {
    let calls = 0;
    const service = new AddressSuggestionsService({ enabled: true,
      consumeCap: async () => { if (failure === "cap") throw new Error("segredo digitado"); return true; },
      client: { autocomplete: async () => { calls++; throw new Error("segredo digitado"); } },
    });
    assert.deepEqual(await service.suggest("org-a", "segredo digitado"), { suggestions: [], reason: "unavailable" });
    assert.equal(calls, failure === "cap" ? 0 : 1);
  }
});

test("serviço desligado não acessa contador nem provedor", async () => {
  let calls = 0;
  const service = new AddressSuggestionsService({ enabled: false, consumeCap: async () => { calls++; return true; }, client: { autocomplete: async () => { calls++; return {}; } } });
  assert.deepEqual(await service.suggest("org-a", "Rua A"), { suggestions: [], reason: "disabled" });
  assert.equal(calls, 0);
});

test("T-A01 e T-A03: HTTP valida tamanho e exige permissão", async () => {
  const { default: express } = await import("express");
  const { createGeoRouter } = await import("../src/modules/geo/geo.routes.js");
  let calls = 0;
  const service = new AddressSuggestionsService({ enabled: true, consumeCap: async () => true, client: { autocomplete: async () => { calls++; return { ResultItems: [] }; } } });
  const app = express();
  app.use("/api/v1", createGeoRouter(undefined, service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/v1/geo/address-suggestions?q=`;
    const headers = { "x-tenant-id": "tenant-a", "x-user-id": "user-a", "x-role": "manager", "x-permissions": "work_orders:create" };
    assert.equal((await fetch(url + "abc", { headers })).status, 400);
    assert.equal((await fetch(url + "a".repeat(201), { headers })).status, 400);
    assert.equal((await fetch(url + "abcd", { headers: { ...headers, "x-permissions": "work_orders:read" } })).status, 403);
    assert.equal((await fetch(url + "abcd", { headers })).status, 200);
    assert.equal(calls, 1);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
