// B-CEP-EM-TODO-ENDERECO — a busca de CEP é liberada pela TELA, não pelo perfil (D-DONO-2612-CEP-POR-TELA): qualquer
// pessoa autenticada em uma organização busca. O provedor é dublado: nenhuma chamada sai para a internet.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("CEP: todo papel do catálogo busca, inclusive sem permissão nenhuma; sem login é 401", async () => {
  await withApi(async ({ search, tenantId, userId }) => {
    const roles = Object.keys(ROLE_PERMISSIONS);
    assert.ok(roles.filter((role) => role.startsWith("legacy_")).length >= 5);
    for (const role of roles) {
      const signedIn = { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role };
      const response = await search(signedIn);
      assert.equal(response.status, 200, role);
      assert.equal(response.body.data.cidade, "São Paulo", role);
      // Sem permissão efetiva nenhuma: a exigência de permissão, se voltar à rota, fica vermelha aqui.
      assert.equal((await search({ ...signedIn, "x-permissions": "nenhuma" })).status, 200, `${role} sem permissão`);
    }
    const anonymous = await search({});
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error.reason, "authentication_required");
    const semOrganizacao = await search({ "x-user-id": userId, "x-role": "manager" });
    assert.equal(semOrganizacao.status, 403);
    assert.equal(semOrganizacao.body.error.reason, "tenant_required");
  });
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
