// B-CEP-EM-TODO-ENDERECO — busca o CEP quem tem uma das permissões das telas com endereço; quem não preenche endereço é
// recusado. O provedor é dublado: nenhuma chamada sai para a internet.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { classifyYardArea } from "../src/modules/navigation/yard-areas.js";
import { CEP_LOOKUP_PERMISSIONS } from "../src/modules/registry/geo/cep.permissions.js";

// Por nome, para que mudança no catálogo ou na lista apareça aqui.
const BUSCAM = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_finance", "tenant_admin", "manager", "operator"];
const RECUSADOS = ["legacy_consultation", "legacy_management_consultation", "legacy_complement_manage_users", "legacy_complement_read_fiscal_documents", "organization_view"];

test("CEP: operador de pátio, liberação e os outros perfis que preenchem endereço buscam", async () => {
  await withApi(async ({ search, tenantId, userId }) => {
    for (const role of BUSCAM) {
      const response = await search({ "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role });
      assert.equal(response.status, 200, role);
      assert.equal(response.body.data.cidade, "São Paulo", role);
    }
  });
});

test("CEP: quem não preenche endereço é recusado; sem login também", async () => {
  await withApi(async ({ search, tenantId, userId }) => {
    for (const role of RECUSADOS) {
      const response = await search({ "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role });
      assert.equal(response.status, 403, role);
      assert.equal(response.body.error.reason, "permission_required", role);
    }
    assert.ok([401, 403].includes((await search({})).status));
  });
});

test("CEP: cada permissão da lista basta sozinha, e todo papel do catálogo responde conforme a lista", async () => {
  await withApi(async ({ search, tenantId, userId }) => {
    const base = { "x-tenant-id": tenantId, "x-user-id": userId };
    for (const permission of CEP_LOOKUP_PERMISSIONS) {
      assert.equal((await search({ ...base, "x-role": "tenant_admin", "x-permissions": permission })).status, 200, permission);
    }
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      const fills = CEP_LOOKUP_PERMISSIONS.some((permission) => (permissions as readonly string[]).includes(permission));
      assert.equal((await search({ ...base, "x-role": role })).status, fills ? 200 : 403, role);
    }
  });
});

test("CEP: quem é restrito a pátio não é barrado pela área", () => {
  assert.equal(classifyYardArea("GET", "/geo/cep/01001000").class, "DA_ORGANIZACAO");
});

type Search = (headers: Record<string, string>) => Promise<{ status: number; body: any }>;

async function withApi(callback: (context: { search: Search; tenantId: string; userId: string }) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith("http://127.0.0.1:")) return realFetch(input, init);
    return new Response(JSON.stringify({ cep: "01001-000", logradouro: "Praça da Sé", complemento: "", bairro: "Sé", localidade: "São Paulo", uf: "SP", ibge: "3550308" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const { createApp } = await import("../src/app.js");
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Organização Teste", slug: "organizacao-teste-cep" });
  const user = service.createUser({ tenantId: tenant.id, email: "pessoa@example.test", name: "Pessoa Teste", roles: ["manager"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(service)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await callback({
      tenantId: tenant.id,
      userId: user.id,
      search: async (headers) => {
        const response = await realFetch(`${baseUrl}/api/v1/geo/cep/01001000`, { headers });
        return { status: response.status, body: await response.json() };
      },
    });
  } finally {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
