import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { AmazonLocationClient } from "../src/integrations/amazon-location/amazon-location.client.js";
import {
  GeoRoutingService,
  type RedisCommands,
} from "../src/modules/geo-routing/geo-routing.service.js";
import type { GeoRoutingActor } from "../src/modules/geo-routing/geo-routing.types.js";

const WO = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-20T12:00:00.000Z");
const actor = (tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"): GeoRoutingActor => ({
  tenantId,
  userId: USER,
  roles: ["manager"],
  permissions: ["field_location:read", "work_orders:read"],
});

class FakeRedis implements RedisCommands {
  readonly values = new Map<string, string>();
  readonly calls: string[][] = [];
  fail = false;

  async command(command: string, ...args: readonly string[]) {
    if (this.fail) throw new Error("redis unavailable");
    this.calls.push([command, ...args]);
    if (command === "GET") return this.values.get(args[0]!) ?? null;
    if (command === "SET") {
      this.values.set(args[0]!, args[1]!);
      return "OK";
    }
    if (command === "EVAL") {
      const key = args[2]!;
      const next = Number(this.values.get(key) ?? "0") + 1;
      this.values.set(key, String(next));
      return next;
    }
    return null;
  }
}

const FIXTURE_URL = new URL("./fixtures/amazon-location/rota-com-pedagio.json", import.meta.url);
const FIXTURE_RAW = await readFile(FIXTURE_URL, "utf8");
const FIXTURE = JSON.parse(FIXTURE_RAW) as Record<string, unknown>;
const fixture = () => structuredClone(FIXTURE);

function makeClient(corpo: unknown, enviados?: Record<string, unknown>[]) {
  return new AmazonLocationClient({
    region: "sa-east-1",
    serverKey: "test-only-key",
    fetchImpl: async (_url, init) => {
      enviados?.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(corpo), { status: 200 });
    },
  });
}

test("1016-T01 forma real: total 28.8 BRL vem de Routes[0].Summary.Tolls.Total", async () => {
  const client = makeClient(fixture());
  const r = await client.calculateRoute({ origin: [-46.6, -23.5], destination: [-47.0, -23.0], includeTolls: true });
  assert.deepEqual(r.toll, { amount: 28.8, currency: "BRL" });
  assert.equal(r.distanceMeters, 96959);
  assert.equal(r.durationSeconds, 4000);
});

test("1016-T02 praças com várias tarifas não são somadas", async () => {
  const corpo = fixture() as any;
  const pracas = corpo.Routes[0].Legs[0].VehicleLegDetails.Tolls;
  pracas[0].Rates.push({
    Id: "rate-a2",
    Name: "Sistema A",
    LocalPrice: { Currency: "BRL", Estimate: false, Range: false, Value: 13.05 },
    PaymentMethods: ["Transponder"],
  });
  pracas[1].Rates.push({
    Id: "rate-b2",
    Name: "Sistema A",
    LocalPrice: { Currency: "BRL", Estimate: false, Range: false, Value: 12.87 },
    PaymentMethods: ["Transponder"],
  });
  const client = makeClient(corpo);
  const r = await client.calculateRoute({ origin: [-46.6, -23.5], destination: [-47.0, -23.0], includeTolls: true });
  assert.deepEqual(r.toll, { amount: 28.8, currency: "BRL" });
  assert.notDeepEqual(r.toll, { amount: 54.72, currency: "BRL" });
});

test("1016-T03 sem total confiável não sai pedágio", async () => {
  const variantes: Array<(summary: any) => void> = [
    (s) => { delete s.Tolls; },
    (s) => Object.assign(s.Tolls.Total, { Range: true, Value: 20, RangeValue: { Min: 15, Max: 25 } }),
    (s) => Object.assign(s.Tolls.Total, { Currency: "" }),
    (s) => Object.assign(s.Tolls.Total, { Currency: "reais" }),
    (s) => Object.assign(s.Tolls.Total, { Value: null }),
    (s) => Object.assign(s.Tolls.Total, { Value: -1 }),
    (s) => Object.assign(s.Tolls.Total, { Value: "28.8" }),
  ];
  for (const [i, mutar] of variantes.entries()) {
    const corpo = fixture() as any;
    mutar(corpo.Routes[0].Summary);
    const client = makeClient(corpo);
    const r = await client.calculateRoute({ origin: [-46.6, -23.5], destination: [-47.0, -23.0], includeTolls: true });
    assert.equal("toll" in r, false, `variante ${i} não deve emitir pedágio`);
    assert.equal(r.distanceMeters, 96959);
  }
});

test("1016-T04 total zero sai como pedágio zero na moeda da AWS", async () => {
  const corpo = fixture() as any;
  corpo.Routes[0].Summary.Tolls.Total.Value = 0;
  const client = makeClient(corpo);
  const r = await client.calculateRoute({ origin: [-46.6, -23.5], destination: [-47.0, -23.0], includeTolls: true });
  assert.deepEqual(r.toll, { amount: 0, currency: "BRL" });
});

test("1016-T05 sem pedir pedágio: corpo só Summary e nenhum toll", async () => {
  const enviados: Record<string, unknown>[] = [];
  const client = makeClient(fixture(), enviados);
  const r = await client.calculateRoute({ origin: [-46.6, -23.5], destination: [-47.0, -23.0], includeTolls: false });
  assert.deepEqual(enviados[0]!.LegAdditionalFeatures, ["Summary"]);
  assert.equal("toll" in r, false);
});

test("1016-T06 pedindo pedágio: corpo Summary e Tolls", async () => {
  const enviados: Record<string, unknown>[] = [];
  const client = makeClient(fixture(), enviados);
  await client.calculateRoute({ origin: [-46.6, -23.5], destination: [-47.0, -23.0], includeTolls: true });
  assert.deepEqual(enviados[0]!.LegAdditionalFeatures, ["Summary", "Tolls"]);
});

test("1016-T07 serviço: rota escolhida traz toll da forma real; candidato não pede nem devolve", async () => {
  const enviados: Record<string, unknown>[] = [];
  const client = new AmazonLocationClient({
    region: "sa-east-1",
    serverKey: "test-only-key",
    fetchImpl: async (_url, init) => {
      enviados.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(fixture()), { status: 200 });
    },
  });
  const service = new GeoRoutingService({
    yards: { async listYards(input) { return { items: [], total: 1, limit: input.limit, offset: input.offset }; } },
    client,
    redis: new FakeRedis(),
    loadEndpoints: async () => ({ start: [-46.6, -23.5], destination: [-47.0, -23.0], assignedFieldLocationUserId: USER }),
    enabled: true,
    routeTenantCap: 10,
    routeGlobalCap: 10,
    tollTenantCap: 10,
    tollGlobalCap: 10,
    now: () => NOW,
  });
  const escolhida = await service.getForWorkOrder(actor(), WO);
  assert.deepEqual("toll" in escolhida && escolhida.toll, { amount: 28.8, currency: "BRL" });
  assert.deepEqual(enviados[0]!.LegAdditionalFeatures, ["Summary", "Tolls"]);
  const [candidato] = await service.batch(actor(), [{ workOrderId: WO, fieldLocationUserId: OTHER }]);
  assert.equal("toll" in candidato!, false);
  assert.deepEqual(enviados[1]!.LegAdditionalFeatures, ["Summary"]);
});

test("1016-T08 fixture sem chave, sem e-mail e com coordenadas genéricas", () => {
  assert.equal(typeof (FIXTURE as any)._fonte, "string");
  assert.equal(/v1\.public|key=|@/.test(FIXTURE_RAW), false);
  const decimais = FIXTURE_RAW.match(/-?\d+\.\d+/g) ?? [];
  assert.ok(decimais.length > 0);
  for (const texto of decimais) {
    assert.ok((texto.split(".")[1] ?? "").length <= 2, `número com mais de 2 casas decimais: ${texto}`);
  }
});
