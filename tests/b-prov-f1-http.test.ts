import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { createProviderRouter } from "../src/modules/provider-connections/provider.routes.js";

test("F1 HTTP impede cache em todas as respostas do cadastro inclusive recusa", async () => {
  const app = express();
  app.use("/api/v1", createProviderRouter());
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    for (const method of ["GET", "POST", "PUT"]) {
      const suffix = method === "PUT" ? "/unknown/credentials" : "";
      const response = await fetch(`http://127.0.0.1:${addr.port}/api/v1/provider-connections${suffix}`, { method });
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.ok([401,403].includes(response.status));
    }
  } finally {
    server.close();
  }
});
