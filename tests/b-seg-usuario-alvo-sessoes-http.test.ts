// B-SEG-USUARIO-ALVO S2 — as três rotas de sessões com o serviço montado como em produção (dois argumentos).
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { createSessionAdminRouter } from "../src/modules/auth/routes/session-admin.routes.js";
import { SessionAdminService } from "../src/modules/auth/services/session-admin.service.js";

test("as três rotas de sessões chegam ao banco com o serviço montado como em produção", async () => {
  let chamadas = 0;
  const app = express();
  app.use((request, _response, next) => {
    request.actor = { tenantId: "11111111-1111-4111-8111-111111111111", userId: "22222222-2222-4222-8222-222222222222", email: "teste@example.invalid", roles: ["tenant_admin"], authType: "jwt" } as never;
    next();
  });
  app.use(createSessionAdminRouter(async () => new SessionAdminService(async () => { chamadas += 1; return [] as never; }, () => ({}) as never)));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [method, path] of [["GET", "/sessions"], ["GET", "/sessions/access-history"], ["POST", "/sessions/33333333-3333-4333-8333-333333333333/revoke"]] as const) {
      const response = await fetch(base + path, { method });
      assert.equal(response.status, 200, `${method} ${path}: ${await response.text()}`);
    }
    assert.equal(chamadas, 3);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
