import assert from "node:assert/strict";
import test from "node:test";
import { NavigationSettingsService, MemoryNavigationSettingsStore, type NavigationConfig } from "../src/modules/mobile-navigation/navigation-settings.js";
import { NavigationService, parseNavigationRequest } from "../src/modules/mobile-navigation/navigation.service.js";
import { createNavigationProvider, normalizeAwsRoute, normalizeValhallaRoute } from "../src/modules/mobile-navigation/navigation-providers.js";
import { consumeNavigationAllowance } from "../src/modules/mobile-navigation/navigation-limits.js";

const admin = { tenantId: "platform", userId: "admin", roles: ["platform_admin"], permissions: [] };
const tech = { tenantId: "org-a", userId: "tech-a", roles: ["technician"], permissions: ["work_orders:update"] };
const config: NavigationConfig = { openRoutingBaseUrl: "http://routing:8002", awsServerKey: "server-only-secret", awsMobileMapKey: "map-only", awsRegion: "sa-east-1", awsRoutesEnabled: true, awsTenantIds: ["org-a", "org-b"], dailyTenantCap: 3, dailyGlobalCap: 9, minIntervalSeconds: 30 };
function fixture(overrides: Partial<NavigationConfig> = {}) {
  const store = new MemoryNavigationSettingsStore([{ id: "group-a", name: "Grupo A" }, { id: "group-b", name: "Grupo B" }], { "org-a": "group-a", "org-b": "group-b" });
  const settings = new NavigationSettingsService(store, { ...config, ...overrides });
  return { store, settings };
}
const change = { mode: "open", version: 0, reason: "Ativar navegação do grupo" };
test("T-NAV-01: padrão desligado, sem grupo e sem servidor aberto fecham", async () => {
  const { settings } = fixture({ openRoutingBaseUrl: "" });
  assert.deepEqual(await settings.bootstrap("org-a"), { mode: "off", map_style_url: null });
  assert.deepEqual(await settings.bootstrap("sem-grupo"), { mode: "off", map_style_url: null });
  const list = await settings.list(admin);
  assert.equal(list.options.find(o => o.mode === "open")?.enabled, false);
  assert.match(list.options.find(o => o.mode === "open")?.reason ?? "", /servidor/i);
  await assert.rejects(settings.change(admin, "group-a", change), { reason: "navigation_not_configured" });
});
test("T-NAV-02: só administrador da plataforma lista e altera", async () => {
  const { settings, store } = fixture();
  for (const roles of [["tenant_admin"], ["super_admin"], ["manager"], []]) {
    const actor = { ...admin, roles };
    await assert.rejects(settings.list(actor), { statusCode: 403 });
    await assert.rejects(settings.change(actor, "group-a", change), { statusCode: 403 });
  }
  assert.equal(store.audit.length, 0);
});
test("T-NAV-03: grupo isolado, próximo bootstrap atualizado e edição simultânea recusada", async () => {
  const { settings, store } = fixture();
  await settings.change(admin, "group-a", change);
  assert.deepEqual(await settings.bootstrap("org-a"), { mode: "open", map_style_url: null });
  assert.equal((await settings.bootstrap("org-b")).mode, "off");
  await assert.rejects(settings.change(admin, "group-a", { ...change, mode: "off" }), { statusCode: 409 });
  assert.equal(store.audit.length, 1);
  assert.equal(store.audit[0]?.actorId, "admin");
  assert.equal(store.audit[0]?.reason, change.reason);
});
test("T-NAV-04: AWS exige chaves distintas e bootstrap só devolve chave de mapa", async () => {
  for (const overrides of [{ awsMobileMapKey: "" }, { awsServerKey: "" }, { awsMobileMapKey: config.awsServerKey }, { awsRoutesEnabled: false }]) {
    const { settings } = fixture(overrides);
    await assert.rejects(settings.change(admin, "group-a", { ...change, mode: "aws" }), { reason: "navigation_not_configured" });
  }
  const { settings } = fixture();
  await settings.change(admin, "group-a", { ...change, mode: "aws" });
  const boot = await settings.bootstrap("org-a");
  assert.equal(boot.mode, "aws");
  assert.match(boot.map_style_url!, /key=map-only/);
  assert.equal(JSON.stringify([boot, await settings.list(admin)]).includes(config.awsServerKey), false);
});
const route = { route_id: "r1", distance_meters: 100, duration_seconds: 10, geometry: [[-46, -23], [-46.1, -23.1]], steps: [], attribution: "OpenStreetMap" };
function routing(settings: NavigationSettingsService, authorize = true) {
  const calls: unknown[] = [];
  const values = new Map<string, number | string>();
  const service = new NavigationService(settings, {
    authorize: async (actor, id) => {
      if (!authorize || actor.tenantId !== "org-a" || actor.userId !== "tech-a" || id !== "wo-a") throw Object.assign(new Error("Sem acesso"), { statusCode: 404, reason: "not_found" });
    },
    loadDestination: async (_actor, _id, leg) => leg === "pickup" ? [-46.1, -23.1] : [-47, -24],
    consume: async (tenant, user, wo, limits) => {
      const key = `${tenant}:${user}:${wo}`;
      if (values.has(key)) return "interval";
      values.set(key, 1);
      return limits.dailyTenantCap > 0 ? "granted" : "daily_cap";
    },
    calculate: async (mode, origin, destination) => { calls.push({ mode, origin, destination }); return route; },
  });
  return { service, calls };
}
const request = { leg: "pickup", position: { latitude: -23, longitude: -46 }, reason: "start" };
test("T-NAV-05: modo off não chama fornecedor; destino e organização vêm da OS", async () => {
  const { settings } = fixture();
  const { service, calls } = routing(settings);
  await assert.rejects(service.route(tech, "wo-a", request), { statusCode: 409, reason: "navigation_disabled" });
  assert.equal(calls.length, 0);
  await settings.change(admin, "group-a", change);
  await service.route(tech, "wo-a", request);
  assert.deepEqual(calls[0], { mode: "open", origin: [-46, -23], destination: [-46.1, -23.1] });
  await assert.rejects(service.route({ ...tech, tenantId: "org-b" }, "wo-a", request), { statusCode: 404 });
  await assert.rejects(service.route({ ...tech, userId: "other" }, "wo-a", request), { statusCode: 404 });
  await assert.rejects(routing(settings, false).service.route(tech, "wo-a", request), { statusCode: 404 });
  assert.equal(calls.length, 1);
});
test("T-NAV-06: intervalo fecha como temporário e corpo não aceita destino do cliente", async () => {
  const { settings } = fixture();
  await settings.change(admin, "group-a", change);
  const { service, calls } = routing(settings);
  await service.route(tech, "wo-a", request);
  await assert.rejects(service.route(tech, "wo-a", { ...request, reason: "off_route" }), { statusCode: 503, reason: "navigation_retry_later" });
  assert.equal(calls.length, 1);
  for (const body of [{ ...request, destination: [1, 2] }, { ...request, position: { latitude: 100, longitude: 0 } }, { ...request, reason: "other" }]) assert.throws(() => parseNavigationRequest(body));
  await routing(settings).service.route(tech, "wo-a", { ...request, leg: "dropoff" });
});
test("T-NAV-07: fornecedor indisponível retorna erro seguro", async () => {
  const { settings } = fixture();
  await settings.change(admin, "group-a", change);
  const service = new NavigationService(settings, { authorize: async () => undefined, loadDestination: async () => [-46, -23], consume: async () => "granted", calculate: async () => { throw new Error(config.awsServerKey); } });
  await assert.rejects(service.route(tech, "wo-a", request), (error: Error & { reason?: string }) => error.reason === "navigation_unavailable" && !error.message.includes(config.awsServerKey));
});
test("T-NAV-08: normaliza Valhalla público e AWS TurnByTurn no mesmo contrato", () => {
  const open = normalizeValhallaRoute({ trip: { status: 0, units: "kilometers", summary: { length: 0.1, time: 10 }, legs: [{ shape: "_c`|@~djpA~hbE_seK", maneuvers: [{ type: 1, begin_shape_index: 0, length: 0.1, time: 10, street_names: ["Rua A"] }] }] } });
  assert.equal(open.distance_meters, 100);
  assert.equal(open.steps[0]?.type, "depart");
  const aws = normalizeAwsRoute({ Routes: [{ Summary: { Distance: 100, Duration: 10 }, Legs: [{ Geometry: { LineString: [[-46, -23], [-46.1, -23.1]] }, VehicleLegDetails: { TravelSteps: [{ Type: "Turn", Distance: 100, Duration: 10, GeometryOffset: 0, TurnStepDetails: { SteeringDirection: "Left", TurnIntensity: "Slight" }, NextRoad: { RoadName: [{ Language: "pt-BR", Value: "Rua A" }] } }] } }] }] });
  assert.equal(aws.steps[0]?.modifier, "slight_left");
  assert.equal(aws.steps[0]?.road_name, "Rua A");
  assert.deepEqual(Object.keys(open).sort(), Object.keys(aws).sort());
  assert.throws(() => normalizeAwsRoute({ Routes: [] }));
  assert.throws(() => normalizeValhallaRoute({ trip: { status: 442 } }));
});
test("T-NAV-09: HTTP aberto e AWS mantêm fornecedor e parâmetros do contrato", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const calculate = createNavigationProvider(config, (async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status: 503 });
  }) as typeof fetch);
  for (const mode of ["open", "aws"] as const) await assert.rejects(calculate(mode, [-46, -23], [-47, -24]), { reason: "navigation_unavailable" });
  assert.equal(calls[0]!.url, "http://routing:8002/route");
  assert.equal(calls[0]!.body.costing, "auto");
  assert.deepEqual(calls[0]!.body.directions_options, { language: "pt-BR", units: "kilometers" });
  assert.equal(calls[0]!.url.includes(config.awsServerKey), false);
  assert.deepEqual(calls[1]!.body, { Origin: [-46, -23], Destination: [-47, -24], TravelMode: "Car", DepartNow: true, TravelStepType: "TurnByTurn", LegGeometryFormat: "Simple", LegAdditionalFeatures: ["TravelStepInstructions", "Summary"], Languages: ["pt-BR"] });
  assert.equal(new URL(calls[1]!.url).hostname, "routes.geo.sa-east-1.amazonaws.com");
});
test("T-NAV-10: teto Redis tem chave própria por organização e intervalo; falha fecha", async () => {
  const calls: string[][] = [];
  const redis = { command: async (...args: string[]) => { calls.push(args); return 1; } };
  assert.equal(await consumeNavigationAllowance(redis, "org-a", "tech-a", "wo-a", config, new Date("2027-01-01T13:00:00Z")), "granted");
  const call = calls[0]!;
  assert.equal(call[0], "EVAL");
  assert.equal(call[2], "3");
  assert.match(call[3]!, /^mobile-navigation:daily:2027-01-01:org-a$/);
  assert.match(call[5]!, /^mobile-navigation:interval:org-a:tech-a:wo-a$/);
  assert.equal(call.some(part => part.includes("latitude")), false);
  assert.equal(await consumeNavigationAllowance({ command: async () => { throw new Error("redis down"); } }, "org-a", "tech-a", "wo-a", config), "unavailable");
  assert.equal(await consumeNavigationAllowance(redis, "org-a", "tech-a", "wo-a", { ...config, dailyTenantCap: 0 }), "daily_cap");
  assert.equal(calls.length, 1);
});
test("T-NAV-11: AWS preserva índice global em várias pernas e número da saída da rotatória", () => {
  const leg = { Geometry: { LineString: [[-46, -23], [-46.1, -23.1]] }, VehicleLegDetails: { TravelSteps: [{ Type: "RoundaboutExit", Distance: 10, Duration: 5, GeometryOffset: 1, RoundaboutExitStepDetails: { RelativeExit: 3, SteeringDirection: "Right" } }] } };
  const route = normalizeAwsRoute({ Routes: [{ Summary: { Distance: 20, Duration: 10 }, Legs: [leg, leg] }] });
  assert.deepEqual(route.steps.map(step => step.geometry_offset), [1, 3]);
  assert.deepEqual(route.steps.map(step => step.exit_number), [3, 3]);
  assert.equal(route.steps[1]?.type, "roundabout_exit");
});
test("T-NAV-12: falha de leitura da configuração mantém bootstrap disponível em off", async () => {
  const { settings, store } = fixture();
  store.forTenant = async () => { throw new Error("database unavailable"); };
  assert.deepEqual(await settings.bootstrap("org-a"), { mode: "off", map_style_url: null });
});
test("T-NAV-13: escolha AWS não chama o fornecedor aberto", async () => {
  const { settings } = fixture();
  await settings.change(admin, "group-a", { ...change, mode: "aws" });
  const { service, calls } = routing(settings);
  await service.route(tech, "wo-a", request);
  assert.equal((calls[0] as { mode: string }).mode, "aws");
  assert.equal((await settings.bootstrap("org-a")).mode, "aws");
});
test("T-NAV-14: teto zero preserva modo configurado e responde 429 sem consultar fornecedor", async () => {
  const { settings, store } = fixture({ dailyTenantCap: 0 });
  await store.put("group-a", { mode: "open", version: 0, reason: "Grupo já configurado", actorId: "admin" });
  const { service, calls } = routing(settings);
  await assert.rejects(service.route(tech, "wo-a", request), { statusCode: 429, reason: "navigation_limit_reached" });
  assert.equal(calls.length, 0);
  assert.equal((await settings.bootstrap("org-a")).mode, "open");
  assert.equal((await settings.list(admin)).options.find(option => option.mode === "open")?.enabled, true);
});
test("T-NAV-15: replay HTTP positivo usa o normalizador do fornecedor escolhido", async () => {
  const openFixture = { trip: { status: 0, units: "kilometers", summary: { length: 0.1, time: 10 }, legs: [{ shape: "~zxzj@~vrvvAvj@vj@", maneuvers: [{ type: 1, begin_shape_index: 0, length: 0.1, time: 10 }] }] } };
  const awsFixture = { Routes: [{ Summary: { Distance: 100, Duration: 10 }, Legs: [{ Geometry: { LineString: [[-46, -23], [-46.0007, -23.0007]] }, VehicleLegDetails: { TravelSteps: [{ Type: "Depart", Distance: 100, Duration: 10, GeometryOffset: 0 }] } }] }] };
  const calculate = createNavigationProvider(config, (async url => Response.json(new URL(url instanceof Request ? url.url : url).hostname === "routing" ? openFixture : awsFixture)) as typeof fetch);
  const open = await calculate("open", [-46, -23], [-46.0007, -23.0007]);
  const aws = await calculate("aws", [-46, -23], [-46.0007, -23.0007]);
  assert.deepEqual(open.geometry, aws.geometry);
  assert.deepEqual(open.geometry[0], [-46, -23]);
  assert.equal(open.distance_meters, aws.distance_meters);
  assert.equal(open.duration_seconds, aws.duration_seconds);
  assert.equal(open.steps[0]?.type, "depart");
  assert.match(open.attribution, /OpenStreetMap/);
  assert.match(aws.attribution, /Amazon Location/);
});
