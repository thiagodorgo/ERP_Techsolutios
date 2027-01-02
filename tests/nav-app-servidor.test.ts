import assert from "node:assert/strict";
import test from "node:test";

// Navegação do app pela AWS com chave e liga/desliga próprios. Nenhum caso chama a AWS: o `fetch` é sempre trocado.
// As chaves abaixo são de mentira e entram no ambiente ANTES da carga dos módulos (o saneador de log lê uma vez só).
const ADDRESS_KEY = "teste-chave-endereco-111";
const ROUTE_KEY = "teste-chave-rota-app-222";
const MAP_KEY = "teste-chave-mapa-app-333";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.AWS_LOCATION_REGION = "sa-east-1";
process.env.AWS_LOCATION_SERVER_KEY = ADDRESS_KEY;
process.env.MOBILE_NAVIGATION_AWS_SERVER_KEY = ROUTE_KEY;
process.env.AWS_LOCATION_MOBILE_MAP_KEY = MAP_KEY;
process.env.MOBILE_NAVIGATION_CAP_PER_TENANT_DAY = "10";
process.env.MOBILE_NAVIGATION_CAP_GLOBAL_DAY = "10";

const { env, envSchema } = await import("../src/config/env.js");
const { NavigationSettingsService, MemoryNavigationSettingsStore, createDefaultNavigationSettings } = await import("../src/modules/mobile-navigation/navigation-settings.js");
const { NavigationService } = await import("../src/modules/mobile-navigation/navigation.service.js");
const { createNavigationProvider, normalizeAwsRoute } = await import("../src/modules/mobile-navigation/navigation-providers.js");
const { consumeNavigationAllowance } = await import("../src/modules/mobile-navigation/navigation-limits.js");
const { createDefaultGeoRoutingService, GeoRoutingService } = await import("../src/modules/geo-routing/geo-routing.service.js");
const { sanitizeForLog } = await import("../src/infra/logging/log-sanitizer.js");

type Flags = { MOBILE_NAVIGATION_AWS_ENABLED: boolean; AWS_LOCATION_ROUTES_ENABLED: boolean };
const mutableEnv = env as unknown as Flags & Record<string, unknown>;
const admin = { tenantId: "platform", userId: "admin", roles: ["platform_admin"], permissions: [] };
const techA = { tenantId: "org-a", userId: "tech-a", roles: ["technician"], permissions: ["work_orders:update"] };
const techB = { ...techA, tenantId: "org-b", userId: "tech-b" };
const body = { leg: "pickup", position: { latitude: -23, longitude: -46 }, reason: "start" };
const awsAnswer = {
  Routes: [{ Summary: { Distance: 100, Duration: 10 }, Legs: [{
    Geometry: { LineString: [[-46, -23], [-46.1, -23.1]] },
    VehicleLegDetails: { TravelSteps: [{ Type: "Depart", Distance: 100, Duration: 10, GeometryOffset: 0 }] },
  }] }],
};

/** Troca o `fetch` global, aplica as duas chaves liga/desliga e devolve as URLs chamadas. */
async function withFlags(flags: Flags, run: (urls: URL[]) => Promise<void>, answer: () => Response = () => Response.json(awsAnswer)): Promise<void> {
  const realFetch = globalThis.fetch;
  const before = { nav: mutableEnv.MOBILE_NAVIGATION_AWS_ENABLED, web: mutableEnv.AWS_LOCATION_ROUTES_ENABLED };
  const urls: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(new URL(input instanceof Request ? input.url : input));
    return answer();
  }) as typeof fetch;
  Object.assign(mutableEnv, flags);
  try { await run(urls); } finally {
    globalThis.fetch = realFetch;
    Object.assign(mutableEnv, { MOBILE_NAVIGATION_AWS_ENABLED: before.nav, AWS_LOCATION_ROUTES_ENABLED: before.web });
  }
}

/** Redis de memória: devolve a resposta da reserva pedida; quem prova o script é tests/d01-navsrv-db.test.ts. */
function fakeRedis(reply: () => unknown) {
  return { command: async () => reply() as never };
}

/** O serviço com a configuração de produção (lida do ambiente), só o grupo de org-a em "Tudo AWS". */
async function appNavigation(redisReply: () => unknown = () => 1, groupMode: "aws" | "off" = "aws") {
  const { config } = await createDefaultNavigationSettings();
  const store = new MemoryNavigationSettingsStore([{ id: "ga", name: "Grupo A" }, { id: "gb", name: "Grupo B" }], { "org-a": "ga", "org-b": "gb" });
  await store.put("ga", { mode: groupMode, version: 0, reason: "Teste da navegação", actorId: "admin" });
  const settings = new NavigationSettingsService(store, config);
  const service = new NavigationService(settings, {
    authorize: async () => undefined,
    loadDestination: async () => [-46.1, -23.1],
    consume: (tenant, user, workOrder, limits) => consumeNavigationAllowance(fakeRedis(redisReply), tenant, user, workOrder, limits),
    calculate: createNavigationProvider(config),
  });
  return { settings, service };
}

/** O serviço das rotas web com as opções de produção; só a OS, os pátios e o Redis são de teste. */
function webRoutes(onReserve: () => void = () => undefined) {
  const { options } = createDefaultGeoRoutingService() as unknown as { options: ConstructorParameters<typeof GeoRoutingService>[0] };
  let count = 0;
  return new GeoRoutingService({
    ...options,
    routeTenantCap: 10, routeGlobalCap: 10, tollTenantCap: 10, tollGlobalCap: 10,
    yards: { listYards: async () => ({ items: [], total: 1 }) } as unknown as typeof options.yards,
    redis: { command: async (command: string) => { if (command !== "EVAL") return null; onReserve(); return ++count; } } as unknown as typeof options.redis,
    loadEndpoints: async () => ({ start: [-46, -23], destination: [-46.1, -23.1] }),
  });
}

test("NAV-SRV-01: navegação ligada não abre as rotas web", async () => {
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: false }, async urls => {
    const { service, settings } = await appNavigation();
    assert.equal((await settings.bootstrap("org-a")).mode, "aws");
    let webReserves = 0;
    const web = webRoutes(() => { webReserves++; });
    const actor = techA as unknown as Parameters<typeof web.getForWorkOrder>[0];
    const single = await web.getForWorkOrder(actor, "wo");
    assert.equal(single.mode, "straight-line");
    assert.equal(single.reason, "disabled");
    assert.equal(webReserves, 0, "a rota web para antes até de contar");
    assert.equal(urls.length, 0, "a rota web não chama a AWS");
    assert.equal((web as unknown as { options: { client: { enabled: boolean } } }).options.client.enabled, false, "a segunda trava, no cliente, também fica fechada");
    await service.route(techA, "wo", body);
    assert.equal(urls.length, 1, "a rota do app chama uma vez");
  });
});

test("NAV-SRV-02: rotas web ligadas não ligam a navegação do app", async () => {
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: false, AWS_LOCATION_ROUTES_ENABLED: true }, async urls => {
    const { service, settings } = await appNavigation();
    assert.deepEqual(await settings.bootstrap("org-a"), { mode: "off", map_style_url: null });
    assert.equal(settings.options().find(option => option.mode === "aws")?.enabled, false);
    await assert.rejects(service.route(techA, "wo", body), { statusCode: 409, reason: "navigation_disabled" });
    assert.equal(urls.length, 0);
  });
});

test("NAV-SRV-03: cada serviço usa só a própria chave", async () => {
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: true }, async urls => {
    const { service } = await appNavigation();
    await service.route(techA, "wo", body);
    const web = webRoutes();
    await web.getForWorkOrder(techA as unknown as Parameters<typeof web.getForWorkOrder>[0], "wo");
    assert.deepEqual(urls.map(url => url.searchParams.get("key")), [ROUTE_KEY, ADDRESS_KEY]);
  });
});

test("NAV-SRV-04: sem a chave própria a navegação fica desligada, mesmo com a chave de endereço", async () => {
  const before = mutableEnv.MOBILE_NAVIGATION_AWS_SERVER_KEY;
  mutableEnv.MOBILE_NAVIGATION_AWS_SERVER_KEY = "";
  try {
    await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: true }, async urls => {
      const { service, settings } = await appNavigation();
      assert.equal((await settings.bootstrap("org-a")).mode, "off");
      await assert.rejects(service.route(techA, "wo", body), { statusCode: 409 });
      assert.equal(urls.length, 0);
    });
  } finally { mutableEnv.MOBILE_NAVIGATION_AWS_SERVER_KEY = before; }
});

test("NAV-SRV-05: pedido cedo demais é temporário (503); teto do dia é definitivo (429); nenhum chama a AWS", async () => {
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: false }, async urls => {
    const early = await appNavigation(() => 2);
    await assert.rejects(early.service.route(techA, "wo", { ...body, reason: "off_route" }), { statusCode: 503, reason: "navigation_retry_later" });
    const capped = await appNavigation(() => 0);
    await assert.rejects(capped.service.route(techA, "wo", body), { statusCode: 429, reason: "navigation_limit_reached" });
    assert.equal(urls.length, 0);
  });
});

test("NAV-SRV-06: contador fora do ar ou com resposta estranha não chama a AWS e responde 503", async () => {
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: false }, async urls => {
    for (const reply of [() => { throw new Error("redis fora"); }, () => null, () => "", () => "OK", () => -1, () => 3]) {
      const { service } = await appNavigation(reply);
      await assert.rejects(service.route(techA, "wo", body), { statusCode: 503, reason: "navigation_unavailable" });
    }
    assert.equal(urls.length, 0);
  });
});

test("NAV-SRV-07: a reserva vem antes da chamada paga, e a tentativa que falha continua contada", async () => {
  const order: string[] = [];
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: false }, async () => {
    const { service } = await appNavigation(() => { order.push("reserva"); return 1; });
    await assert.rejects(service.route(techA, "wo", body), { statusCode: 503, reason: "navigation_unavailable" });
  }, () => { order.push("aws"); return new Response("{}", { status: 500 }); });
  assert.deepEqual(order, ["reserva", "aws"]);
});

test("NAV-SRV-08: grupo desligado responde 409 sem contar nem chamar; outra organização não recebe mapa nem rota", async () => {
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: false }, async urls => {
    let reserves = 0;
    const reply = () => { reserves++; return 1; };
    const off = await appNavigation(reply, "off");
    await assert.rejects(off.service.route(techA, "wo", body), { statusCode: 409, reason: "navigation_disabled" });
    const on = await appNavigation(reply);
    assert.deepEqual(await on.settings.bootstrap("org-b"), { mode: "off", map_style_url: null });
    await assert.rejects(on.service.route(techB, "wo", body), { statusCode: 409, reason: "navigation_disabled" });
    assert.equal(reserves, 0);
    assert.equal(urls.length, 0);
  });
});

test("NAV-SRV-09: só a chave de mapa sai, e só no endereço de mapa; log apaga as três chaves", async () => {
  await withFlags({ MOBILE_NAVIGATION_AWS_ENABLED: true, AWS_LOCATION_ROUTES_ENABLED: false }, async () => {
    const { settings, service } = await appNavigation();
    const boot = await settings.bootstrap("org-a");
    assert.equal(new URL(boot.map_style_url!).searchParams.get("key"), MAP_KEY);
    const visible = JSON.stringify([await settings.list(admin), await service.route(techA, "wo", body)]);
    for (const key of [ADDRESS_KEY, ROUTE_KEY, MAP_KEY]) assert.equal(visible.includes(key), false);
    for (const key of [ADDRESS_KEY, ROUTE_KEY]) assert.equal(JSON.stringify(boot).includes(key), false);
  });
  for (const key of [ADDRESS_KEY, ROUTE_KEY, MAP_KEY]) {
    const url = `https://exemplo.invalid/v2?key=${key}&a=1`;
    const error = Object.assign(new Error(`falha em ${url}`), { cause: new Error(key) });
    const line = JSON.stringify(sanitizeForLog({ url, error, lista: [key] }));
    assert.equal(line.includes(key), false, line);
  }
});

const PRODUCTION = {
  NODE_ENV: "production",
  JWT_SECRET: "a-real-production-secret-with-32-plus-chars",
  JWT_REFRESH_SECRET: "a-real-production-refresh-secret",
  CORS_ORIGIN: "https://app.exemplo.com",
  PORTAL_SESSION_SECRET: "a-real-production-portal-session-secret",
  PORTAL_LOG_SECRET: "a-real-production-portal-log-secret",
  PORTAL_AUTHORITY_SESSION_SECRET: "a-real-production-authority-session-secret",
  PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: "a-real-production-authority-mobile-session-secret",
  PORTAL_TENANT_ID: "00000000-0000-0000-0000-000000000001",
  PORTAL_CORS_ORIGIN: "https://consulta.exemplo.com",
  CORE_SAAS_PERSISTENCE: "prisma",
  DATABASE_URL: "postgresql://erp:erp@db.interno.exemplo.com:5432/erp?schema=public",
  JOBS_WORKER_ENABLED: "true",
  REDIS_URL: "redis://redis.interno.exemplo.com:6379",
  CHECKLIST_STORAGE_PROVIDER: "s3",
  CHECKLIST_STORAGE_S3_BUCKET: "erp-teste-evidencia",
  CHECKLIST_STORAGE_S3_REGION: "us-east-1",
  CHECKLIST_STORAGE_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com",
};
const NAVIGATION_ON = {
  AWS_LOCATION_REGION: "sa-east-1",
  MOBILE_NAVIGATION_AWS_ENABLED: "true",
  MOBILE_NAVIGATION_AWS_SERVER_KEY: ROUTE_KEY,
  AWS_LOCATION_MOBILE_MAP_KEY: MAP_KEY,
  MOBILE_NAVIGATION_CAP_PER_TENANT_DAY: "1000",
  MOBILE_NAVIGATION_CAP_GLOBAL_DAY: "1000",
  MOBILE_NAVIGATION_MIN_INTERVAL_SECONDS: "5",
};

test("NAV-SRV-10: produção sobe com a navegação desligada (padrão) e com a configuração completa, sem ligar o mapa web", () => {
  const off = envSchema.safeParse(PRODUCTION);
  assert.equal(off.success, true, JSON.stringify(off.error?.issues));
  assert.equal(off.data?.MOBILE_NAVIGATION_AWS_ENABLED, false);
  const on = envSchema.safeParse({ ...PRODUCTION, ...NAVIGATION_ON });
  assert.equal(on.success, true, JSON.stringify(on.error?.issues));
  assert.equal(on.data?.MOBILE_NAVIGATION_AWS_ENABLED, true);
  assert.equal(on.data?.AWS_LOCATION_ROUTES_ENABLED, false);
  assert.equal(on.data?.GEOCODING_ENABLED, false);
});

test("NAV-SRV-11: produção ligada e incompleta recusa subir, sem escrever chave no motivo", () => {
  const cases: Record<string, Record<string, string>> = {
    "sem chave de rotas": { MOBILE_NAVIGATION_AWS_SERVER_KEY: "" },
    "sem chave de mapa": { AWS_LOCATION_MOBILE_MAP_KEY: "" },
    "região inválida": { AWS_LOCATION_REGION: "sao-paulo" },
    "rota igual a mapa": { AWS_LOCATION_MOBILE_MAP_KEY: ROUTE_KEY },
    "rota igual a endereço": { AWS_LOCATION_SERVER_KEY: ROUTE_KEY },
    "mapa igual a endereço": { AWS_LOCATION_SERVER_KEY: MAP_KEY },
    "teto da organização zero": { MOBILE_NAVIGATION_CAP_PER_TENANT_DAY: "0" },
    "teto global zero": { MOBILE_NAVIGATION_CAP_GLOBAL_DAY: "0" },
  };
  for (const [name, override] of Object.entries(cases)) {
    const result = envSchema.safeParse({ ...PRODUCTION, ...NAVIGATION_ON, ...override });
    assert.equal(result.success, false, name);
    const issues = result.error!.issues;
    assert.deepEqual(issues.map(issue => issue.path.join(".")), ["MOBILE_NAVIGATION_AWS_ENABLED"], name);
    for (const key of [ROUTE_KEY, MAP_KEY]) assert.equal(JSON.stringify(issues).includes(key), false, name);
  }
});

// Resposta no formato publicado da AWS (RouteVehicleTravelStep e RouteRoundaboutPassStepDetails: lado, ângulo e
// intensidade, sem número de saída). É montada da documentação: nenhuma chamada à AWS foi feita para gravá-la.
const roundaboutAnswer = (details: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) => ({
  Routes: [{ Summary: { Distance: 200, Duration: 20 }, Legs: [{
    Geometry: { LineString: [[-46, -23], [-46.05, -23.05], [-46.1, -23.1]] },
    VehicleLegDetails: { TravelSteps: [
      { Type: "Depart", Distance: 100, Duration: 10, GeometryOffset: 0 },
      { Type: "RoundaboutPass", Distance: 100, Duration: 10, GeometryOffset: 1, NextRoad: { RoadName: [{ Language: "pt-BR", Value: "Avenida B" }] }, ...(details ? { RoundaboutPassStepDetails: { Intersection: [], ...details } } : {}), ...extra },
      { Type: "Arrive", Distance: 0, Duration: 0, GeometryOffset: 2 },
    ] },
  }] }],
});

test("NAV-SRV-12: rotatória em que se passa reto chega ao app como rotatória, com o lado, e nunca como manobra desconhecida", () => {
  const cases: [Record<string, unknown> | undefined, string | null][] = [
    [{ SteeringDirection: "Straight", TurnAngle: 0, TurnIntensity: "Typical" }, "straight"],
    [{ SteeringDirection: "Right", TurnAngle: 85, TurnIntensity: "Typical" }, "right"],
    [{ SteeringDirection: "Left", TurnAngle: -30, TurnIntensity: "Slight" }, "slight_left"],
    [{}, null],
    [undefined, null],
  ];
  for (const [details, modifier] of cases) {
    const step = normalizeAwsRoute(roundaboutAnswer(details)).steps[1]!;
    assert.deepEqual([step.type, step.modifier, step.exit_number, step.road_name], ["roundabout_enter", modifier, null, "Avenida B"]);
  }
});

test("NAV-SRV-13: na rotatória, só o número relativo vira saída; a placa da rodovia não", () => {
  assert.equal(normalizeAwsRoute(roundaboutAnswer({ RelativeExit: 2 })).steps[1]!.exit_number, 2);
  assert.equal(normalizeAwsRoute(roundaboutAnswer({}, { ExitNumber: [{ Value: "42" }] })).steps[1]!.exit_number, null);
});
