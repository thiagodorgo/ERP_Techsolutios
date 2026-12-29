import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryYardRepository } from "../src/modules/yard/yard.repository.js";
import type { CalculateRouteInput } from "../src/integrations/amazon-location/amazon-location.client.js";
import { GeoRoutingService } from "../src/modules/geo-routing/geo-routing.service.js";

const actor = { tenantId: "tenant-a", userId: "user", roles: [], permissions: [] };
function setup(active: boolean[], fail = false, cap = 2) {
  const requests: CalculateRouteInput[] = [];
  const values = new Map<string, string>(); let calls = 0; let counts = 0;
  const repository = new InMemoryYardRepository();
  const seeded = Promise.all(active.map(value => repository.createYard({ tenantId: actor.tenantId, name: "Yard", address: "Street", timezone: "UTC", active: value })));
  const yards = { async listYards(input: Parameters<typeof repository.listYards>[0]) { counts++; if (fail) throw Error("count"); await seeded; return repository.listYards(input); } };
  const service = new GeoRoutingService({
    yards: yards as any, enabled: true, routeTenantCap: cap, tollTenantCap: 1, routeGlobalCap: 100, tollGlobalCap: 100,
    now: () => new Date("2026-12-20T12:00:00Z"),
    loadEndpoints: async (_actor, id) => ({ start: [-46, -23], destination: [-47 + Number(id) / 100, -24], finalDestination: [-48, -25], assignedFieldLocationUserId: "driver" }),
    redis: { async command(command: string, ...args: readonly string[]) {
      if (command === "GET") return values.get(args[0]!) ?? null;
      if (command === "SET") { values.set(args[0]!, args[1]!); return "OK"; }
      if (command === "EVAL") { const key = args[2]!; const n = Number(values.get(key) ?? 0) + 1; values.set(key, String(n)); return n; }
      return null;
    } },
    client: { async calculateRoute(input: CalculateRouteInput) { requests.push(input); calls++; return { distanceMeters: 1, durationSeconds: 1, geometry: [[-46, -23], [-47, -24]] }; } },
  } as any);
  return { service, requests, get calls() { return calls; }, get counts() { return counts; } };
}
test("três ativos e um inativo: seis rotas, sétima limitada", async () => {
  const s = setup([true, true, true, false]);
  for (let i = 0; i < 7; i++) { const [r] = await s.service.batch(actor, [{ workOrderId: String(i) }]); assert.equal("mode" in r! && r.mode, i < 6 ? "road" : "straight-line"); if (i === 6) assert.equal("reason" in r! && r.reason, "daily_cap"); }
  assert.equal(s.calls, 6);
});
test("zero pátios ou erro de contagem não chama serviço", async () => {
  for (const s of [setup([]), setup([true], true)]) { const [r] = await s.service.batch(actor, [{ workOrderId: "0" }]); assert.equal("reason" in r! && r.reason, "daily_cap"); assert.equal(s.calls, 0); }
});
test("cache dispensa contagem", async () => {
  const s = setup([true]); await s.service.batch(actor, [{ workOrderId: "0" }]); await s.service.batch(actor, [{ workOrderId: "0" }]); assert.equal(s.counts, 1); assert.equal(s.calls, 1);
});
test("pedágio usa seu próprio teto por pátio", async () => {
  const s = setup([true, true, true]); for (let i = 0; i < 4; i++) { const r = await s.service.getForWorkOrder(actor, String(i)); assert.equal(r.mode, i < 3 ? "road" : "straight-line"); } assert.equal(s.calls, 3);
});

test("produto fora do inteiro seguro não chama serviço", async () => {
  const s = setup([true, true], false, Number.MAX_SAFE_INTEGER);
  const [r] = await s.service.batch(actor, [{ workOrderId: "0" }]);
  assert.equal("reason" in r! && r.reason, "daily_cap");
  assert.equal(s.calls, 0);
});

test("P-MAPA-1: só a rota escolhida pede pedágio; a OS inclui a origem como parada", async () => {
  const { service, requests } = setup([true]);
  const pair = { workOrderId: "0", fieldLocationUserId: "driver" };
  await service.batch(actor, [pair], false);
  await service.batch(actor, [pair]);
  await service.getForWorkOrder(actor, "0");
  // O teto de pedágio por pátio é um; a rota da OS usa outro conjunto de pontos.
  assert.deepEqual(requests.map((request) => request.includeTolls), [false, true]);

  const chosen = setup([true, true]);
  await chosen.service.batch(actor, [pair]);
  await chosen.service.getForWorkOrder(actor, "0");
  assert.deepEqual(chosen.requests[0]?.destination, [-47, -24]);
  assert.deepEqual(chosen.requests[1]?.waypoints, [[-47, -24]]);
  assert.deepEqual(chosen.requests[1]?.destination, [-48, -25]);
});
