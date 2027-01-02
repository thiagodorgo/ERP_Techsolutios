import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Request, Response } from "express";

// MFA-30: o navegador só envia e guarda o cookie da confiança nas três rotas que o usam, e só para origem da lista.

const LISTED = "https://web.trusted.example";
const STRANGER = "https://other.trusted.example";
const TRUST_ROUTES = ["/api/v1/auth/login", "/api/v1/auth/mfa/verify", "/api/v1/auth/active-tenant"];
const OTHER_ROUTES = ["/api/v1/auth/refresh", "/api/v1/auth/login-extra", "/api/v1/health"];

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.CORS_ORIGIN = LISTED;

test("credenciais de CORS só nas três rotas da confiança e só para a origem listada", async (t) => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call = (path: string, method: "OPTIONS" | "POST", origin?: string) => fetch(`${base}${path}`, {
    method,
    headers: {
      ...(origin ? { origin } : {}),
      ...(method === "OPTIONS" ? { "access-control-request-method": "POST" } : { "content-type": "application/json" }),
    },
    ...(method === "POST" ? { body: "{}" } : {}),
  });

  for (const method of ["OPTIONS", "POST"] as const) {
    for (const path of [...TRUST_ROUTES, `${TRUST_ROUTES[0]}/`, TRUST_ROUTES[0]!.toUpperCase()]) {
      const listed = await call(path, method, LISTED);
      assert.equal(listed.headers.get("access-control-allow-origin"), LISTED, `${method} ${path}`);
      assert.equal(listed.headers.get("access-control-allow-credentials"), "true", `${method} ${path}`);
      assert.match(listed.headers.get("vary") ?? "", /origin/i);
      const stranger = await call(path, method, STRANGER);
      assert.equal(stranger.headers.get("access-control-allow-origin"), null, `${method} ${path} de fora`);
      const none = await call(path, method);
      assert.equal(none.headers.get("access-control-allow-origin"), null, `${method} ${path} sem origem`);
    }
    for (const path of OTHER_ROUTES) {
      const response = await call(path, method, LISTED);
      assert.equal(response.headers.get("access-control-allow-origin"), LISTED, `${method} ${path}`);
      assert.equal(response.headers.get("access-control-allow-credentials"), null, `${method} ${path}`);
    }
  }
});

test("a origem só vale se estiver na lista; sem lista, só fora de produção", async () => {
  const { isTrustedBrowserOrigin } = await import("../src/modules/auth/services/trusted-browser-cookie.js");
  const from = (origin?: string) => ({ headers: origin ? { origin } : {}, get: (name: string) => (name.toLowerCase() === "origin" ? origin : undefined) }) as unknown as Request;
  assert.equal(isTrustedBrowserOrigin(from(LISTED), [LISTED], true), true);
  assert.equal(isTrustedBrowserOrigin(from(STRANGER), [LISTED], true), false);
  assert.equal(isTrustedBrowserOrigin(from(), [LISTED], true), false);
  assert.equal(isTrustedBrowserOrigin(from("null"), [LISTED], true), false);
  assert.equal(isTrustedBrowserOrigin(from(LISTED), [], true), false);
  assert.equal(isTrustedBrowserOrigin(from(), [], false), false);
});

test("o cookie sai fechado e respeita o limite de dez", async () => {
  const cookie = await import("../src/modules/auth/services/trusted-browser-cookie.js");
  const sent: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
  const response = { cookie: (name: string, value: string, options: Record<string, unknown>) => void sent.push({ name, value, options }) } as unknown as Response;
  const held = Array.from({ length: 12 }, (_, index) => `${cookie.trustedBrowserCookieName("t", `u${index}`)}=valor${index}`);
  const request = { headers: { cookie: ["outro=1", ...held].join("; ") } } as unknown as Request;
  cookie.setTrustedBrowserCookie(request, response, { tenantId: "t", userId: "novo", secret: "ficticio" });
  const created = sent.filter((item) => item.value !== "");
  assert.equal(created.length, 1);
  assert.match(created[0]!.name, /^__Secure-ps-conf-[0-9a-f]{16}$/);
  assert.deepEqual(
    { ...created[0]!.options, maxAge: undefined },
    { httpOnly: true, secure: true, sameSite: "strict", path: "/api/v1/auth", maxAge: undefined },
  );
  assert.equal(created[0]!.options.maxAge, 30 * 24 * 60 * 60 * 1000);
  const cleared = sent.filter((item) => item.value === "");
  assert.equal(cleared.length, held.length + 1 - cookie.TRUSTED_BROWSER_COOKIE_LIMIT);
  assert.ok(cleared.every((item) => item.options.maxAge === 0 && item.name.startsWith("__Secure-ps-conf-")));
});
