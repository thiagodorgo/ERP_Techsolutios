import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createPortalApp } from "../src/portal-app.js";

test("C01-PORTAL-01 erros do parser mantêm no-store na web e no mobile", async () => {
  const router = express.Router();
  router.post("/echo", (_request, response) => response.sendStatus(204));
  const app = createPortalApp({ authorityRouter: router, authorityMobileRouter: router });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const prefix of ["authority", "authority-mobile"]) {
      for (const [body, status] of [["{", 400], [JSON.stringify({ text: "a".repeat(17 * 1024) }), 413]] as const) {
        const response = await fetch(`${base}/portal/v1/${prefix}/echo`, {
          method: "POST", headers: { "content-type": "application/json" }, body,
        });
        await response.arrayBuffer();
        assert.equal(response.status, status);
        assert.equal(response.headers.get("cache-control"), "private, no-store", `${prefix}: ${status}`);
      }
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
