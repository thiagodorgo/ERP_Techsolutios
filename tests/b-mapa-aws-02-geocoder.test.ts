import assert from "node:assert/strict";
import test from "node:test";
import { AmazonLocationGeocoder } from "../src/modules/work-orders/geocoding/amazon-location-geocoder.js";

test("T-G01: geocodificação usa Storage e restringe ao Brasil", async () => {
  let request: unknown;
  const geocoder = new AmazonLocationGeocoder({
    client: { geocode: async (input: unknown) => {
      request = input;
      return { ResultItems: [{ Position: [-46.656, -23.561], MatchScores: { Overall: 1 } }] };
    } },
  });
  assert.deepEqual(await geocoder.geocode({ address: "Rua A", city: "São Paulo" }), {
    longitude: -46.656, latitude: -23.561, source: "amazon-location",
  });
  assert.deepEqual(request, { QueryText: "Rua A, São Paulo", IntendedUse: "Storage", Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR", MaxResults: 1 });
});

test("T-G02: rejeita resultado abaixo do limiar", async () => {
  const geocoder = new AmazonLocationGeocoder({ client: { geocode: async () => ({ ResultItems: [{ Position: [-46.656, -23.561], MatchScores: { Overall: 0.71 } }] }) } });
  assert.equal(await geocoder.geocode({ address: "Rua A" }), null);
});

test("T-G03: falha do cliente vira erro de provedor", async () => {
  const geocoder = new AmazonLocationGeocoder({ client: { geocode: async () => { throw new Error("429"); } } });
  await assert.rejects(() => geocoder.geocode({ address: "Rua A" }), { name: "GeocoderUnavailableError" });
});

test("T-G03: teto impede chamada ao cliente", async () => {
  let calls = 0;
  const geocoder = new AmazonLocationGeocoder({ client: { geocode: async () => { calls++; return {}; } }, consumeCap: async () => false });
  await assert.rejects(() => geocoder.geocode({ address: "Rua A" }, "tenant"), { name: "GeocoderUnavailableError" });
  assert.equal(calls, 0);
});

test("T-G04: produção com geocodificação ligada exige chave AWS", async () => {
  const { envSchema } = await import("../src/config/env.js");
  const result = envSchema.safeParse({ NODE_ENV: "production", GEOCODING_ENABLED: "true", AWS_LOCATION_SERVER_KEY: "" });
  assert.equal(result.success, false);
  assert.ok(!result.success && result.error.issues.some((issue) => issue.message.includes("amazon_location_required_in_production")));
});

test("coordenada sentinela não é aceita", async () => {
  const geocoder = new AmazonLocationGeocoder({ client: { geocode: async () => ({ ResultItems: [{ Position: [0, 0], MatchScores: { Overall: 1 } }] }) } });
  assert.equal(await geocoder.geocode({ address: "Rua A" }), null);
});

test("cliente que ignora cancelamento respeita prazo", async () => {
  const geocoder = new AmazonLocationGeocoder({ client: { geocode: async () => new Promise(() => {}) }, timeoutMs: 20 });
  await assert.rejects(() => geocoder.geocode({ address: "Rua A" }), { name: "GeocoderUnavailableError" });
});

test("resposta de outro país não vira coordenada da OS", async () => {
  const at = (Code3?: string) => new AmazonLocationGeocoder({ client: { geocode: async () => ({ ResultItems: [{ ...(Code3 ? { Address: { Country: { Code3 } } } : {}), Position: [-46.656, -23.561], MatchScores: { Overall: 1 } }] }) } });
  assert.equal(await at("PRY").geocode({ address: "Rua A", city: "São Paulo" }), null);
  assert.ok(await at("BRA").geocode({ address: "Rua A", city: "São Paulo" }));
});
