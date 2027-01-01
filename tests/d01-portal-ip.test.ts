import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { Router, type Request } from "express";
import { webhookClientIp } from "../src/modules/subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { env, envSchema } from "../src/config/env.js";
import { createPortalApp } from "../src/portal-app.js";

test("D01-IP-3 shared reader handles empty, short, repeated-value and IPv6 inputs", () => {
  const read = (value: string | string[] | undefined, hops: number) => webhookClientIp({
    socket: { remoteAddress: "192.0.2.10" }, headers: { "x-forwarded-for": value },
  } as Request, hops);
  assert.equal(read(undefined, 2), "192.0.2.10");
  assert.equal(read("", 2), "192.0.2.10");
  assert.equal(read("192.0.2.1", 2), "192.0.2.10");
  assert.equal(read(["192.0.2.1", "192.0.2.2"], 2), "192.0.2.10");
  assert.equal(read("2001:0db8:0:0::1, 192.0.2.2", 2), "2001:db8::1");
  assert.equal(read("192.0.2.1, 192.0.2.2", 0), "192.0.2.10");
});

test("D01-IP-2 portal hop configuration defaults to zero and accepts only integers zero through three", () => {
  assert.equal(envSchema.parse({}).PORTAL_TRUSTED_PROXY_HOPS, 0);
  for (const hops of [0, 1, 2, 3]) {
    assert.equal(envSchema.parse({ PORTAL_TRUSTED_PROXY_HOPS: String(hops) }).PORTAL_TRUSTED_PROXY_HOPS, hops);
  }
  for (const hops of [-1, 4, 1.5, "invalid"]) {
    assert.equal(envSchema.safeParse({ PORTAL_TRUSTED_PROXY_HOPS: hops }).success, false);
  }
});

test("D01-IP-1 configured portal ingress supplies the same client IP to all mounted routers", async () => {
  const previous = env.PORTAL_TRUSTED_PROXY_HOPS;
  env.PORTAL_TRUSTED_PROXY_HOPS = 2;
  const router = Router();
  router.get("/fixture", (request, response) => response.json({ ip: request.ip }));
  const app = createPortalApp({ authorityRouter: router, authorityMobileRouter: router, ownerRouter: router, auctioneerRouter: router, externalRouter: router });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const namespace of ["authority", "authority-mobile", "owner", "auctioneer", "external"]) {
      const response = await fetch(`${base}/portal/v1/${namespace}/fixture`, { headers: { "X-Forwarded-For": "192.0.2.1, 192.0.2.2" } });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ip: "192.0.2.1" });
    }
    env.PORTAL_TRUSTED_PROXY_HOPS = 1;
    const direct = await fetch(`${base}/portal/v1/authority/fixture`, { headers: { "X-Forwarded-For": "2001:db8::1" } });
    assert.deepEqual(await direct.json(), { ip: "2001:db8::1" });
    env.PORTAL_TRUSTED_PROXY_HOPS = 0;
    const local = await fetch(`${base}/portal/v1/authority/fixture`);
    assert.deepEqual(await local.json(), { ip: "127.0.0.1" });
  } finally {
    env.PORTAL_TRUSTED_PROXY_HOPS = previous;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
