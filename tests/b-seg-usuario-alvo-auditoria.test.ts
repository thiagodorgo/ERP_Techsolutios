import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createAuditRouter } from "../src/modules/core-saas/routes/audit.routes.js";

test("auditoria filtra atores invisíveis antes de paginar", async () => {
  const events = ["oculto", "visivel"].map((actor_user_id, i) => ({
    id: String(i), actor_user_id, tenant_id: "org", action: "acao", timestamp: new Date(2026, 0, 2 - i),
  }));
  const service = { getAuditEventsForTenant: async () => events };
  const app = express();
  app.use((req, _res, next) => {
    req.tenantContext = { tenantId: "org", userId: "autor", roles: ["tenant_admin"], permissions: ["audit.read"] } as never;
    next();
  });
  app.use("/audit", createAuditRouter(service as never, async (_actor: unknown, ids: readonly string[]) => new Set(ids.filter((id) => id === "visivel"))));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/audit`;
    const list = await (await fetch(`${base}?limit=1`)).json() as any;
    assert.deepEqual(list.data.map((event: any) => event.actor_user_id), ["visivel"]);
    assert.equal(list.nextOffset, undefined);
    const hidden = await (await fetch(`${base}?actorId=oculto`)).json() as any;
    const absent = await (await fetch(`${base}?actorId=inexistente`)).json() as any;
    assert.deepEqual(hidden, absent);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
