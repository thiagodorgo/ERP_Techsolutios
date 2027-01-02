import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import test from "node:test";

// Portal da autoridade — o endereço da posição do aparelho (sessão, aviso, limites e sigilo) e o CORS do portal em outro endereço.
const PORTAL = "https://portal.exemplo.test";
const ESTRANHA = "https://outra.exemplo.test";
const ROTA = "/portal/v1/authority/location/address";
const ROTA_APP = "/portal/v1/authority-mobile/location/address";
const POSICAO = { latitude: -23.556789, longitude: -46.654321 };
const SEGREDO = "segredo-sintetico-do-portal";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.PORTAL_CORS_ORIGIN = PORTAL;

type Provedor = () => Promise<unknown>;

async function mundo(provedor: Provedor = async () => ({ ResultItems: [{ Address: { Street: "Avenida do Porto", AddressNumber: "1240" } }] }), tetoDaOrganizacao = 1_000) {
  const [harnessModule, address, { createAuthorityPortalRouter }, { createAuthorityMobileRouter }, { AuthorityPortalService }, { createPortalApp }, { signAuthoritySession }, { AUTHORITY_LOCATION_NOTICE_VERSION }] = await Promise.all([
    import("./b-app-autoridade-a-harness.js"),
    import("../src/modules/authority/authority-mobile-address.js"),
    import("../src/modules/authority/authority-portal.routes.js"),
    import("../src/modules/authority/authority-mobile.routes.js"),
    import("../src/modules/authority/authority-portal.service.js"),
    import("../src/portal-app.js"),
    import("../src/modules/portal-shared/index.js"),
    import("../src/modules/authority/authority-location-notice.js"),
  ]);
  const h = harnessModule.buildMobileHarness({ minLatencyMs: 0 });
  const portal = new AuthorityPortalService({
    tenantId: h.tenantId, credentials: h.repo, accessLog: h.accessLog, antiAbuse: h.antiAbuse, challengeStore: h.challengeStore,
    logSecret: "segredo-do-log", sessionSecret: SEGREDO, minLatencyMs: 0, challengeTtlMs: 60_000, lockThreshold: 3, lockDurationMs: 60_000,
    scryptParams: harnessModule.FAST_PARAMS,
  } as ConstructorParameters<typeof AuthorityPortalService>[0]);
  const contadores = new Map<string, number>();
  const redis = { fora: false, command: async (_command: string, ...args: readonly string[]) => {
    if (redis.fora) throw new Error("redis fora");
    const key = args[2]!;
    contadores.set(key, (contadores.get(key) ?? 0) + 1);
    return contadores.get(key)!;
  } };
  const consultas: unknown[] = [];
  const falhas: string[] = [];
  const service = new address.AuthorityAddressService({
    enabled: true,
    client: { reverseGeocode: async (payload) => { consultas.push(payload); return provedor(); } },
    consumeCap: address.buildReverseGeocodeCapConsumer(redis, tetoDaOrganizacao, 100_000, () => new Date("2027-01-02T12:00:00Z"), { listYards: async () => ({ items: [], total: 1, limit: 1, offset: 0 }) } as never),
    onFailure: (reason) => void falhas.push(reason),
  });
  const log: string[] = [];
  const app = createPortalApp({
    authorityRouter: createAuthorityPortalRouter(async () => portal, ...(Array(11).fill(undefined) as []), async () => service),
    authorityMobileRouter: createAuthorityMobileRouter(async () => h.service, undefined, undefined, async () => service),
    logDestination: new Writable({ write(chunk, _encoding, done) { log.push(String(chunk)); done(); } }),
  } as Parameters<typeof createPortalApp>[0]);
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const chamar = async (rota: string, headers: Record<string, string>, body: unknown) => {
    const response = await fetch(base + rota, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as { data?: { address: string | null; reason?: string }; error?: { code: string } } };
  };
  return {
    h, base, redis, contadores, consultas, falhas, log: () => log.join(""),
    fechar: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
    credencial: async (aceitou = true) => {
      const username = `orgao.${randomUUID().slice(0, 8)}`;
      const password = "senha-sintetica-longa";
      const id = await harnessModule.seedCredential(h.repo, h.tenantId, { username, password });
      if (aceitou) {
        await h.repo.acceptLocationNotice({
          tenantId: h.tenantId, id, version: AUTHORITY_LOCATION_NOTICE_VERSION, acceptedAt: new Date(),
          logEntry: { tenantId: h.tenantId, portal: "AUTHORITY", action: "LOCATION_NOTICE_ACCEPTED", outcome: "ACCEPTED", occurredAt: new Date() } as never,
        });
      }
      const sessao = await signAuthoritySession({ credentialId: id }, { secret: SEGREDO });
      return {
        id,
        noPortal: (body: unknown = POSICAO) => chamar(ROTA, { authorization: `Bearer ${sessao}` }, body),
        noApp: async () => {
          const token = await harnessModule.mintAuthoritySession(h.service, { username, password, ip: "203.0.113.9" });
          return (body: unknown = POSICAO) => chamar(ROTA_APP, { "x-authority-session": token }, body);
        },
      };
    },
    semSessao: (authorization = "") => chamar(ROTA, authorization ? { authorization } : {}, POSICAO),
  };
}

test("T-END-01 sem sessão, sem aceite, suspensa ou com posição errada não há consulta", async () => {
  const m = await mundo();
  try {
    assert.equal((await m.semSessao()).status, 401);
    assert.equal((await m.semSessao("Bearer qualquer")).status, 401);
    const pendente = await (await m.credencial(false)).noPortal();
    assert.equal(pendente.status, 403);
    assert.equal(pendente.body.error?.code, "LOCATION_NOTICE_REQUIRED");
    const c = await m.credencial();
    for (const body of [{}, { latitude: 91, longitude: 0 }, { latitude: "-23", longitude: "-46" }, { ...POSICAO, tenantId: "outra" }, { ...POSICAO, credentialId: "outra" }]) {
      assert.equal((await c.noPortal(body)).status, 400, JSON.stringify(body));
    }
    await m.h.repo.updateStatus(m.h.tenantId, c.id, "SUSPENDED");
    assert.equal((await c.noPortal()).status, 401);
    assert.equal(m.consultas.length + m.contadores.size, 0);
  } finally { await m.fechar(); }
});

test("T-END-02 devolve o endereço e não deixa posição nem endereço em log ou trilha", async () => {
  const m = await mundo();
  try {
    const c = await m.credencial();
    assert.deepEqual(await c.noPortal(), { status: 200, body: { data: { address: "Avenida do Porto, 1240" } } });
    assert.equal(m.consultas.length, 1);
    const rastro = m.log() + JSON.stringify(m.h.accessLog) + [...m.contadores.keys()].join(" ");
    assert.ok(m.log().includes(ROTA), "controle: o pedido HTTP foi registrado");
    for (const segredo of ["23.556789", "46.654321", "Avenida do Porto"]) assert.ok(!rastro.includes(segredo), segredo);
    assert.deepEqual(m.falhas, []);
  } finally { await m.fechar(); }
});

test("T-END-03 a 61ª consulta da credencial, somando portal e aplicativo, não chega ao provedor nem gasta o teto dos outros", async () => {
  const m = await mundo();
  try {
    const gasta = await m.credencial();
    const noApp = await gasta.noApp();
    for (let i = 0; i < 30; i += 1) {
      assert.ok((await gasta.noPortal()).body.data?.address);
      assert.ok((await noApp()).body.data?.address);
    }
    const organizacao = () => [...m.contadores].filter(([key]) => !key.includes(":credential:")).map(([, count]) => count);
    assert.deepEqual(organizacao(), [60, 60], "organização e geral");
    for (const consultar of [gasta.noPortal, noApp]) {
      assert.deepEqual(await consultar(), { status: 200, body: { data: { address: null, reason: "daily_cap" } } });
    }
    assert.equal(m.consultas.length, 60);
    assert.deepEqual(organizacao(), [60, 60], "quem passou do próprio limite não gasta o da organização");
    assert.deepEqual(m.falhas, ["limite", "limite"]);

    const outra = await m.credencial();
    assert.ok((await outra.noPortal()).body.data?.address);
    assert.equal(m.consultas.length, 61);
  } finally { await m.fechar(); }
});

test("T-END-04 contador fora não consulta; teto da organização, recusa e queda do provedor registram só o motivo", async () => {
  const { AmazonLocationError } = await import("../src/integrations/amazon-location/index.js");
  const casos = [
    { provedor: async () => { throw new AmazonLocationError("upstream_error", 403); }, motivo: "recusada", resposta: "unavailable", consultas: 1 },
    { provedor: async () => { throw new AmazonLocationError("upstream_error", 502); }, motivo: "indisponivel", resposta: "unavailable", consultas: 1 },
    { provedor: async () => { throw new AmazonLocationError("timeout"); }, motivo: "indisponivel", resposta: "unavailable", consultas: 1 },
    { provedor: async () => ({ ResultItems: [] }), motivo: "indisponivel", resposta: "unavailable", consultas: 1 },
    { provedor: undefined, teto: 0, motivo: "limite", resposta: "daily_cap", consultas: 0 },
    { provedor: undefined, redisFora: true, motivo: "indisponivel", resposta: "unavailable", consultas: 0 },
  ];
  for (const caso of casos) {
    const m = await mundo(caso.provedor, caso.teto);
    try {
      m.redis.fora = caso.redisFora ?? false;
      assert.deepEqual(await (await m.credencial()).noPortal(), { status: 200, body: { data: { address: null, reason: caso.resposta } } });
      assert.equal(m.consultas.length, caso.consultas, caso.motivo);
      assert.deepEqual(m.falhas, [caso.motivo]);
    } finally { await m.fechar(); }
  }
});

test("T-CORS-01 o portal em outro endereço usa a API; origem fora da lista não recebe permissão", async () => {
  const m = await mundo();
  const preflight = (origin: string, path: string, method: string, headers: string) => fetch(m.base + path, {
    method: "OPTIONS", headers: { origin, "access-control-request-method": method, "access-control-request-headers": headers },
  });
  const lista = (response: Response, header: string) => (response.headers.get(header) ?? "").toLowerCase().split(",").map((item) => item.trim());
  try {
    for (const [path, method] of [
      [ROTA, "POST"], ["/portal/v1/authority/removals/x/photos", "POST"], ["/portal/v1/authority/removals/x/photos/y", "GET"],
      ["/portal/v1/authority/login", "POST"], ["/portal/v1/authority/monthly-information/export", "GET"],
    ] as const) {
      const ok = await preflight(PORTAL, path, method, "authorization,content-type");
      assert.equal(ok.headers.get("access-control-allow-origin"), PORTAL, path);
      assert.ok(lista(ok, "access-control-allow-methods").includes(method.toLowerCase()));
      assert.deepEqual(lista(ok, "access-control-allow-headers").sort(), ["authorization", "content-type"]);
      assert.equal(ok.headers.get("access-control-allow-credentials"), null);
      assert.match(ok.headers.get("vary") ?? "", /origin/i);
      const nao = await preflight(ESTRANHA, path, method, "authorization,content-type");
      assert.equal(nao.headers.get("access-control-allow-origin"), null, path);
    }
    for (const [origin, allowed] of [[PORTAL, PORTAL], [ESTRANHA, null]] as const) {
      const response = await fetch(m.base + ROTA, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
      assert.equal(response.headers.get("access-control-allow-origin"), allowed);
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      if (allowed) assert.match(response.headers.get("access-control-expose-headers") ?? "", /content-disposition/i, "o nome do arquivo baixado");
    }
  } finally { await m.fechar(); }
});
