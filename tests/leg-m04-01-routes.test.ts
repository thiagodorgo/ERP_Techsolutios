import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

// Cadastros 2412: a rota de prestador agora exige documento + contato + ≥1 vínculo para QUALQUER autor.
async function createSupplier(baseUrl: string, headers: Record<string, string>, tenantId: string, body: Record<string, unknown>) {
  const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/index.js");
  const branch = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(tenantId, "BRANCH", branch);
  return requestJson(baseUrl, "/api/v1/suppliers", {
    method: "POST",
    headers,
    body: { phone: "11", accessScopes: [{ type: "BRANCH", resourceId: branch }], ...body },
  });
}

// Cadastros 2412: o atalho de fornecedor novo segue a mesma regra (documento, contato e vínculo).
async function completeSupplierParty(tenantId: string, party: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/index.js");
  const branch = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(tenantId, "BRANCH", branch);
  return { phone: "11", accessScopes: [{ type: "BRANCH", resourceId: branch }], ...party };
}

// B-LEG-M04-01 — contrato HTTP do delta da fundação financeira: cadastro rápido de pessoa no ato
// (POST /financial-titles com `party` devolve título + entidade), filtro por caixa (account_id), busca
// de contas (search) e a autoridade de permissão do backend (finance não cria cliente; tenant_admin sim).

test("POST /financial-titles com party (cliente) → 201 título + party vinculada, sem tenant_id", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", amount: 1500.5, due_date: "2026-08-10", issue_date: "2026-07-10", party: { name: "Cliente Novo", document: "52998224725", phone: "11999990000" } },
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
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", party: { name: "Sem Permissão" } },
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
      { direction: "receivable", partyType: "customer", name: "Cliente do PATCH", document: "11122233396" },
      { direction: "payable", partyType: "supplier", name: "Fornecedor do PATCH", document: "44555666777" },
    ] as const) {
      const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers,
        body: {
          account_id: await seedMemoryTitleAccount(seed.tenantA.id),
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
        body: {
          party: scenario.partyType === "supplier"
            ? await completeSupplierParty(seed.tenantA.id, { name: scenario.name, document: scenario.document })
            : { name: scenario.name, document: scenario.document, phone: "11999990000" },
        },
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
        account_id: await seedMemoryTitleAccount(seed.tenantA.id),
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
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Original", amount: 100, due_date: "2026-08-10" },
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
      body: { amount: 50, party: { name: "Cliente Transitório", document: "99888777653", phone: "11999990000" } },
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
      body: { party: { name: "Cliente Transitório", document: "99888777653", phone: "11999990000" } },
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.party.created, true);
  });
});

test("A02-PATCH referência explícita é tenant-scoped e usa o snapshot da pessoa", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headersA = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const headersB = authHeaders(seed.tenantB, seed.adminB, "tenant_admin");
    const local = await requestJson(baseUrl, "/api/v1/customers", { method: "POST", headers: headersA, body: { name: "Cliente Local", document: "30000000388", phone: "11999990000" } });
    const foreign = await requestJson(baseUrl, "/api/v1/customers", { method: "POST", headers: headersB, body: { name: "Cliente de Outra Organização", document: "30000000469", phone: "11999990000" } });
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersA,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Original", amount: 100, due_date: "2026-08-10" },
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
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Original", amount: 100, due_date: "2026-08-10" },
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
    await createSupplier(baseUrl, headers, seed.tenantA.id, { name: "Fornecedor Um", document: "55566677788" });
    await createSupplier(baseUrl, headers, seed.tenantA.id, { name: "Fornecedor Dois", document: "55566677788" });
    const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "payable", party_type: "supplier", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", party: { name: "Fornecedor X", document: "55566677788" } },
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
    const { getMemoryFinancialTitleRepositoryForTests } = await import("../src/modules/financial-titles/index.js");
    await getMemoryFinancialTitleRepositoryForTests().create({
      tenantId: seed.tenantA.id,
      direction: "receivable", partyType: "customer", partyName: "T2", amount: 200, currency: "BRL",
      issueDate: new Date("2026-07-10T12:00:00Z"), dueDate: new Date("2026-08-10T12:00:00Z"), status: "open", competencia: "2026-07",
    }); // título legado sem conta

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
    await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers: headersA, body: { name: "Banco do Brasil", kind: "bank", bank_name: "Banco do Brasil S.A.", agency: "0001", account_number: "12345-6" } });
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

// A-SEG-01 — o cadastro rápido do título usa a MESMA validação do módulo alvo: o que a rota direta de
// cliente/fornecedor recusa, o atalho também recusa; o que ela normaliza, o atalho normaliza igual.
const invalidCustomerParties = [
  { label: "document curto", reason: "invalid_document", party: { name: "Cliente Inválido", document: "123" } },
  { label: "document com letras", reason: "invalid_document", party: { name: "Cliente Inválido", document: "ABCDEFGHIJKL" } },
  { label: "email inválido", reason: "invalid_email", party: { name: "Cliente Inválido", email: "nao-e-email" } },
  { label: "phone curto", reason: "invalid_phone", party: { name: "Cliente Inválido", phone: "1" } },
] as const;

function quickTitleBody(direction: "receivable" | "payable", partyType: "customer" | "supplier", party: unknown): Record<string, unknown> {
  return { direction, party_type: partyType, amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10", party };
}

async function createPlainTitle(baseUrl: string, headers: Record<string, string>, direction: "receivable" | "payable", partyType: "customer" | "supplier"): Promise<string> {
  const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
    method: "POST",
    headers,
    body: { account_id: await seedMemoryTitleAccount(headers["x-tenant-id"]!), direction, party_type: partyType, party_name: "Pessoa Original", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10" },
  });
  assert.equal(created.status, 201);
  return created.body.data.id as string;
}

test("A-SEG-01 · POST cliente: payload recusado pelo cadastro direto também é recusado pelo atalho (sem pessoa, sem título)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    for (const scenario of invalidCustomerParties) {
      const direct = await requestJson(baseUrl, "/api/v1/customers", { method: "POST", headers, body: scenario.party });
      assert.equal(direct.status, 400, `cadastro direto deveria recusar ${scenario.label}`);
      assert.equal(direct.body.error.reason, scenario.reason);

      const shortcut = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers,
        body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("receivable", "customer", scenario.party) },
      });
      assert.equal(shortcut.status, 400, `atalho aceitou ${scenario.label}`);
      assert.equal(shortcut.body.error.reason, scenario.reason);
    }

    const customers = await requestJson(baseUrl, "/api/v1/customers", { headers });
    assert.equal(customers.body.pagination.total, 0);
    const titles = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(titles.body.pagination.total, 0);
  });
});

test("A-SEG-01 · PATCH cliente: payload inválido → 400 com o reason do módulo alvo e título intacto", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const titleId = await createPlainTitle(baseUrl, headers, "receivable", "customer");

    for (const scenario of invalidCustomerParties) {
      const patched = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
        method: "PATCH",
        headers,
        body: { party: scenario.party },
      });
      assert.equal(patched.status, 400, `PATCH aceitou ${scenario.label}`);
      assert.equal(patched.body.error.reason, scenario.reason);
    }

    const after = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { headers });
    assert.equal(after.body.data.partyName, "Pessoa Original");
    assert.equal(after.body.data.partyId, null);
    const customers = await requestJson(baseUrl, "/api/v1/customers", { headers });
    assert.equal(customers.body.pagination.total, 0);
    const titles = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(titles.body.pagination.total, 1);
  });
});

test("A-SEG-01 · POST fornecedor: email inválido → 400 invalid_email, sem fornecedor nem título", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const party = { name: "Fornecedor Inválido", email: "nao-e-email" };
    const direct = await requestJson(baseUrl, "/api/v1/suppliers", { method: "POST", headers, body: party });
    assert.equal(direct.status, 400);
    assert.equal(direct.body.error.reason, "invalid_email");

    const shortcut = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("payable", "supplier", party) },
    });
    assert.equal(shortcut.status, 400);
    assert.equal(shortcut.body.error.reason, "invalid_email");

    const suppliers = await requestJson(baseUrl, "/api/v1/suppliers", { headers });
    assert.equal(suppliers.body.pagination.total, 0);
    const titles = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(titles.body.pagination.total, 0);
  });
});

test("A-SEG-01 · PATCH fornecedor: email inválido → 400 invalid_email e título intacto", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const titleId = await createPlainTitle(baseUrl, headers, "payable", "supplier");

    const patched = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers,
      body: { party: { name: "Fornecedor Inválido", email: "nao-e-email" } },
    });
    assert.equal(patched.status, 400);
    assert.equal(patched.body.error.reason, "invalid_email");

    const after = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { headers });
    assert.equal(after.body.data.partyName, "Pessoa Original");
    assert.equal(after.body.data.partyId, null);
    const suppliers = await requestJson(baseUrl, "/api/v1/suppliers", { headers });
    assert.equal(suppliers.body.pagination.total, 0);
  });
});

test("A-SEG-01 · normalização de email igual à do módulo alvo: fornecedor baixa, cliente preserva", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const supplier = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("payable", "supplier", await completeSupplierParty(seed.tenantA.id, { name: "Fornecedor Email", document: "22333444000155", email: "FORNECEDOR@EXAMPLE.COM" })) },
    });
    assert.equal(supplier.status, 201);
    const storedSupplier = await requestJson(baseUrl, `/api/v1/suppliers/${supplier.body.party.id}`, { headers });
    assert.equal(storedSupplier.status, 200);
    assert.equal(storedSupplier.body.data.email, "fornecedor@example.com");

    const customer = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("receivable", "customer", { name: "Cliente Email", document: "52998224725", email: "CLIENTE@EXAMPLE.COM" }) },
    });
    assert.equal(customer.status, 201);
    const storedCustomer = await requestJson(baseUrl, `/api/v1/customers/${customer.body.party.id}`, { headers });
    assert.equal(storedCustomer.status, 200);
    assert.equal(storedCustomer.body.data.email, "CLIENTE@EXAMPLE.COM");
  });
});

test("A-SEG-01 · limites do módulo alvo valem no atalho (CEP cliente 20, phone fornecedor 40, documento livre do fornecedor)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const longZip = "12345-67890123456789";
    const customer = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("receivable", "customer", { name: "Cliente CEP", document: "52998224725", phone: "11999990000", zip_code: longZip }) },
    });
    assert.equal(customer.status, 201);
    const storedCustomer = await requestJson(baseUrl, `/api/v1/customers/${customer.body.party.id}`, { headers });
    assert.equal(storedCustomer.body.data.zipCode, longZip);

    const alias = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("receivable", "customer", { name: "Cliente CEP Alias", document: "11144477735", phone: "11999990000", zipCode: longZip }) },
    });
    assert.equal(alias.status, 201);
    const storedAlias = await requestJson(baseUrl, `/api/v1/customers/${alias.body.party.id}`, { headers });
    assert.equal(storedAlias.body.data.zipCode, longZip);

    const longPhone = "9".repeat(40);
    const supplier = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("payable", "supplier", await completeSupplierParty(seed.tenantA.id, { name: "Fornecedor Longo", document: "ABC-1234567890", phone: longPhone })) },
    });
    assert.equal(supplier.status, 201);
    const storedSupplier = await requestJson(baseUrl, `/api/v1/suppliers/${supplier.body.party.id}`, { headers });
    assert.equal(storedSupplier.body.data.phone, longPhone);
    assert.equal(storedSupplier.body.data.document, "ABC-1234567890");
  });
});

test("A-SEG-01 · documento já cadastrado NÃO dispensa a validação do payload (reuso não é desvio)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const existing = await requestJson(baseUrl, "/api/v1/customers", {
      method: "POST",
      headers,
      body: { name: "Cliente Existente", document: "52998224725", phone: "11999990000" },
    });
    assert.equal(existing.status, 201);

    const rejected = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("receivable", "customer", { name: "Cliente Existente", document: "52998224725", email: "nao-e-email" }) },
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.error.reason, "invalid_email");

    const customers = await requestJson(baseUrl, "/api/v1/customers", { headers });
    assert.equal(customers.body.pagination.total, 1);
    assert.equal(customers.body.items[0].email, null);
    const titles = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(titles.body.pagination.total, 0);
  });
});

// A-SEG-02 — o reuso por documento é POR ORGANIZAÇÃO. Sem o predicado de tenant no findByDocument, B
// reutilizaria a pessoa de A (cliente) ou receberia ambiguous_party por duplicatas de A (fornecedor).
test("A-SEG-02 · reuso por documento do CLIENTE não atravessa a organização (POST e PATCH)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headersA = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const headersB = authHeaders(seed.tenantB, seed.adminB, "tenant_admin");
    const document = "52998224725";

    const inA = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersA,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), ...quickTitleBody("receivable", "customer", { name: "Cliente A", document, phone: "11999990000" }) },
    });
    assert.equal(inA.status, 201);
    assert.equal(inA.body.party.created, true);

    const inB = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersB,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantB.id), ...quickTitleBody("receivable", "customer", { name: "Cliente B", document, phone: "11999990000" }) },
    });
    assert.equal(inB.status, 201);
    assert.equal(inB.body.party.created, true, "B criou o próprio cadastro, não reusou o de A");
    assert.notEqual(inB.body.party.id, inA.body.party.id);
    assert.equal(inB.body.data.partyName, "Cliente B");
    assert.equal(inB.body.data.partyId, inB.body.party.id);

    const againInB = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersB,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantB.id), ...quickTitleBody("receivable", "customer", { name: "Cliente B", document, phone: "11999990000" }) },
    });
    assert.equal(againInB.status, 201);
    assert.equal(againInB.body.party.created, false);
    assert.equal(againInB.body.party.id, inB.body.party.id);

    const titleInB = await createPlainTitle(baseUrl, headersB, "receivable", "customer");
    const patched = await requestJson(baseUrl, `/api/v1/financial-titles/${titleInB}`, {
      method: "PATCH",
      headers: headersB,
      body: { party: { name: "Cliente B", document, phone: "11999990000" } },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.party.created, false);
    assert.equal(patched.body.party.id, inB.body.party.id);
    assert.equal(patched.body.data.partyName, "Cliente B");

    const customersA = await requestJson(baseUrl, "/api/v1/customers", { headers: headersA });
    assert.equal(customersA.body.pagination.total, 1);
    assert.equal(customersA.body.items[0].name, "Cliente A");
    const customersB = await requestJson(baseUrl, "/api/v1/customers", { headers: headersB });
    assert.equal(customersB.body.pagination.total, 1);
    assert.equal(customersB.body.items[0].name, "Cliente B");
  });
});

test("A-SEG-02 · fornecedor: duplicata de OUTRA organização não vira ambiguous_party; a duplicata local vira", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headersA = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const headersB = authHeaders(seed.tenantB, seed.adminB, "tenant_admin");
    const document = "55566677788";
    for (const name of ["Fornecedor A1", "Fornecedor A2"]) {
      const seeded = await createSupplier(baseUrl, headersA, seed.tenantA.id, { name, document });
      assert.equal(seeded.status, 201);
    }

    const inB = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersB,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantB.id), ...quickTitleBody("payable", "supplier", await completeSupplierParty(seed.tenantB.id, { name: "Fornecedor B1", document })) },
    });
    assert.equal(inB.status, 201, "as duplicatas de A não podem tornar o documento ambíguo em B");
    assert.equal(inB.body.party.created, true);

    const againInB = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersB,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantB.id), ...quickTitleBody("payable", "supplier", await completeSupplierParty(seed.tenantB.id, { name: "Fornecedor B1", document })) },
    });
    assert.equal(againInB.status, 201);
    assert.equal(againInB.body.party.created, false);
    assert.equal(againInB.body.party.id, inB.body.party.id);

    const secondLocal = await createSupplier(baseUrl, headersB, seed.tenantB.id, { name: "Fornecedor B2", document });
    assert.equal(secondLocal.status, 201);

    const ambiguousInB = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: headersB,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantB.id), ...quickTitleBody("payable", "supplier", { name: "Fornecedor B3", document }) },
    });
    assert.equal(ambiguousInB.status, 409);
    assert.equal(ambiguousInB.body.error.reason, "ambiguous_party");

    const suppliersB = await requestJson(baseUrl, "/api/v1/suppliers", { headers: headersB });
    assert.equal(suppliersB.body.pagination.total, 2);
    const suppliersA = await requestJson(baseUrl, "/api/v1/suppliers", { headers: headersA });
    assert.equal(suppliersA.body.pagination.total, 2);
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
    { resetSupplierRuntimeForTests, getMemorySupplierRepositoryForTests },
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
  // B-LEG-M09-03a-v (R3): concessão ORGANIZATION explícita semeada no arranjo (memória é fail-closed, R4).
  for (const user of [seed.adminA, seed.adminB, seed.financeA]) {
    getMemorySupplierRepositoryForTests().accessDirectory.grant(user.tenantId, user.id, { type: "ORGANIZATION", resourceId: null });
  }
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
  await grantOrganizationScope(options.headers?.["x-tenant-id"], options.headers?.["x-user-id"]);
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
