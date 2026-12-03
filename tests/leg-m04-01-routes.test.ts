import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M04-01 — contrato HTTP do delta da fundação financeira: cadastro rápido de pessoa no ato
// (POST /financial-titles com `party` devolve título + entidade), filtro por caixa (account_id), busca
// de contas (search) e a autoridade de permissão do backend (finance não cria cliente; tenant_admin sim).

test("POST /financial-titles com party (cliente) → 201 título + party vinculada, sem tenant_id", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: { direction: "receivable", party_type: "customer", amount: 1500.5, due_date: "2026-08-10", issue_date: "2026-07-10", party: { name: "Cliente Novo", document: "12345678901" } },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.partyType, "customer");
    assert.equal(res.body.data.partyName, "Cliente Novo");
    assert.equal(res.body.data.partyId, res.body.party.id);
    assert.equal(res.body.party.type, "customer");
    assert.equal(res.body.party.created, true);
    assert.equal(res.body.party.name, "Cliente Novo");
    assert.equal(res.body.data.tenant_id, undefined);
    assert.equal(res.body.party.tenant_id, undefined);
  });
});

test("[permissão] POST com party como finance (sem customers:create) → 403 permission_required", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { direction: "receivable", party_type: "customer", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", party: { name: "Sem Permissão" } },
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.reason, "permission_required");
  });
});

test("POST com party + party_id juntos → 400 party_conflict", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: { direction: "receivable", party_type: "customer", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", party_id: "00000000-0000-4000-8000-000000000001", party: { name: "X" } },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.reason, "party_conflict");
  });
});

test("A02-PATCH-vincula-pessoa-sem-criar-outro-titulo: cliente e fornecedor ficam vinculados", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    for (const scenario of [
      { direction: "receivable", partyType: "customer", name: "Cliente do PATCH", document: "11122233344" },
      { direction: "payable", partyType: "supplier", name: "Fornecedor do PATCH", document: "44555666777" },
    ] as const) {
      const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers,
        body: {
          direction: scenario.direction,
          party_type: scenario.partyType,
          party_name: "Pessoa Original",
          amount: 100,
          due_date: "2026-08-10",
          issue_date: "2026-07-10",
        },
      });
      assert.equal(created.status, 201);
      const titleId = created.body.data.id as string;

      const patched = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
        method: "PATCH",
        headers,
        body: { party: { name: scenario.name, document: scenario.document } },
      });

      assert.equal(patched.status, 200);
      assert.equal(patched.body.data.id, titleId);
      assert.equal(patched.body.data.partyName, scenario.name);
      assert.equal(typeof patched.body.data.partyId, "string");
      assert.equal(patched.body.party.id, patched.body.data.partyId);
      assert.equal(patched.body.party.created, true);
    }

    const listed = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.pagination.total, 2);
  });
});

test("A02-PATCH-party-invalido e conflito falham fechados sem alterar o título", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: {
        direction: "receivable",
        party_type: "customer",
        party_name: "Pessoa Original",
        amount: 100,
        due_date: "2026-08-10",
        issue_date: "2026-07-10",
      },
    });
    const titleId = created.body.data.id as string;

    const invalid = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers,
      body: { party: "inválido" },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_party");

    const conflict = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers,
      body: { party_id: "00000000-0000-4000-8000-000000000001", party: { name: "Pessoa Nova" } },
    });
    assert.equal(conflict.status, 400);
    assert.equal(conflict.body.error.reason, "party_conflict");

    const after = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { headers });
    assert.equal(after.body.data.partyName, "Pessoa Original");
    assert.equal(after.body.data.partyId, null);
  });
});

test("A02-PATCH-rollback-pessoa-e-titulo: amount_below_paid não deixa cliente órfão", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const account = await requestJson(baseUrl, "/api/v1/financial-accounts", {
      method: "POST",
      headers,
      body: { name: "Caixa Rollback", kind: "cash" },
    });
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { direction: "receivable", party_type: "customer", party_name: "Original", amount: 100, due_date: "2026-08-10" },
    });
    const titleId = created.body.data.id as string;
    const paid = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/pay`, {
      method: "POST",
      headers,
      body: { account_id: account.body.data.id, amount: 80, payment_method: "pix" },
    });
    assert.equal(paid.status, 201);

    const rejected = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers,
      body: { amount: 50, party: { name: "Cliente Transitório", document: "99888777666" } },
    });
    assert.equal(rejected.status, 422);
    assert.equal(rejected.body.error.reason, "amount_below_paid");

    const after = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { headers });
    assert.equal(after.body.data.amount, 100);
    assert.equal(after.body.data.partyName, "Original");
    assert.equal(after.body.data.partyId, null);

    const accepted = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers,
      body: { party: { name: "Cliente Transitório", document: "99888777666" } },
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.party.created, true);
  });
});

test("A02-PATCH referência explícita é tenant-scoped e usa o snapshot da pessoa", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headersA = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const headersB = authHeaders(seed.tenantB, seed.adminB, "tenant_admin");
    const local = await requestJson(baseUrl, "/api/v1/customers", { method: "POST", headers: headersA, body: { name: "Cliente Local" } });
    const foreign = await requestJson(baseUrl, "/api/v1/customers", { method: "POST", headers: headersB, body: { name: "Cliente de Outra Organização" } });
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersA,
      body: { direction: "receivable", party_type: "customer", party_name: "Original", amount: 100, due_date: "2026-08-10" },
    });
    const titleId = created.body.data.id as string;

    const rejected = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers: headersA,
      body: { party_id: foreign.body.data.id },
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.error.reason, "invalid_party_reference");

    const accepted = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers: headersA,
      body: { party_id: local.body.data.id },
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.data.partyId, local.body.data.id);
    assert.equal(accepted.body.data.partyName, "Cliente Local");
  });
});

test("A02-PATCH cadastro rápido exige read+create do módulo alvo", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const adminHeaders = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: adminHeaders,
      body: { direction: "receivable", party_type: "customer", party_name: "Original", amount: 100, due_date: "2026-08-10" },
    });
    const rejected = await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { party: { name: "Sem Permissão" } },
    });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.body.error.reason, "permission_required");
  });
});

test("T-14 · fornecedor ambíguo (documento casa >1) → 409 ambiguous_party, não funde", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    await requestJson(baseUrl, "/api/v1/suppliers", { method: "POST", headers, body: { name: "Fornecedor Um", document: "55566677788" } });
    await requestJson(baseUrl, "/api/v1/suppliers", { method: "POST", headers, body: { name: "Fornecedor Dois", document: "55566677788" } });
    const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { direction: "payable", party_type: "supplier", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", party: { name: "Fornecedor X", document: "55566677788" } },
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.reason, "ambiguous_party");
  });
});

test("T-12 · GET /financial-titles?account_id= filtra só os títulos da conta", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const conta = await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers, body: { name: "Caixa A", kind: "cash" } });
    const accountId = conta.body.data.id;
    await requestJson(baseUrl, "/api/v1/financial-titles", { method: "POST", headers, body: { direction: "receivable", party_type: "customer", party_name: "T1", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", account_id: accountId } });
    await requestJson(baseUrl, "/api/v1/financial-titles", { method: "POST", headers, body: { direction: "receivable", party_type: "customer", party_name: "T2", amount: 200, due_date: "2026-08-10", issue_date: "2026-07-10" } });

    const filtered = await requestJson(baseUrl, `/api/v1/financial-titles?account_id=${accountId}`, { headers });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.pagination.total, 1);
    assert.equal(filtered.body.items[0].partyName, "T1");
  });
});

test("financeiro-014 · GET /financial-accounts?search= casa nome/banco e respeita o tenant", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headersA = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers: headersA, body: { name: "Caixa Principal", kind: "cash" } });
    await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers: headersA, body: { name: "Banco do Brasil", kind: "bank", bank_name: "Banco do Brasil S.A." } });
    const headersB = authHeaders(seed.tenantB, seed.adminB, "tenant_admin");
    await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers: headersB, body: { name: "Caixa Principal", kind: "cash" } });

    const res = await requestJson(baseUrl, "/api/v1/financial-accounts?search=principal", { headers: headersA });
    assert.equal(res.status, 200);
    assert.equal(res.body.pagination.total, 1);
    assert.equal(res.body.items[0].name, "Caixa Principal");

    const bank = await requestJson(baseUrl, "/api/v1/financial-accounts?search=brasil", { headers: headersA });
    assert.equal(bank.body.pagination.total, 1);
  });
});

type SeedData = { readonly tenantA: Tenant; readonly tenantB: Tenant; readonly adminA: User; readonly adminB: User; readonly financeA: User };
type ApiContext = { readonly baseUrl: string; readonly seed: SeedData };

async function withApi(callback: (context: ApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetFinancialTitleRuntimeForTests },
    { resetFinancialAccountRuntimeForTests },
    { resetFinancialClassificationRuntimeForTests },
    { resetCustomerRuntimeForTests },
    { resetSupplierRuntimeForTests },
    { resetPartyBridgeRuntimeForTests },
    { resetFinancialUowRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-accounts/index.js"),
    import("../src/modules/registry/financial-classifications/index.js"),
    import("../src/modules/customers/index.js"),
    import("../src/modules/suppliers/index.js"),
    import("../src/modules/financial-titles/financial-title-party-bridge.js"),
    import("../src/modules/financial-uow/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  const reset = () => {
    resetFinancialTitleRuntimeForTests();
    resetFinancialAccountRuntimeForTests();
    resetFinancialClassificationRuntimeForTests();
    resetCustomerRuntimeForTests();
    resetSupplierRuntimeForTests();
    resetPartyBridgeRuntimeForTests();
    resetFinancialUowRuntimeForTests();
  };
  reset();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    reset();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant M04 A", modules: ["dashboard"] });
  const tenantB = service.createTenant({ name: "Tenant M04 B", modules: ["dashboard"] });
  const adminA = service.createUser({ tenantId: tenantA.id, name: "Admin A", email: "m04-admin-a@example.com", roles: ["tenant_admin"] });
  const adminB = service.createUser({ tenantId: tenantB.id, name: "Admin B", email: "m04-admin-b@example.com", roles: ["tenant_admin"] });
  const financeA = service.createUser({ tenantId: tenantA.id, name: "Finance A", email: "m04-finance-a@example.com", roles: ["finance"] });
  return { tenantA, tenantB, adminA, adminB, financeA };
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function requestJson(baseUrl: string, path: string, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
