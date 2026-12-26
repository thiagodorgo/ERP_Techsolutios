import assert from "node:assert/strict";
import test from "node:test";
import { AddressSuggestionsService } from "../src/modules/geo/address-suggestions.service.js";

test("T-A01 e T-A03: limites e falha fechada antes da chamada", async () => {
  let calls = 0;
  const service = new AddressSuggestionsService({ enabled: true, client: { autocomplete: async () => { calls++; return { ResultItems: [{ Title: "Rua A", PlaceId: "x" }] }; } }, consumeCap: async () => false });
  assert.deepEqual(await service.suggest("org-a", "Rua A"), { suggestions: [], reason: "daily_cap" });
  assert.equal(calls, 0);
});

test("T-A02: resposta usa somente rótulos e pedido restrito ao Brasil", async () => {
  let input: unknown;
  const service = new AddressSuggestionsService({ enabled: true, client: { autocomplete: async (value) => { input = value; return { ResultItems: [{ Title: "Rua A", PlaceId: "x" }] }; } }, consumeCap: async () => true });
  assert.deepEqual(await service.suggest("org-a", "Rua A"), { suggestions: [{ suggestionId: "x", label: "Rua A" }] });
  assert.deepEqual(input, { QueryText: "Rua A", Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR", MaxResults: 5 });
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
  const { Writable } = await import("node:stream");
  const { createHttpLogger } = await import("../src/infra/logging/logger.js");
  let logs = "";
  const destination = new Writable({ write(chunk, _encoding, callback) { logs += String(chunk); callback(); } });
  const app = express();
  app.use(createHttpLogger({}, { destination }));
  app.use("/api/v1", createGeoRouter(service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/v1/geo/address-suggestions?q=`;
    const headers = { "x-tenant-id": "tenant-a", "x-user-id": "user-a", "x-role": "manager", "x-permissions": "geographic:read" };
    assert.equal((await fetch(url + "abc", { headers })).status, 400);
    assert.equal((await fetch(url + "a".repeat(201), { headers })).status, 400);
    assert.equal((await fetch(url + "abcd", { headers: { ...headers, "x-permissions": "work_orders:create" } })).status, 403);
    assert.equal((await fetch(url + "abcd", { headers })).status, 200);
    assert.equal(calls, 1);
    assert.equal(logs.includes("abcd"), false);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("T-A03: teto por organização isolado e teto global compartilhado", async () => {
  const { buildAutocompleteCapConsumer } = await import("../src/modules/geo/address-suggestions.service.js");
  const counters = new Map<string, number>();
  const redis = { command: async (_command: string, ...args: readonly string[]) => {
    const key = args[2]!;
    const count = (counters.get(key) ?? 0) + 1;
    counters.set(key, count);
    return count;
  } };
  const consume = buildAutocompleteCapConsumer(redis, 1, 2, () => new Date("2026-12-25T12:00:00Z"), { listYards: async () => ({ items: [], total: 1 }) });
  assert.equal(await consume("org-a"), true);
  assert.equal(await consume("org-a"), false);
  assert.equal(await consume("org-b"), true);
  assert.equal(await consume("org-c"), false);
});

test("cliente HTTP envia apenas a consulta e o filtro de país", async () => {
  const { AmazonLocationClient } = await import("../src/integrations/amazon-location/amazon-location.client.js");
  let body: unknown;
  const client = new AmazonLocationClient({ region: "sa-east-1", serverKey: "test-key", fetchImpl: async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ ResultItems: [{ Title: "Rua A", PlaceId: "x" }] }), { status: 200 });
  } });
  const service = new AddressSuggestionsService({ enabled: true, client, consumeCap: async () => true });
  assert.deepEqual(await service.suggest("org-a", "Rua A"), { suggestions: [{ suggestionId: "x", label: "Rua A" }] });
  assert.deepEqual(body, { QueryText: "Rua A", Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR", MaxResults: 5 });
});

test("P-MAPA-3: teto da organização multiplica pátios ativos", async () => {
  const { buildAutocompleteCapConsumer } = await import("../src/modules/geo/address-suggestions.service.js");
  const counters = new Map<string, number>();
  const redis = { command: async (_command: string, ...args: readonly string[]) => {
    const key = args[2]!; const value = (counters.get(key) ?? 0) + 1; counters.set(key, value); return value;
  } };
  const yards = { listYards: async (input: { active?: boolean }) => { assert.equal(input.active, true); return { items: [], total: 2 }; } };
  const consume = buildAutocompleteCapConsumer(redis, 1, 10, () => new Date("2026-12-25T12:00:00Z"), yards);
  assert.equal(await consume("org-a"), true);
  assert.equal(await consume("org-a"), true);
  assert.equal(await consume("org-a"), false);
});
