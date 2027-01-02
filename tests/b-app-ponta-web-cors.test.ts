import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

const LISTED = "https://authority-web.test";
const STRANGER = "https://other.test";

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.CORS_ORIGIN = LISTED;
process.env.PORTAL_CORS_ORIGIN = LISTED;

async function listen(app: RequestListener, context: TestContext): Promise<string> {
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(
    () => new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function headerValues(response: Response, header: string): string[] {
  return (response.headers.get(header) ?? "").split(",").map((value) => value.trim());
}

test("API e portal aceitam só a origem listada", async (context) => {
  const [
    { createApp },
    { createPortalApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/portal-app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const service = new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()));
  const api = await listen(createApp(service), context);
  const portal = await listen(createPortalApp(), context);
  assert.notEqual(api, portal);

  const cases = [
    { url: `${api}/api/v1/auth/login`, method: "POST", headers: ["content-type"] },
    {
      url: `${portal}/portal/v1/authority-mobile/removals`,
      method: "GET",
      headers: ["x-authority-session", "content-type"],
    },
    {
      url: `${portal}/portal/v1/authority-mobile/bootstrap`,
      method: "POST",
      headers: ["x-authority-session", "content-type"],
    },
  ];

  for (const route of cases) {
    for (const origin of [LISTED, "https://authority-web.test.other.test", "null", STRANGER]) {
      const label = `${route.method} ${route.url} · Origin: ${origin}`;
      const response = await fetch(route.url, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": route.method,
          "access-control-request-headers": route.headers.join(", "),
        },
      });

      assert.equal(response.headers.get("access-control-allow-origin"), origin === LISTED ? LISTED : null, label);
      // MFA-30: a entrada da web guarda o cookie da confiança; o portal da autoridade segue sem credenciais.
      const trusts = route.url === `${api}/api/v1/auth/login`;
      assert.equal(response.headers.get("access-control-allow-credentials"), trusts ? "true" : null, label);
      if (origin === LISTED) {
        assert.equal(response.status, 204, label);
        assert.ok(headerValues(response, "access-control-allow-methods").includes(route.method), label);
        assert.deepEqual(headerValues(response, "access-control-allow-headers"), route.headers, label);
      }
      await response.arrayBuffer();
    }
  }
});

test("o leitor de produção exige lista explícita nas duas variáveis de CORS", async () => {
  const { envSchema } = await import("../src/config/env.js");
  const keys = ["CORS_ORIGIN", "PORTAL_CORS_ORIGIN"] as const;
  const production = {
    NODE_ENV: "production",
    CORS_ORIGIN: LISTED,
    PORTAL_CORS_ORIGIN: LISTED,
  };

  // Valida só as duas listas. O schema também cobra as demais configurações
  // de produção, que não são necessárias para este teste.
  const corsIssues = (input: typeof production) => {
    const result = envSchema.safeParse(input);
    return result.success
      ? []
      : result.error.issues.filter(({ path }) => keys.some((key) => path[0] === key));
  };

  assert.deepEqual(corsIssues(production), []);
  for (const key of keys) {
    for (const invalid of ["", "*", `${LISTED},https://*.test`]) {
      const issues = corsIssues({ ...production, [key]: invalid });
      assert.deepEqual(issues.map((issue) => issue.path), [[key]], `${key}=${JSON.stringify(invalid)}`);
    }
  }
});
