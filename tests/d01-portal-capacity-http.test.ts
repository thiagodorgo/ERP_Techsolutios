import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { PasswordWorkBusy } from "../src/infra/http/password-work.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { sendAccountSecurityError } from "../src/modules/auth/routes/auth.routes.js";
import { handleAsyncRoute } from "../src/modules/core-saas/routes/http.js";
import { createPortalApp } from "../src/portal-app.js";

test("D01-HTTP capacity error remains retryable through portal and ERP HTTP adapters", async () => {
  const busy = async (): Promise<never> => { throw new PasswordWorkBusy(); };
  const app = express();
  app.use(createPortalApp({ authorityRouter: createAuthorityPortalRouter(busy) }));
  const portal = app.listen(0, "127.0.0.1");
  const erpApp = express();
  erpApp.post("/fixture/core", handleAsyncRoute(busy));
  erpApp.post("/fixture/account", (_request, response) => sendAccountSecurityError(response, new PasswordWorkBusy()));
  const erp = erpApp.listen(0, "127.0.0.1");
  try {
    await Promise.all([once(portal, "listening"), once(erp, "listening")]);
    const portalBase = `http://127.0.0.1:${(portal.address() as AddressInfo).port}`;
    const erpBase = `http://127.0.0.1:${(erp.address() as AddressInfo).port}`;
    for (const url of [`${portalBase}/portal/v1/authority/login`, `${erpBase}/fixture/core`, `${erpBase}/fixture/account`]) {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "fixture", password: "fixture-password", challengeId: "fixture", solution: "fixture" }) });
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("retry-after"), "2");
      assert.deepEqual(await response.json(), { error: { code: "SERVICE_UNAVAILABLE", reason: "password_processing_busy", message: "Tente novamente em instantes." } });
    }
  } finally {
    await Promise.all([portal, erp].map((server) => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))));
  }
});
