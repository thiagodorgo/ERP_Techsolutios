import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { resetFaqRuntimeForTests } from "../src/modules/support/faq/faq.service.js";
import { resetReferenceDocumentRuntimeForTests } from "../src/modules/support/documents/reference-document.service.js";

// Contrato (B-LEG-M12-10): a autoridade de permissão é o SERVIDOR. faq:read é de todos os papéis;
// faq:manage é de gestão+admins. O teste roda o app real (createApp) com o cabeçalho legacy de dev.

const TENANT = "ten_faq_m12_10";
const MANAGER = { "x-tenant-id": TENANT, "x-user-id": "usr_manager", "x-role": "manager" } as const;
const VIEWER = { "x-tenant-id": TENANT, "x-user-id": "usr_viewer", "x-role": "viewer" } as const;

test("contrato FAQ: leitura ampla (faq:read) e escrita só faq:manage (403 para viewer)", async () => {
  await withApi(async (baseUrl) => {
    const list = await requestJson(baseUrl, "/api/v1/faq", { headers: VIEWER });
    assert.equal(list.status, 200);

    const denied = await requestJson(baseUrl, "/api/v1/faq", {
      method: "POST",
      headers: VIEWER,
      body: { topic: "T", subject: "S", answer: "A" },
    });
    assert.equal(denied.status, 403);
    assert.equal((denied.body as Json).error.reason, "permission_required");

    const created = await requestJson(baseUrl, "/api/v1/faq", {
      method: "POST",
      headers: MANAGER,
      body: { topic: "Guincho", subject: "Como acionar", answer: "Pela central." },
    });
    assert.equal(created.status, 201);
    assert.equal((created.body as Json).data.topic, "Guincho");
  });
});

test("contrato FAQ: tenant_id forjado no corpo é ignorado; o tenant vem do ator", async () => {
  await withApi(async (baseUrl) => {
    const created = await requestJson(baseUrl, "/api/v1/faq", {
      method: "POST",
      headers: MANAGER,
      body: { topic: "Escopo", subject: "Tenant do ator", answer: "Servidor decide.", tenant_id: "ten_forged" },
    });
    assert.equal(created.status, 201);
    assert.equal(Object.hasOwn(created.body.data, "tenant_id"), false);

    const forgedTenantList = await requestJson(baseUrl, "/api/v1/faq", {
      headers: { ...MANAGER, "x-tenant-id": "ten_forged" },
    });
    assert.equal(forgedTenantList.status, 200);
    assert.equal(forgedTenantList.body.items.length, 0);

    const actorTenantList = await requestJson(baseUrl, "/api/v1/faq", { headers: MANAGER });
    assert.equal(actorTenantList.body.items.length, 1);
    assert.equal(actorTenantList.body.items[0].topic, "Escopo");
  });
});

test("contrato Manuais: GET é leitura ampla (faq:read); não há rota de escrita", async () => {
  await withApi(async (baseUrl) => {
    const list = await requestJson(baseUrl, "/api/v1/reference-documents", { headers: VIEWER });
    assert.equal(list.status, 200);
    const post = await requestJson(baseUrl, "/api/v1/reference-documents", {
      method: "POST",
      headers: MANAGER,
      body: { title: "X" },
    });
    assert.equal(post.status, 404);
  });
});

type Json = Record<string, any>;

async function withApi(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";
  resetFaqRuntimeForTests();
  resetReferenceDocumentRuntimeForTests();

  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await closeServer(server);
  }
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
): Promise<{ status: number; body: Json }> {
  const response = await fetch(baseUrl + path, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return { status: response.status, body: (await response.json()) as Json };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
