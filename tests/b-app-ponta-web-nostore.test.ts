import assert from "node:assert/strict";
import test from "node:test";
import { solveChallenge } from "../src/modules/portal-shared/index.js";
import { AuthorityMyRequestsService } from "../src/modules/authority/authority-mobile-my-requests.js";
import { buildMobileHarness, LOG_SECRET, seedCredential, withComposedApps } from "./b-app-autoridade-a-harness.js";

test("as respostas da autoridade saem com private, no-store, inclusive os erros", async () => {
  const h = buildMobileHarness();
  await seedCredential(h.repo, h.tenantId, { username: "orgao.sp", password: "correct-horse-battery" });
  const requests = new AuthorityMyRequestsService({ tenantId: h.tenantId, credentials: h.repo, requests: { findRows: async () => [] }, accessLog: h.accessLog, antiAbuse: h.antiAbuse, logSecret: LOG_SECRET });
  const checks: Array<[string, number, number, string | null]> = [];
  const send = async (base: string, path: string, status: number, init: RequestInit = {}) => {
    const res = await fetch(base + path, init);
    checks.push([path, res.status, status, res.headers.get("cache-control")]);
    const body = await res.text();
    try { return JSON.parse(body); } catch { return body; }
  };
  const json = (body: unknown, session?: string): RequestInit => ({ method: "POST", headers: { "content-type": "application/json", ...(session ? { "x-authority-session": session } : {}) }, body: JSON.stringify(body) });
  await withComposedApps({ ...h.deps, resolveMyRequestsService: async () => requests }, async ({ erp, portal }) => {
    const login = async (password: string, path: string, status: number) => {
      const ch = await send(portal, "/portal/v1/authority-mobile/challenge", 200, json({}));
      return send(erp, path, status, json({ username: "orgao.sp", password, challengeId: ch.data.challengeId, solution: solveChallenge(ch.data.salt, ch.data.difficulty) }));
    };
    const good = await login("correct-horse-battery", "/api/v1/auth/login", 200);
    const session = good.data.session as string;
    await login("wrong-password", "/api/v1/auth/login", 401);
    await login("correct-horse-battery", "/api/v1/auth/login/", 200);
    await send(erp, "/api/v1/auth/login", 400, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    await send(portal, "/portal/v1/authority-mobile/bootstrap", 200, json({}, session));
    await send(portal, "/portal/v1/authority-mobile/removals", 200, { headers: { "x-authority-session": session } });
    await send(portal, "/portal/v1/authority-mobile/removals", 401);
    await send(portal, "/portal/v1/authority-mobile/removals", 400, json([], session));
    await send(portal, "/portal/v1/authority-mobile/approve", 403, json({}));
    await send(portal, "/portal/v1/authority-mobile/unknown", 404);
    await send(portal, "/portal/v1/authority-mobile/challenge", 413, json({ payload: "x".repeat(17000) }));
    await send(portal, "/portal/v1/authority-mobile/logout", 200, json({}, session));
  });
  await withComposedApps({ ...h.deps, sessionSecret: undefined }, async ({ portal }) => {
    await send(portal, "/portal/v1/authority-mobile/challenge", 503, json({}));
  });
  for (const [path, actual, expected, cache] of checks) {
    assert.equal(actual, expected, `status ${path}`);
    assert.equal(cache, "private, no-store", `Cache-Control ${path}`);
  }
});


