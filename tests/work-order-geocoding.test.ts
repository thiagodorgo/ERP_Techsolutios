import assert from "node:assert/strict";
import test from "node:test";

import { AmazonLocationClient } from "../src/integrations/amazon-location/index.js";
import { AmazonLocationGeocoder } from "../src/modules/work-orders/geocoding/amazon-location-geocoder.js";
import { buildGeocodeQueryString, GeocoderUnavailableError } from "../src/modules/work-orders/geocoding/geocoder.js";
import { NoopGeocoder } from "../src/modules/work-orders/geocoding/noop-geocoder.js";

const HIT = { ResultItems: [{ Position: [-46.656, -23.561], MatchScores: { Overall: 1 } }] };
function fakeHttp(body: unknown = HIT, status = 200) {
  const calls: Array<{ input: string; init: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ input: String(input), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  const client = new AmazonLocationClient({ region: "sa-east-1", serverKey: "fake-test-key", fetchImpl });
  return { calls, client };
}

test("G1: buildGeocodeQueryString junta partes não-vazias e retorna null quando tudo vazio", () => {
  assert.equal(buildGeocodeQueryString({ address: "Rua A", city: "SP", state: "SP" }), "Rua A, SP, SP");
  assert.equal(buildGeocodeQueryString({ address: "  ", city: null }), null);
  assert.equal(buildGeocodeQueryString({}), null);
});

test("G2: query vazia → null sem tocar o fetch", async () => {
  const { calls, client } = fakeHttp();
  assert.equal(await new AmazonLocationGeocoder({ client }).geocode({ address: "   " }), null);
  assert.equal(calls.length, 0);
});

test("G3/G4: pedido correto e parse lat/lon → número + source", async () => {
  const { calls, client } = fakeHttp();
  const result = await new AmazonLocationGeocoder({ client }).geocode({ address: "Av. Paulista, 1000", city: "São Paulo" });
  assert.deepEqual(result, { latitude: -23.561, longitude: -46.656, source: "amazon-location" });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.input, /\/v2\/geocode\?/);
  assert.equal(calls[0]!.init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { QueryText: "Av. Paulista, 1000, São Paulo", IntendedUse: "Storage", Filter: { IncludeCountries: ["BRA"] }, Language: "pt-BR", MaxResults: 1 });
});

test("G5: resultado vazio → null e cacheia o não encontrado", async () => {
  const { calls, client } = fakeHttp({ ResultItems: [] });
  const geocoder = new AmazonLocationGeocoder({ client, minIntervalMs: 0 });
  assert.equal(await geocoder.geocode({ address: "Rua Inexistente" }, "tenant-a"), null);
  assert.equal(await geocoder.geocode({ address: "Rua Inexistente" }, "tenant-a"), null);
  assert.equal(calls.length, 1);
});

test("G6: cache — query idêntica dispara um único fetch; organizações não compartilham cache", async () => {
  const { calls, client } = fakeHttp();
  const geocoder = new AmazonLocationGeocoder({ client, minIntervalMs: 0 });
  await geocoder.geocode({ address: "Av. Paulista", city: "SP" }, "tenant-a");
  await geocoder.geocode({ address: "Av. Paulista", city: "SP" }, "tenant-a");
  assert.equal(calls.length, 1);
  await geocoder.geocode({ address: "Av. Paulista", city: "SP" }, "tenant-b");
  assert.equal(calls.length, 2);
});

test("G7: chamadas concorrentes não duplicam a mesma busca", async () => {
  const { calls, client } = fakeHttp();
  const geocoder = new AmazonLocationGeocoder({ client, minIntervalMs: 0 });
  const [a, b] = await Promise.all([geocoder.geocode({ address: "A" }, "tenant-a"), geocoder.geocode({ address: "A" }, "tenant-a")]);
  assert.deepEqual(a, b);
  assert.equal(calls.length, 1);
});

test("G7: throttle respeita o intervalo mínimo entre chamadas reais", async () => {
  const { calls, client } = fakeHttp();
  let now = 1000;
  const waits: number[] = [];
  const geocoder = new AmazonLocationGeocoder({ client, minIntervalMs: 60, now: () => now, wait: async (ms) => { waits.push(ms); now += ms; } });
  await geocoder.geocode({ address: "A" }, "tenant-a");
  await geocoder.geocode({ address: "B" }, "tenant-a");
  assert.deepEqual(waits, [60], "segunda chamada deve esperar o intervalo mínimo");
  assert.equal(calls.length, 2);
});

test("resposta malformada não produz coordenadas", async () => {
  const { client } = fakeHttp({ ResultItems: [{ Position: {}, MatchScores: { Overall: 1 } }] });
  assert.equal(await new AmazonLocationGeocoder({ client }).geocode({ address: "A" }), null);
});

test("G8/G9: 429 e 500 do provedor → GeocoderUnavailableError", async () => {
  for (const status of [429, 500]) {
    await assert.rejects(() => new AmazonLocationGeocoder({ client: fakeHttp({}, status).client }).geocode({ address: "A" }), GeocoderUnavailableError);
  }
});

test("R3: fetch pendurado que respeita o abort vira GeocoderUnavailableError", async () => {
  let aborted = false;
  const fetchImpl: typeof fetch = async (_input, init) => new Promise<Response>((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }, { once: true });
  });
  const client = new AmazonLocationClient({ region: "sa-east-1", serverKey: "fake-test-key", fetchImpl, timeoutMs: 40 });
  const geocoder = new AmazonLocationGeocoder({ client, timeoutMs: 100 });
  await assert.rejects(() => geocoder.geocode({ address: "hang" }), GeocoderUnavailableError);
  assert.equal(aborted, true);
});

test("R3: cliente pendurado respeita o prazo de segurança", async () => {
  const geocoder = new AmazonLocationGeocoder({ client: { geocode: async () => new Promise(() => {}) }, timeoutMs: 40 });
  await assert.rejects(() => geocoder.geocode({ address: "hang-forever" }), GeocoderUnavailableError);
});

test("G10: NoopGeocoder sempre null, sem rede", async () => {
  assert.equal(await new NoopGeocoder().geocode(), null);
});

const oneActiveYard = { listYards: async () => ({ items: [], total: 1, limit: 1, offset: 0 }) };

test("teto de geocodificação consome organização e global antes de acessar o provedor", async () => {
  const { buildGeocodeCapConsumer } = await import("../src/modules/work-orders/geocoding/geocoder.factory.js");
  const keys: string[] = [];
  const redis = { command: async (_command: string, ...args: readonly string[]) => {
    const key = args[2]!;
    keys.push(key);
    return key.includes(":global:") ? 2 : 1;
  } };
  let calls = 0;
  const geocoder = new AmazonLocationGeocoder({
    client: { geocode: async () => { calls += 1; return HIT; } },
    consumeCap: buildGeocodeCapConsumer(redis, 1, 1, () => new Date("2026-12-25T12:00:00Z"), oneActiveYard),
  });
  await assert.rejects(() => geocoder.geocode({ address: "A" }, "tenant-a"), GeocoderUnavailableError);
  assert.equal(calls, 0);
  assert.equal(keys.length, 2);
  assert.match(keys[0]!, /:tenant-a:geocode$/);
  assert.match(keys[1]!, /:global:geocode$/);
});

test("teto de organização impede contador global e chamada ao provedor", async () => {
  const { buildGeocodeCapConsumer } = await import("../src/modules/work-orders/geocoding/geocoder.factory.js");
  const keys: string[] = [];
  const redis = { command: async (_command: string, ...args: readonly string[]) => { keys.push(args[2]!); return 2; } };
  let calls = 0;
  const geocoder = new AmazonLocationGeocoder({
    client: { geocode: async () => { calls += 1; return HIT; } },
    consumeCap: buildGeocodeCapConsumer(redis, 1, 1, () => new Date("2026-12-25T12:00:00Z"), oneActiveYard),
  });
  await assert.rejects(() => geocoder.geocode({ address: "A" }, "tenant-a"), GeocoderUnavailableError);
  assert.equal(calls, 0);
  assert.equal(keys.length, 1);
  assert.match(keys[0]!, /:tenant-a:geocode$/);
});

test("P-MAPA-3: teto diário da geocodificação multiplica pelo total de pátios ativos da organização", async () => {
  const { InMemoryYardRepository } = await import("../src/modules/yard/yard.repository.js");
  const { buildGeocodeCapConsumer } = await import("../src/modules/work-orders/geocoding/geocoder.factory.js");
  const yards = new InMemoryYardRepository();
  const create = (tenantId: string, name: string, active: boolean) =>
    yards.createYard({ tenantId, branchId: "branch", name, active, address: "Rua A", timezone: "America/Sao_Paulo" });
  await create("tenant-a", "A1", true);
  await create("tenant-a", "A2", true);
  await create("tenant-a", "A inativo", false);
  await create("tenant-b", "B1", true);
  const counts = new Map<string, number>();
  const redis = { command: async (_command: string, ...args: readonly string[]) => {
    const key = args[2]!;
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    return next;
  } };
  let calls = 0;
  const geocoder = new AmazonLocationGeocoder({
    client: { geocode: async () => { calls += 1; return HIT; } },
    consumeCap: buildGeocodeCapConsumer(redis, 1, 100, () => new Date("2026-12-25T12:00:00Z"), yards),
    minIntervalMs: 0,
  });
  assert.ok(await geocoder.geocode({ address: "A1" }, "tenant-a"));
  assert.ok(await geocoder.geocode({ address: "A2" }, "tenant-a"));
  await assert.rejects(() => geocoder.geocode({ address: "A3" }, "tenant-a"), GeocoderUnavailableError);
  assert.ok(await geocoder.geocode({ address: "B1" }, "tenant-b"));
  await assert.rejects(() => geocoder.geocode({ address: "B2" }, "tenant-b"), GeocoderUnavailableError);
  await assert.rejects(() => geocoder.geocode({ address: "C1" }, "tenant-without-yards"), GeocoderUnavailableError);
  assert.equal(calls, 3);
});

test("falha da contagem de pátios ou produto inseguro não consomem contador nem chamam provedor", async () => {
  const { buildGeocodeCapConsumer } = await import("../src/modules/work-orders/geocoding/geocoder.factory.js");
  let counters = 0;
  let calls = 0;
  const redis = { command: async () => { counters += 1; return 1; } };
  const clients = { geocode: async () => { calls += 1; return HIT; } };
  const unavailable = { listYards: async () => { throw new Error("db unavailable"); } };
  const tooMany = { listYards: async () => ({ items: [], total: 2, offset: 0, limit: 1 }) };
  const date = () => new Date("2026-12-25T12:00:00Z");
  const failing = new AmazonLocationGeocoder({ client: clients, consumeCap: buildGeocodeCapConsumer(redis, 1, 100, date, unavailable) });
  const overflow = new AmazonLocationGeocoder({ client: clients, consumeCap: buildGeocodeCapConsumer(redis, Number.MAX_SAFE_INTEGER, 100, date, tooMany) });
  await assert.rejects(() => failing.geocode({ address: "A" }, "tenant-a"), GeocoderUnavailableError);
  await assert.rejects(() => overflow.geocode({ address: "B" }, "tenant-a"), GeocoderUnavailableError);
  assert.equal(counters, 0);
  assert.equal(calls, 0);
});
