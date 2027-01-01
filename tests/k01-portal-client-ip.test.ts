import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express, { Router, type Request } from "express";

import { env, envSchema } from "../src/config/env.js";
import { apiClientIp } from "../src/infra/http/client-ip.js";
import { rateLimitAddress } from "../src/infra/http/rate-limit-address.js";
import { createAuthRouter } from "../src/modules/auth/routes/auth.routes.js";
import { ipHash } from "../src/modules/portal-shared/index.js";
import { createPortalApp } from "../src/portal-app.js";
import { requestIpPrefix } from "../src/modules/auction/auction-lot-public.ip.js";

const SECRET = "chave-de-origem-somente-para-teste-0001";
const EDGE = "198.51.100.77";

async function withServer(app: express.Express, run: (port: number) => Promise<void>) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// http.request aceita cabeçalho REPETIDO na rede (fetch junta antes de enviar).
function send(port: number, method: string, path: string, headers: Record<string, string | string[]>, body = ""): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, method, path, agent: false, headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, text }));
    });
    request.on("error", reject);
    request.end(body);
  });
}

test("K01-IP-1 limite por IP conta o bloco /64 do IPv6 e o IPv4 inteiro", () => {
  assert.equal(rateLimitAddress("2001:db8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(rateLimitAddress("2001:0DB8:1:2:ffff:eeee:dddd:cccc"), "2001:db8:1:2::/64");
  assert.equal(rateLimitAddress("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(rateLimitAddress("::1"), "0:0:0:0::/64");
  assert.notEqual(rateLimitAddress("2001:db8:1:3::1"), rateLimitAddress("2001:db8:1:2::1"));
  assert.equal(rateLimitAddress("::ffff:192.0.2.1"), "192.0.2.1");
  assert.equal(rateLimitAddress("192.0.2.2"), "192.0.2.2");
  assert.equal(rateLimitAddress("unknown"), "unknown");
  assert.equal(ipHash("s", "2001:db8:1:2::1"), ipHash("s", "2001:db8:1:2:9:9:9:9"));
  assert.notEqual(ipHash("s", "192.0.2.1"), ipHash("s", "192.0.2.2"));
});

test("K01-IP-2 salto do CloudFront na API só conta com a chave de origem", () => {
  const read = (forwarded: string, key?: string | string[], secret = SECRET, hops = 1) => apiClientIp({
    socket: { remoteAddress: "10.0.0.5" }, headers: { "x-forwarded-for": forwarded, "x-erp-origem": key },
  } as unknown as Request, hops, secret);
  assert.equal(read(`192.0.2.9, 203.0.113.1, ${EDGE}`, SECRET), "203.0.113.1");
  // Direto no balanceador: a última entrada é a escrita por ele, e o que veio à esquerda é invenção.
  assert.equal(read("192.0.2.9, 203.0.113.1"), "203.0.113.1");
  for (const key of ["", "errada", `${SECRET}x`, [SECRET, SECRET]]) assert.equal(read("192.0.2.9, 203.0.113.1", key), "203.0.113.1");
  assert.equal(read("192.0.2.9, 203.0.113.1", "", ""), "203.0.113.1", "sem chave configurada, cabeçalho vazio não vale");
  assert.equal(read("192.0.2.9, 203.0.113.1", SECRET, SECRET, 0), "10.0.0.5");
});

test("K01-IP-3 a chave de origem tem 32 caracteres ou mais, ou fica vazia", () => {
  assert.equal(envSchema.parse({}).EDGE_ORIGIN_SECRET, "");
  assert.equal(envSchema.safeParse({ EDGE_ORIGIN_SECRET: "curta" }).success, false);
  assert.equal(envSchema.parse({ EDGE_ORIGIN_SECRET: SECRET }).EDGE_ORIGIN_SECRET, SECRET);
});

test("K01-IP-4 todas as superfícies do portal ignoram o IP inventado, repetido, vazio e curto", async () => {
  const previous = env.PORTAL_TRUSTED_PROXY_HOPS;
  env.PORTAL_TRUSTED_PROXY_HOPS = 2;
  const router = Router();
  router.use((request, response) => { response.json({ ip: request.ip }); });
  const app = createPortalApp({ authorityRouter: router, authorityMobileRouter: router, ownerRouter: router, auctioneerRouter: router, externalRouter: router });
  const paths = [
    "authority/login", "authority/challenge", "authority/access-link/redeem", "authority/custodies/x/documents",
    "authority/presentations/x/y/repair-photos", "authority-mobile/challenge", "authority-mobile/removals/x/photos",
    "owner/lookup", "owner/payment", "auctioneer/acesso", "auctioneer/links/x", "external/vehicle-status",
  ];
  try {
    await withServer(app, async (port) => {
      for (const path of paths) {
        const ip = async (forwarded?: string | string[]) =>
          (JSON.parse((await send(port, "POST", `/portal/v1/${path}`, forwarded === undefined ? {} : { "x-forwarded-for": forwarded })).text) as { ip: string }).ip;
        assert.equal(await ip(`203.0.113.1, ${EDGE}`), "203.0.113.1", path);
        assert.equal(await ip(`192.0.2.9, 203.0.113.1, ${EDGE}`), "203.0.113.1", path);
        assert.equal(await ip(["192.0.2.9", `203.0.113.1, ${EDGE}`]), "203.0.113.1", path);
        assert.equal(await ip(`2001:DB8::5, ${EDGE}`), "2001:db8::5", path);
        for (const bad of [undefined, "", ",", EDGE, `lixo, ${EDGE}`, `, ${EDGE}`]) assert.equal(await ip(bad), "127.0.0.1", `${path} ${String(bad)}`);
      }
    });
  } finally {
    env.PORTAL_TRUSTED_PROXY_HOPS = previous;
  }
});

test("K01-IP-5 login principal: quem passa pelo CloudFront não divide limite, e trocar de IPv6 no mesmo bloco não escapa", async () => {
  const previous = env.EDGE_ORIGIN_SECRET;
  env.EDGE_ORIGIN_SECRET = SECRET;
  const app = express();
  app.use(express.json());
  app.use("/auth", createAuthRouter({ trustedProxyHops: 1, loginIpRateLimit: { config: { capacity: 2, refillTokens: 2, refillIntervalMs: 3_600_000 } } }));
  try {
    await withServer(app, async (port) => {
      const login = async (forwarded: string, key?: string) =>
        (await send(port, "POST", "/auth/login", { "content-type": "application/json", "x-forwarded-for": forwarded, ...(key ? { "x-erp-origem": key } : {}) }, "{}")).status;
      const edge = (client: string) => login(`${client}, ${EDGE}`, SECRET);
      assert.deepEqual([await edge("203.0.113.1"), await edge("203.0.113.1"), await edge("203.0.113.1")], [400, 400, 429]);
      assert.equal(await edge("203.0.113.2"), 400, "outra pessoa na mesma borda");
      assert.deepEqual([await login("1.1.1.1, 203.0.113.3"), await login("1.1.1.2, 203.0.113.3"), await login("1.1.1.3, 203.0.113.3")], [400, 400, 429], "direto no balanceador, trocar a esquerda não escapa");
      assert.deepEqual([await edge("2001:db8:1:2::1"), await edge("2001:db8:1:2::2"), await edge("2001:db8:1:2::3")], [400, 400, 429]);
    });
  } finally {
    env.EDGE_ORIGIN_SECRET = previous;
  }
});

test("K01-IP-6 a origem resumida do link público nunca guarda o endereço IPv6 inteiro", () => {
  const prefix = (ip: string) => requestIpPrefix({ ip, socket: {} } as unknown as Request);
  assert.equal(prefix("2001:db8::1"), "2001:0db8:0000:0000::/56");
  assert.equal(prefix("2001:db8:85a3:123:4567:89ab:cdef:1"), "2001:0db8:85a3:0123::/56");
  assert.equal(prefix("203.0.113.42"), "203.0.113.0/24");
});
