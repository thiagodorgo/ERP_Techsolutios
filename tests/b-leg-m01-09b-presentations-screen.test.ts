import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

type CallOptions = {
  readonly role?: string;
  readonly screenPath?: string;
  readonly permissions?: readonly string[];
};

async function withApi(callback: (call: (options?: CallOptions) => Promise<Response>) => Promise<void>) {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const server: Server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0);
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (options: CallOptions = {}) =>
    fetch(`${baseUrl}/api/v1/impound-presentations`, {
      headers: {
        "x-tenant-id": randomUUID(),
        "x-user-id": randomUUID(),
        "x-role": options.role ?? "legacy_consultation",
        ...(options.permissions ? { "x-permissions": options.permissions.join(",") } : {}),
        ...(options.screenPath ? { "x-screen-path": options.screenPath } : {}),
      },
    });
  try {
    await callback(call);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("tela: ator legado com presentation:read lê a partir de /patios/apresentacoes só com a chave de tela", async () => {
  await withApi(async (call) => {
    const withoutScreen = await call({ screenPath: "/patios/apresentacoes", permissions: ["presentation:read"] });
    assert.equal(withoutScreen.status, 403);
    assert.equal((await withoutScreen.json()).error.reason, "screen_permission_required");

    const allowed = await call({
      screenPath: "/patios/apresentacoes",
      permissions: ["presentation:read", "screen:patios.presentations"],
    });
    const allowedBody = await allowed.json();
    assert.equal(allowed.status, 200, JSON.stringify(allowedBody));
    assert.ok(Array.isArray(allowedBody.items));
    assert.equal(typeof allowedBody.total, "number");

    const withoutHeader = await call({ permissions: ["presentation:read", "screen:patios.presentations"] });
    assert.equal(withoutHeader.status, 200, "B-GRV-TELA-OPERACAO-PATIO: a página informada não decide; a chave da tela decide");
    const withoutHeaderNorKey = await call({ permissions: ["presentation:read"] });
    assert.equal(withoutHeaderNorKey.status, 403);
    assert.equal((await withoutHeaderNorKey.json()).error.reason, "screen_permission_required");

    const otherScreen = await call({
      screenPath: "/patios/processos",
      permissions: ["presentation:read", "screen:patios.presentations"],
    });
    assert.equal(otherScreen.status, 200);
    const otherScreenWithoutKey = await call({ screenPath: "/patios/processos", permissions: ["presentation:read"] });
    assert.equal(otherScreenWithoutKey.status, 403);
    assert.equal((await otherScreenWithoutKey.json()).error.reason, "screen_permission_required");
  });
});

test("tela: papel sem presentation:read é barrado mesmo com a chave de tela", async () => {
  assert.ok(!ROLE_PERMISSIONS.finance.includes("presentation:read"));
  await withApi(async (call) => {
    const denied = await call({
      role: "finance",
      screenPath: "/patios/apresentacoes",
      permissions: ["screen:patios.presentations"],
    });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error.reason, "permission_required");
  });
});

test("dossiê: ator legado com screen:patios.processDetail segue lendo as apresentações a partir de /patios/processos/:id", async () => {
  await withApi(async (call) => {
    const allowed = await call({
      screenPath: `/patios/processos/${randomUUID()}`,
      permissions: ["presentation:read", "screen:patios.processDetail"],
    });
    assert.equal(allowed.status, 200, await allowed.text());
  });
});
