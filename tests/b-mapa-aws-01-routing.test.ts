import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { AmazonLocationClient, AmazonLocationError, type CalculateRouteInput } from "../src/integrations/amazon-location/amazon-location.client.js";
import { GeoRoutingController } from "../src/modules/geo-routing/geo-routing.controller.js";
import { createGeoRoutingRouter } from "../src/modules/geo-routing/geo-routing.routes.js";
import {
  consumeDailyCap,
  GeoRoutingError,
  GeoRoutingService,
  MAX_ROUTE_VERTICES,
  routeCacheKey,
  simplifyLineString,
  type RedisCommands,
} from "../src/modules/geo-routing/geo-routing.service.js";
import type { GeoRoutingActor, RouteEndpoints } from "../src/modules/geo-routing/geo-routing.types.js";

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
const endpoints: RouteEndpoints = {
  start: [-46.63, -23.55],
  destination: [-46.7, -23.6],
  assignedFieldLocationUserId: USER,
};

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

function makeService(options: {
  redis?: FakeRedis;
  enabled?: boolean;
  loader?: () => Promise<RouteEndpoints | null>;
  client?: { calculateRoute(input: CalculateRouteInput): Promise<unknown> };
  tenantCap?: number;
  globalCap?: number;
} = {}) {
  const redis = options.redis ?? new FakeRedis();
  const calls: boolean[] = [];
  const client = options.client ?? {
    async calculateRoute(input: { includeTolls: boolean }) {
      calls.push(input.includeTolls);
      return {
        distanceMeters: 10_000,
        durationSeconds: 900,
        geometry: [endpoints.start!, [-46.66, -23.57], endpoints.destination!],
        ...(input.includeTolls ? { toll: { amount: 12.5, currency: "BRL" } } : {}),
      };
    },
  };
  return {
    redis,
    calls,
    service: new GeoRoutingService({
    yards: { async listYards(input) { return { items: [], total: 1, limit: input.limit, offset: input.offset }; } },
      client: client as any,
      redis,
      loadEndpoints: options.loader ?? (async () => endpoints),
      enabled: options.enabled ?? true,
      routeTenantCap: options.tenantCap ?? 100,
      routeGlobalCap: options.globalCap ?? 1_000,
      tollTenantCap: options.tenantCap ?? 100,
      tollGlobalCap: options.globalCap ?? 1_000,
      now: () => NOW,
    }),
  };
}

function request(body: unknown, tenant = actor()) {
  return { body, query: {}, params: {}, tenantContext: tenant } as any;
}

async function executeRouteHandlers(
  router: any,
  path: string,
  tenant: GeoRoutingActor,
  options: { method: "GET" | "POST"; body?: unknown; params?: Record<string, string> },
) {
  const layer = router.stack.find((candidate: any) => candidate.route?.path === path);
  assert.ok(layer, `rota ${path} deve existir`);
  const routeRequest = {
    ...request(options.body ?? {}, tenant),
    method: options.method,
    path,
    baseUrl: "/api/v1",
    route: { path },
    params: options.params ?? {},
    header: () => undefined,
  } as any;
  let status = 200;
  let body: unknown;
  const response = {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; },
  } as any;
  const handlers = layer.route.stack as Array<{ handle: (req: any, res: any, next: () => void) => unknown }>;
  const dispatch = async (index: number): Promise<void> => {
    const handler = handlers[index];
    if (!handler) return;
    let downstream: Promise<void> | undefined;
    await handler.handle(routeRequest, response, () => { downstream = dispatch(index + 1); });
    if (downstream) await downstream;
  };
  await dispatch(0);
  return { status, body };
}

test("T-R01 corpo com coordenada → 400", async () => {
  let serviceCalls = 0;
  const controller = new GeoRoutingController(async () => ({ batch: async () => { serviceCalls += 1; return []; } }) as any);
  await assert.rejects(
    controller.batch(request({ items: [{ workOrderId: WO, nested: { latitude: -23.5 } }] })),
    (error: unknown) => error instanceof GeoRoutingError && error.statusCode === 400 && error.reason === "client_coordinates_not_accepted",
  );
  assert.equal(serviceCalls, 0);
});

test("T-R02 OS/técnico de outra organização → not_found/404", async () => {
  let fetches = 0;
  const { service } = makeService({ loader: async () => null, client: { async calculateRoute() { fetches += 1; return {}; } } });
  assert.deepEqual(await service.batch(actor(), [{ workOrderId: WO, fieldLocationUserId: OTHER }]), [{ workOrderId: WO, error: "not_found" }]);
  assert.equal(fetches, 0);
});

test("T-R03 a organização B nunca recebe a rota cacheada de A", () => {
  const a = routeCacheKey("tenant-a", "route", endpoints.start!, endpoints.destination!, NOW);
  const b = routeCacheKey("tenant-b", "route", endpoints.start!, endpoints.destination!, NOW);
  assert.notEqual(a, b);
});

test("T-R04 timeout/429/5xx → straight-line com reason", async () => {
  for (const reason of ["timeout", "throttled", "upstream_error"] as const) {
    const { service } = makeService({ client: { async calculateRoute() { throw new AmazonLocationError(reason); } } });
    const [result] = await service.batch(actor(), [{ workOrderId: WO }]);
    assert.equal("mode" in result! && result.mode, "straight-line");
    assert.equal("reason" in result! && result.reason, reason);
    assert.equal("durationSeconds" in result!, false);
  }
});

test("T-R05 teto batido → 0 fetch, daily_cap; Redis fora → 0 fetch", async () => {
  for (const redisDown of [false, true]) {
    let fetches = 0;
    const redis = new FakeRedis();
    redis.fail = redisDown;
    const { service } = makeService({ redis, tenantCap: redisDown ? 10 : 0, client: { async calculateRoute() { fetches += 1; return {}; } } });
    const [result] = await service.batch(actor(), [{ workOrderId: WO }]);
    assert.equal("reason" in result! && result.reason, "daily_cap");
    assert.equal(fetches, 0);
  }
});

test("T-R04 resposta de rota inválida usa linha reta sem ETA", async (t) => {
  const cases = {
    "duração booleana": { duration: false, line: [[-46.63, -23.55], [-46.7, -23.6]] },
    "vértice malformado": { duration: 120, line: [[-46.63, -23.55], ["inválido", -23.57], [-46.7, -23.6]] },
    "coordenada fora dos limites": { duration: 120, line: [[-46.63, -23.55], [-46.7, -91]] },
  };
  for (const [name, fixture] of Object.entries(cases)) {
    await t.test(name, async () => {
      const client = new AmazonLocationClient({
        region: "sa-east-1",
        serverKey: "synthetic-test-key",
        fetchImpl: async () => Response.json({
          Routes: [{
            Summary: { Distance: 8_000, Duration: fixture.duration },
            Legs: [{ Geometry: { LineString: fixture.line } }],
          }],
        }),
      });
      const { redis, service } = makeService({ client });

      const result = await service.getForWorkOrder(actor(), WO);
      assert.equal(result.mode, "straight-line");
      assert.equal(result.reason, "upstream_error");
      assert.equal("durationSeconds" in result, false);
      assert.equal(redis.calls.some(([command]) => command === "SET"), false);
    });
  }
});

test("T-R04 rejeita rota da OS incompleta ou com métricas inválidas no resumo", async (t) => {
  const start = [-46.63, -23.55] as const;
  const pickup = [-46.7, -23.6] as const;
  const dropoff = [-46.8, -23.7] as const;
  const legs = [
    { Summary: { Distance: 5_000, Duration: 400 }, Geometry: { LineString: [start, pickup] } },
    { Summary: { Distance: 9_000, Duration: 800 }, Geometry: { LineString: [pickup, dropoff] } },
  ];
  const cases = {
    "termina na origem da OS": { Summary: { Distance: 5_000, Duration: 400 }, Legs: legs.slice(0, 1) },
    "Duration booleano": { Summary: { Distance: 14_100, Duration: false }, Legs: legs },
    "Duration ausente": { Summary: { Distance: 14_100 }, Legs: legs },
    "Duration negativo": { Summary: { Distance: 14_100, Duration: -1 }, Legs: legs },
    "Distance em texto": { Summary: { Distance: "14100", Duration: 1_200 }, Legs: legs },
    "Distance ausente": { Summary: { Duration: 1_200 }, Legs: legs },
  };
  for (const [name, route] of Object.entries(cases)) {
    await t.test(name, async () => {
      const client = new AmazonLocationClient({
        region: "sa-east-1",
        serverKey: "synthetic-test-key",
        fetchImpl: async () => Response.json({ Routes: [route] }),
      });
      const { redis, service } = makeService({
        client,
        loader: async () => ({ start, destination: pickup, finalDestination: dropoff }),
      });

      const result = await service.getForWorkOrder(actor(), WO);
      assert.equal(result.mode, "straight-line");
      assert.equal(result.reason, "upstream_error");
      assert.deepEqual(result.geometry, [start, pickup, dropoff]);
      assert.equal("durationSeconds" in result, false);
      assert.equal(redis.calls.some(([command]) => command === "SET"), false);
    });
  }
});

test("T-R06 rota da OS preserva todos os trechos e o resumo da rota", async () => {
  const start = [-46.63, -23.55] as const;
  const pickup = [-46.7, -23.6] as const;
  const dropoff = [-46.8, -23.7] as const;
  let payload: unknown;
  const client = new AmazonLocationClient({
    region: "sa-east-1",
    serverKey: "synthetic-test-key",
    fetchImpl: async (_url, init) => {
      payload = JSON.parse(String(init?.body));
      return Response.json({
        Routes: [{
          Summary: { Distance: 14_100, Duration: 1_200, Tolls: { Total: { Value: 8, Currency: "BRL" } } },
          Legs: [
            { Summary: { Distance: 5_000, Duration: 400 }, Geometry: { LineString: [start, pickup] } },
            { Summary: { Distance: 9_000, Duration: 800 }, Geometry: { LineString: [pickup, dropoff] } },
          ],
        }],
      });
    },
  });
  const { service } = makeService({
    client,
    loader: async () => ({ start, destination: pickup, finalDestination: dropoff }),
  });

  const result = await service.getForWorkOrder(actor(), WO);
  // RouteWaypoint.Position: https://docs.aws.amazon.com/location/latest/APIReference/API_RouteWaypoint.html
  assert.deepEqual(payload, {
    Origin: start, Destination: dropoff, Waypoints: [{ Position: pickup }], TravelMode: "Car", DepartNow: true,
    LegGeometryFormat: "Simple", LegAdditionalFeatures: ["Summary", "Tolls"],
  });
  assert.equal(result.mode, "road");
  assert.deepEqual(result.geometry, [start, pickup, dropoff]);
  assert.equal(result.distanceMeters, 14_100);
  assert.equal(result.durationSeconds, 1_200);
  assert.deepEqual(result.toll, { amount: 8, currency: "BRL" });
});

test("T-R06 pedido = Car + DepartNow + Simple + Summary", async () => {
  let sent: Record<string, unknown> = {};
  const client = new AmazonLocationClient({
    region: "sa-east-1",
    serverKey: "test-only-key",
    fetchImpl: async (_url, init) => {
      sent = JSON.parse(String(init?.body));
      return Response.json({
        Routes: [{
          Summary: { Distance: 10, Duration: 5 },
          Legs: [{ Geometry: { LineString: [[0, 0], [1, 1]] } }],
        }],
      });
    },
  });
  await client.calculateRoute({ origin: [0, 0], destination: [1, 1], includeTolls: false });
  assert.deepEqual(sent, {
    Origin: [0, 0], Destination: [1, 1], TravelMode: "Car", DepartNow: true,
    LegGeometryFormat: "Simple", LegAdditionalFeatures: ["Summary"],
  });
  assert.equal(JSON.stringify(sent).includes(WO), false);
});

test("P-MAPA-DESTINO-IGUALDADE-EXATA — destino com diferença mínima é aceito; destino errado é recusado", async () => {
  const build = (lastPoint: readonly [number, number]) => new AmazonLocationClient({
    region: "sa-east-1",
    serverKey: "test-only-key",
    fetchImpl: async () => Response.json({
      Routes: [{
        Summary: { Distance: 10_000, Duration: 600 },
        Legs: [{ Geometry: { LineString: [[0, 0], lastPoint] } }],
      }],
    }),
  });

  // Diferença mínima (~5 m na latitude): aceita a rota em vez de cair na linha reta.
  const snapped = await build([1, 1.00005]).calculateRoute({ origin: [0, 0], destination: [1, 1], includeTolls: false });
  assert.equal(snapped.distanceMeters, 10_000);
  assert.deepEqual(snapped.geometry, [[0, 0], [1, 1.00005]]);

  // Destino realmente errado (~55 km): continua recusado — a tolerância não afrouxa a guarda.
  const wrong = await build([1, 0.5]).calculateRoute({ origin: [0, 0], destination: [1, 1], includeTolls: false })
    .then(() => null, (error: unknown) => error);
  assert.ok(wrong instanceof AmazonLocationError && wrong.reason === "upstream_error");
});

test("T-R07 2ª chamada igual → 1 fetch", async () => {
  const harness = makeService();
  await harness.service.batch(actor(), [{ workOrderId: WO }]);
  await harness.service.batch(actor(), [{ workOrderId: WO }]);
  assert.equal(harness.calls.length, 1);
});

test("T-R08 geometria de 2.000 pontos → ≤ 300 vértices", () => {
  const points = Array.from({ length: 2_000 }, (_, index) => [index / 10_000, Math.sin(index / 20) / 100] as const);
  const simplified = simplifyLineString(points);
  assert.ok(simplified.length <= MAX_ROUTE_VERTICES);
  assert.deepEqual(simplified[0], points[0]);
  assert.deepEqual(simplified.at(-1), points.at(-1));
});

test("T-R09 lote de 51 itens → 400", async () => {
  const controller = new GeoRoutingController(async () => makeService().service);
  await assert.rejects(
    controller.batch(request({ items: Array.from({ length: 51 }, () => ({ workOrderId: WO })) })),
    (error: unknown) => error instanceof GeoRoutingError && error.reason === "batch_too_large",
  );
});

test("T-R10 sem permissão → 403", async () => {
  let serviceCalls = 0;
  const router: any = createGeoRoutingRouter(async () => { serviceCalls += 1; return makeService().service; });
  const response = await executeRouteHandlers(router, "/operations/map/routes", { ...actor(), permissions: [] }, {
    method: "POST", body: { items: [{ workOrderId: WO }] },
  });
  assert.equal(response.status, 403);
  assert.equal(serviceCalls, 0);
});

test("T-R15 pedágio só na rota escolhida", async () => {
  const harness = makeService();
  const [candidate] = await harness.service.batch(actor(), [{ workOrderId: WO, fieldLocationUserId: OTHER }]);
  const [assigned] = await harness.service.batch(actor(), [{ workOrderId: WO, fieldLocationUserId: USER }]);
  assert.deepEqual(harness.calls, [false, true]);
  assert.equal("toll" in candidate!, false);
  assert.deepEqual("toll" in assigned! && assigned.toll, { amount: 12.5, currency: "BRL" });
});

test("F5 P-MAPA-1 atualização do par alocado não pede nem devolve pedágio", async () => {
  const { service, calls } = makeService();
  const controller = new GeoRoutingController(async () => service);
  const body = { items: [{ workOrderId: WO, fieldLocationUserId: USER }] };

  const selected = await controller.batch(request(body));
  const refreshed = await controller.batch({ ...request(body), query: { includeTolls: "false" } });

  const [selectedRoute] = selected.data.items;
  const [refreshedRoute] = refreshed.data.items;
  assert.ok(selectedRoute && "mode" in selectedRoute && selectedRoute.mode === "road");
  assert.deepEqual(selectedRoute.toll, { amount: 12.5, currency: "BRL" });
  assert.ok(refreshedRoute && "mode" in refreshedRoute && refreshedRoute.mode === "road");
  assert.equal("toll" in refreshedRoute, false);
  assert.deepEqual(calls, [true, false]);
});

test("T-R16 contador no teto de A não corta B", async () => {
  const redis = new FakeRedis();
  const harness = makeService({ redis, tenantCap: 1 });
  await consumeDailyCap(redis, "tenant-a", "route", 1, NOW);
  const [aSecond] = await harness.service.batch(actor("tenant-a"), [{ workOrderId: OTHER }]);
  const [bFirst] = await harness.service.batch(actor("tenant-b"), [{ workOrderId: WO }]);
  assert.equal("reason" in aSecond! && aSecond.reason, "daily_cap");
  assert.equal("mode" in bFirst! && bFirst.mode, "road");
});

test("T-R17 EXPIRE até a meia-noite de São Paulo e virada do dia", async () => {
  const redis = new FakeRedis();
  assert.equal(await consumeDailyCap(redis, "tenant-a", "route", 1, new Date("2026-12-20T12:00:00Z")), true);
  const atomicIncrement = redis.calls.find(([command]) => command === "EVAL");
  assert.match(atomicIncrement?.[1] ?? "", /redis\.call\('INCR'/);
  assert.match(atomicIncrement?.[1] ?? "", /redis\.call\('EXPIRE'/);
  assert.ok(Number(atomicIncrement?.[4]) > 0 && Number(atomicIncrement?.[4]) <= 86_400);
  assert.equal(await consumeDailyCap(redis, "tenant-a", "route", 1, new Date("2026-12-21T03:01:00Z")), true);
});

test("T-R18 desligado não chama AWS", async () => {
  const harness = makeService({ enabled: false });
  const [result] = await harness.service.batch(actor(), [{ workOrderId: WO }]);
  assert.equal(harness.calls.length, 0);
  assert.equal("reason" in result! && result.reason, "disabled");
});

test("T-R19 geometria/payload limitados", async () => {
  const geometry = Array.from({ length: 2_000 }, (_, index) => [index / 1_000, Math.sin(index)] as const);
  const harness = makeService({ client: { async calculateRoute() { return { distanceMeters: 1, durationSeconds: 1, geometry, forbidden: "x" }; } } });
  const [result] = await harness.service.batch(actor(), [{ workOrderId: WO }]);
  assert.ok("geometry" in result! && result.geometry.length <= 300);
  assert.deepEqual(Object.keys(result!).sort(), ["computedAt", "distanceMeters", "durationSeconds", "geometry", "mode", "workOrderId"].sort());
});

test("T-R21 contrato/censos coerentes", async () => {
  const contract = await readFile(new URL("../API_CONTRACTS.md", import.meta.url), "utf8");
  assert.match(contract, /operations_map_routes@2026-12\.b-mapa-aws/);
  const app = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(app, /createGeoRoutingRouter/);
});

test("T-R22 cache de candidato não atende rota escolhida com pedágio", async () => {
  const harness = makeService();
  await harness.service.batch(actor(), [{ workOrderId: WO, fieldLocationUserId: OTHER }]);
  const [chosen] = await harness.service.batch(actor(), [{ workOrderId: WO, fieldLocationUserId: USER }]);
  assert.deepEqual(harness.calls, [false, true]);
  assert.ok("toll" in chosen!);
});

test("T-R23 lote exige field_location:read e work_orders:read", async () => {
  for (const permissions of [["work_orders:read"], ["field_location:read"]] as const) {
    let serviceCalls = 0;
    const router: any = createGeoRoutingRouter(async () => { serviceCalls += 1; return makeService().service; });
    const response = await executeRouteHandlers(router, "/operations/map/routes", { ...actor(), permissions: [...permissions] }, {
      method: "POST", body: { items: [{ workOrderId: WO }] },
    });
    assert.equal(response.status, 403, `permissões insuficientes: ${permissions.join(",")}`);
    assert.equal(serviceCalls, 0);
  }
});

test("T-R24 rota da OS exige work_orders:read", async () => {
  let serviceCalls = 0;
  const router: any = createGeoRoutingRouter(async () => { serviceCalls += 1; return makeService().service; });
  const response = await executeRouteHandlers(router, "/work-orders/:workOrderId/route", {
    ...actor(), permissions: ["field_location:read"],
  }, { method: "GET", params: { workOrderId: WO } });
  assert.equal(response.status, 403);
  assert.equal(serviceCalls, 0);
});

test("T-R25 teto global por tipo corta antes da AWS", async () => {
  const redis = new FakeRedis();
  const harness = makeService({ redis, globalCap: 1 });
  await harness.service.batch(actor("tenant-a"), [{ workOrderId: WO, fieldLocationUserId: OTHER }]);
  const [routeLimited] = await harness.service.batch(actor("tenant-b"), [{ workOrderId: OTHER, fieldLocationUserId: OTHER }]);
  const [tollIndependent] = await harness.service.batch(actor("tenant-b"), [{ workOrderId: WO, fieldLocationUserId: USER }]);
  assert.equal("reason" in routeLimited! && routeLimited.reason, "daily_cap");
  assert.equal("mode" in tollIndependent! && tollIndependent.mode, "road");
});

test("T-R26 OS sem destino é destination_unavailable", async () => {
  let fetches = 0;
  const harness = makeService({
    loader: async () => ({ start: endpoints.start, assignedFieldLocationUserId: USER }),
    client: { async calculateRoute() { fetches += 1; return {}; } },
  });
  assert.deepEqual(await harness.service.batch(actor(), [{ workOrderId: WO }]), [{ workOrderId: WO, error: "destination_unavailable" }]);
  await assert.rejects(harness.service.getForWorkOrder(actor(), WO), (error: unknown) => error instanceof GeoRoutingError && error.statusCode === 422);
  assert.equal(fetches, 0);
});

test("contador diário sem resposta válida não autoriza chamada paga", async () => {
  for (const raw of [null, "", 0, 1.5, "abc"]) {
    await assert.rejects(consumeDailyCap({ command: async () => raw } as never, "tenant-a", "geocode", 10, NOW), /invalid counter response/);
  }
});
