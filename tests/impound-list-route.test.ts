import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";

test("HTTP: GET /impound-processes exige impound:read antes de listar proprietário", async (t) => {
  let calls = 0;
  const app = express();
  app.use("/api/v1", createImpoundRouter(async () => ({
    list: async () => {
      calls += 1;
      return { items: [], limit: 20, offset: 0, total: 0 };
    },
  }) as never));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}/api/v1/impound-processes`;
  const headers = (permissions: string) => ({
    "x-tenant-id": "10000000-0000-4000-8000-000000000001",
    "x-user-id": "20000000-0000-4000-8000-000000000001",
    "x-role": "manager",
    "x-permissions": permissions,
  });

  const denied = await fetch(base, { headers: headers("impound:update") });
  assert.equal(denied.status, 403);
  assert.equal(calls, 0, "o resolver não é chamado antes do gate");

  const allowed = await fetch(base, { headers: headers("impound:read") });
  assert.notEqual(allowed.status, 403);
  assert.equal(calls, 1);
});
