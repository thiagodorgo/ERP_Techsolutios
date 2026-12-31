import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

// Ω4-2a — rotas /api/v1/financial-titles: RBAC (financial_titles:*), DTO §2.8 (sem tenant_id, com
// overdue/competencia derivados), máquina de status, chokepoint de fechamento, delete lógico (200) e
// isolamento por organização.

test("POST /financial-titles cria título com finance e retorna 201 (DTO omite tenant_id; overdue/competencia)", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: {
        account_id: await seedMemoryTitleAccount(seed.tenantA.id),
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente Alfa",
        amount: 2500.75,
        due_date: "2026-08-10",
        issue_date: "2026-07-10",
        paid_amount: 999,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.direction, "receivable");
    assert.equal(created.body.data.partyName, "C. A.");
    assert.equal(created.body.data.amount, 2500.75);
    assert.equal(created.body.data.currency, "BRL");
    assert.equal(created.body.data.paidAmount, 0);
    assert.equal(created.body.data.status, "open");
    assert.equal(created.body.data.competencia, "2026-07");
    assert.equal(created.body.data.active, true);
    assert.equal(typeof created.body.data.overdue, "boolean");
    assert.equal(created.body.data.tenantId, undefined);
    assert.equal(created.body.data.tenant_id, undefined);
    assert.ok(created.body.data.id);
  });
});

test("GET /financial-titles filtra por ?direction e ?overdue", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "payable", party_type: "supplier", party_name: "Fornecedor", amount: 100, due_date: "2999-01-01" },
    });
    const vencido = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 200, due_date: "2020-01-01", issue_date: "2020-01-01" },
    });

    const payables = await requestJson(baseUrl, "/api/v1/financial-titles?direction=payable", {
      headers: authHeaders(seed.tenantA, "finance"),
    });
    assert.equal(payables.status, 200);
    assert.equal(payables.body.items.length, 1);
    assert.equal(payables.body.items[0].direction, "payable");

    const overdue = await requestJson(baseUrl, "/api/v1/financial-titles?overdue=true", {
      headers: authHeaders(seed.tenantA, "finance"),
    });
    assert.equal(overdue.body.items.length, 1);
    assert.equal(overdue.body.items[0].id, vencido.body.data.id);
    assert.equal(overdue.body.items[0].overdue, true);
  });
});

test("ciclo completo: GET → PATCH → PATCH /status (open→scheduled) → DELETE lógico (200, active=false)", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Ciclo", amount: 300, due_date: "2026-08-10" },
    });
    const id = created.body.data.id;

    const detail = await requestJson(baseUrl, `/api/v1/financial-titles/${id}`, { headers: authHeaders(seed.tenantA, "finance") });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.partyName, "C.");

    const authorized = await requestJson(baseUrl, `/api/v1/financial-titles/${id}`, {
      headers: authHeaders(seed.tenantA, "tenant_admin"),
    });
    assert.equal(authorized.status, 200);
    assert.equal(authorized.body.data.partyName, "Ciclo");

    const patched = await requestJson(baseUrl, `/api/v1/financial-titles/${id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { amount: 450.5, party_name: "Ciclo Editado" },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.amount, 450.5);
    assert.equal(patched.body.data.partyName, "C. E.");

    const statusChanged = await requestJson(baseUrl, `/api/v1/financial-titles/${id}/status`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { status: "scheduled", reason: "agendado" },
    });
    assert.equal(statusChanged.status, 200);
    assert.equal(statusChanged.body.data.status, "scheduled");
    assert.equal(statusChanged.body.data.partyName, "C. E.");

    const removed = await requestJson(baseUrl, `/api/v1/financial-titles/${id}`, {
      method: "DELETE",
      headers: authHeaders(seed.tenantA, "finance"),
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.data.active, false);

    const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers: authHeaders(seed.tenantA, "finance") });
    assert.equal(list.body.items.length, 0);
  });
});

test("PATCH com null apaga documento, categoria e descrição; campo ausente fica como estava; a conta não se apaga", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const accountId = await seedMemoryTitleAccount(seed.tenantA.id);
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: {
        account_id: accountId, direction: "receivable", party_type: "customer", party_name: "Limpeza", amount: 100,
        due_date: "2026-08-10", document: "NF 10", category: "Serviços", description: "Observação",
      },
    });
    assert.equal(created.status, 201);
    const url = `/api/v1/financial-titles/${created.body.data.id}`;
    const patch = (body: Record<string, unknown>) =>
      requestJson(baseUrl, url, { method: "PATCH", headers: authHeaders(seed.tenantA, "finance"), body });
    const read = async () => (await requestJson(baseUrl, url, { headers: authHeaders(seed.tenantA, "tenant_admin") })).body.data;

    assert.equal((await patch({ document: null })).status, 200);
    let title = await read();
    assert.deepEqual([title.document, title.category, title.description], [null, "Serviços", "Observação"]);

    assert.equal((await patch({ category: null, description: null })).status, 200);
    title = await read();
    assert.deepEqual([title.document, title.category, title.description], [null, null, null]);

    // O título nasce com conta: apagar a conta na edição seria voltar a um cadastro incompleto.
    const semConta = await patch({ account_id: null, description: "não pode gravar" });
    assert.equal(semConta.status, 422);
    title = await read();
    assert.deepEqual([title.accountId, title.description], [accountId, null]);
  });
});

test("PATCH /:id/status com transição inválida (open→paid) → 422 invalid_status_transition", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "X", amount: 100, due_date: "2026-08-10" },
    });
    const res = await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}/status`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { status: "paid" },
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.reason, "invalid_status_transition");
  });
});

test("DIN-004 HTTP: PATCH composto abaixo do pago → 422 amount_below_paid", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const account = await requestJson(baseUrl, "/api/v1/financial-accounts", {
      method: "POST",
      headers,
      body: { name: `Caixa ${randomUUID()}` },
    });
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Antes", description: "Original", amount: 100, due_date: "2026-08-10" },
    });
    await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}/pay`, {
      method: "POST",
      headers,
      body: { account_id: account.body.data.id, amount: 80, payment_method: "pix" },
    });
    const response = await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, {
      method: "PATCH",
      headers,
      body: { amount: 50, party_name: "Depois", description: "Alterada" },
    });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, "FINANCIAL_TITLE_UNPROCESSABLE");
    assert.equal(response.body.error.reason, "amount_below_paid");
  });
});

test("DIN-004 HTTP: PATCH abaixo do pago permanece atômico e não altera campos laterais", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const account = await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers, body: { name: `Conta ${randomUUID()}` } });
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST", headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Imutável", amount: 100, due_date: "2026-08-10" },
    });
    await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}/pay`, {
      method: "POST", headers, body: { account_id: account.body.data.id, amount: 70, payment_method: "pix" },
    });
    const refused = await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, {
      method: "PATCH", headers, body: { amount: 60, party_name: "Não persiste" },
    });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.error.reason, "amount_below_paid");
    const fetched = await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantA, "tenant_admin"),
    });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.data.amount, 100);
    assert.equal(fetched.body.data.partyName, "Imutável");
  });
});

test("DIN-004 HTTP: DELETE com pagamento → 422 title_has_payments", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const account = await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers, body: { name: `Conta ${randomUUID()}` } });
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST", headers,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Pago", amount: 100, due_date: "2026-08-10" },
    });
    await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}/pay`, {
      method: "POST", headers, body: { account_id: account.body.data.id, amount: 25, payment_method: "pix" },
    });
    const response = await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, { method: "DELETE", headers });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, "FINANCIAL_TITLE_UNPROCESSABLE");
    assert.equal(response.body.error.reason, "title_has_payments");
  });
});

test("DIN-004 HTTP: PATCH e DELETE cross-tenant retornam 404 antes da regra financeira", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const ownerHeaders = authHeaders(seed.tenantA, "finance");
    const intruderHeaders = authHeaders(seed.tenantB, "finance");
    const account = await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers: ownerHeaders, body: { name: `Conta ${randomUUID()}` } });
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST", headers: ownerHeaders,
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Tenant A", amount: 100, due_date: "2026-08-10" },
    });
    await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}/pay`, {
      method: "POST", headers: ownerHeaders, body: { account_id: account.body.data.id, amount: 80, payment_method: "pix" },
    });
    for (const request of [
      requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, { method: "PATCH", headers: intruderHeaders, body: { amount: 50 } }),
      requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, { method: "DELETE", headers: intruderHeaders }),
    ]) {
      const response = await request;
      assert.equal(response.status, 404);
      assert.equal(response.body.error.reason, "title_not_found");
    }
  });
});

test("account_id: válido → 201; inexistente → 400 invalid_account_reference", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const account = await requestJson(baseUrl, "/api/v1/financial-accounts", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { name: `Caixa ${randomUUID()}` },
    });
    assert.equal(account.status, 201);

    const withAccount = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { direction: "receivable", party_type: "customer", party_name: "X", amount: 100, due_date: "2026-08-10", account_id: account.body.data.id },
    });
    assert.equal(withAccount.status, 201);
    assert.equal(withAccount.body.data.accountId, account.body.data.id);

    const badAccount = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { direction: "receivable", party_type: "customer", party_name: "X", amount: 100, due_date: "2026-08-10", account_id: randomUUID() },
    });
    assert.equal(badAccount.status, 400);
    assert.equal(badAccount.body.error.reason, "invalid_account_reference");
  });
});

test("chokepoint: competência fechada → POST 422 period_closed", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed, closePeriod }) => {
    closePeriod(seed.tenantA.id, "2026-07");
    const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { direction: "receivable", party_type: "customer", party_name: "X", amount: 100, due_date: "2026-08-10", issue_date: "2026-07-10" },
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.reason, "period_closed");
  });
});

test("[isolamento] GET/:id de outra organização → 404 title_not_found", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Só do A", amount: 100, due_date: "2026-08-10" },
    });
    const crossTenant = await requestJson(baseUrl, `/api/v1/financial-titles/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, "finance"),
    });
    assert.equal(crossTenant.status, 404);
    assert.equal(crossTenant.body.error.reason, "title_not_found");
  });
});

test("[RBAC] finance/tenant_admin/super_admin criam (201) e leem (200)", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    for (const role of ["finance", "tenant_admin", "super_admin"] as const) {
      const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers: authHeaders(seed.tenantA, role),
        body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: `T ${role}`, amount: 100, due_date: "2026-08-10" },
      });
      assert.equal(created.status, 201, `POST as ${role}`);
      const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers: authHeaders(seed.tenantA, role) });
      assert.equal(list.status, 200, `GET as ${role}`);
    }
  });
});

test("[RBAC] manager/auditor/viewer leem (200) mas recebem 403 em POST/PATCH/PATCH-status/DELETE", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body: { account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable", party_type: "customer", party_name: "Alvo RBAC", amount: 100, due_date: "2026-08-10" },
    });
    const id = created.body.data.id;

    for (const role of ["manager", "auditor", "viewer"] as const) {
      const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers: authHeaders(seed.tenantA, role) });
      assert.equal(list.status, 200, `GET as ${role}`);

      const post = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers: authHeaders(seed.tenantA, role),
        body: { direction: "payable", party_type: "supplier", party_name: `Proibido ${role}`, amount: 10, due_date: "2026-08-10" },
      });
      assert.equal(post.status, 403, `POST as ${role}`);

      const patch = await requestJson(baseUrl, `/api/v1/financial-titles/${id}`, {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, role),
        body: { amount: 20 },
      });
      assert.equal(patch.status, 403, `PATCH as ${role}`);

      const statusPatch = await requestJson(baseUrl, `/api/v1/financial-titles/${id}/status`, {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, role),
        body: { status: "scheduled" },
      });
      assert.equal(statusPatch.status, 403, `PATCH status as ${role}`);

      const del = await requestJson(baseUrl, `/api/v1/financial-titles/${id}`, {
        method: "DELETE",
        headers: authHeaders(seed.tenantA, role),
      });
      assert.equal(del.status, 403, `DELETE as ${role}`);
    }
  });
});

test("[RBAC] operator/inventory/field_technician/support → 403 em tudo (nem leem)", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    for (const role of ["operator", "inventory", "field_technician", "support"] as const) {
      const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers: authHeaders(seed.tenantA, role) });
      assert.equal(list.status, 403, `GET as ${role}`);
      const post = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers: authHeaders(seed.tenantA, role),
        body: { direction: "receivable", party_type: "customer", party_name: `Bloqueado ${role}`, amount: 10, due_date: "2026-08-10" },
      });
      assert.equal(post.status, 403, `POST as ${role}`);
    }
  });
});

test("[RBAC] requisição anônima (sem headers) → 403", async () => {
  await withFinancialTitleApi(async ({ baseUrl }) => {
    const anon = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      body: { direction: "receivable", party_type: "customer", party_name: "Anônima", amount: 10, due_date: "2026-08-10" },
    });
    assert.equal(anon.status, 403);
  });
});

// ---------- harness (espelho de tests/financial-accounts-routes.test.ts) ----------

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
};

type FinancialTitleApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly closePeriod: (tenantId: string, period: string) => void;
};

async function withFinancialTitleApi(callback: (context: FinancialTitleApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetFinancialTitleRuntimeForTests, getMemoryFinancialPeriodCloseRepositoryForTests },
    { resetFinancialAccountRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-accounts/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetFinancialTitleRuntimeForTests();
  resetFinancialAccountRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Tenant Financial Titles A", modules: ["dashboard", "finance"] });
  const tenantB = core.createTenant({ name: "Tenant Financial Titles B", modules: ["dashboard", "finance"] });
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  const closePeriod = (tenantId: string, period: string): void => {
    getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(tenantId, period, "closed");
  };

  try {
    await callback({ baseUrl, seed: { tenantA, tenantB }, closePeriod });
  } finally {
    await closeServer(server);
    resetFinancialTitleRuntimeForTests();
    resetFinancialAccountRuntimeForTests();
  }
}

function authHeaders(tenant: Tenant, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": role };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  if (options.method === "POST" && path === "/api/v1/financial-accounts") {
    const tenantId = options.headers?.["x-tenant-id"];
    const userId = options.headers?.["x-user-id"];
    if (tenantId && userId) {
      const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
      await getMemoryUserAccessScopeStoreForTests().replace({
        tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
      });
    }
  }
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
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}


// B-GRAVE-M04-REPLAY-CHAVE-ALHEIA — rota: replay da chave de outro usuario cria titulo proprio com 201
test('POST /financial-titles: replay da chave de outro usuario cria titulo proprio com 201, sem vazar o alheio', async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const key = randomUUID();
    const u1Id = randomUUID();
    const u2Id = randomUUID();

    // U1 cria um titulo receivable com client_action_id (via rota)
    const r1 = await requestJson(baseUrl, '/api/v1/financial-titles', {
      method: 'POST',
      headers: { 'x-tenant-id': seed.tenantA.id, 'x-user-id': u1Id, 'x-role': 'finance' },
      body: {
        account_id: await seedMemoryTitleAccount(seed.tenantA.id),
        direction: 'receivable',
        party_type: 'customer',
        party_name: 'SegredoU1',
        amount: 500,
        issue_date: '2026-07-10',
        due_date: '2026-08-10',
        client_action_id: key,
      },
    });
    assert.equal(r1.status, 201, 'U1 cria titulo com 201');
    const tituloU1Id = r1.body.data.id;

    // U2 (outro usuario) reenvia a MESMA chave
    const r2 = await requestJson(baseUrl, '/api/v1/financial-titles', {
      method: 'POST',
      headers: { 'x-tenant-id': seed.tenantA.id, 'x-user-id': u2Id, 'x-role': 'finance' },
      body: {
        account_id: await seedMemoryTitleAccount(seed.tenantA.id),
        direction: 'payable',
        party_type: 'supplier',
        party_name: 'FornecedorU2',
        amount: 300,
        issue_date: '2026-07-10',
        due_date: '2026-08-10',
        client_action_id: key,
      },
    });
    assert.equal(r2.status, 201, 'U2 cria titulo proprio com 201 (nao recebe replay do alheio)');
    assert.notEqual(r2.body.data.id, tituloU1Id, 'id diferente do titulo de U1');
    // Financeiro não tem parties:read_personal: a resposta sai com o nome reduzido; quem tem a chave lê o nome integral
    // gravado, que é o de U2 e nunca o de U1.
    assert.equal(r2.body.data.partyName, 'F.', 'U2 recebe o nome reduzido do próprio fornecedor');
    const integral = await requestJson(baseUrl, `/api/v1/financial-titles/${r2.body.data.id}`, {
      headers: authHeaders(seed.tenantA, 'tenant_admin'),
    });
    assert.equal(integral.status, 200);
    assert.equal(integral.body.data.partyName, 'FornecedorU2', 'o título de U2 guarda o fornecedor de U2');
  });
});

test("pesquisa de títulos sem dado pessoal preserva documento e protege linhas e totais", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST", headers,
      body: {
        account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable",
        party_type: "customer", party_name: "Pessoa Sigilosa", document: "REF-123", description: "Revisão hidráulica",
        amount: 100, due_date: "2026-08-10",
      },
    });
    assert.equal(created.status, 201);
    const path = "/api/v1/financial-titles?view=receivable_open";
    const name = await requestJson(baseUrl, `${path}&search=Sigilosa`, { headers });
    assert.equal(name.status, 200);
    assert.deepEqual(name.body.items, []);
    assert.equal(name.body.aggregate.count, 0);
    const explicitName = await requestJson(baseUrl, `${path}&party_name=Sigilosa`, { headers });
    assert.equal(explicitName.status, 403);
    const document = await requestJson(baseUrl, `${path}&search=REF-123`, { headers });
    assert.equal(document.status, 200);
    assert.equal(document.body.aggregate.count, 1);
    assert.equal(document.body.items[0]?.partyName, "P. S.");
    const allowed = await requestJson(baseUrl, `${path}&party_name=Sigilosa`, {
      headers: authHeaders(seed.tenantA, "tenant_admin"),
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.items[0]?.partyName, "Pessoa Sigilosa");
    const listPath = "/api/v1/financial-titles?direction=receivable&limit=1";
    for (const [search, role, expected] of [
      ["ref-123", "finance", 1],
      ["sigilosa", "finance", 0],
      ["revisao hidraulica", "finance", 0],
      ["sigilosa", "tenant_admin", 1],
      ["revisao hidraulica", "tenant_admin", 1],
      ["não corresponde", "tenant_admin", 0],
    ] as const) {
      const response = await requestJson(baseUrl, `${listPath}&search=${encodeURIComponent(search)}`, {
        headers: authHeaders(seed.tenantA, role),
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.pagination.total, expected, `${role} / ${search}`);
      assert.deepEqual(response.body.items.map((item: { id: string }) => item.id), expected ? [created.body.data.id] : []);
    }
  });
});

test("P-05F-LIMITE-ANTES-DO-FILTRO: lista comum de títulos aplica a máscara de nome", async () => {
  await withFinancialTitleApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST", headers,
      body: {
        account_id: await seedMemoryTitleAccount(seed.tenantA.id), direction: "receivable",
        party_type: "customer", party_name: "Pessoa Sintética de Teste", document: "REF-MASCARA",
        amount: 100, due_date: "2026-08-10",
      },
    });
    assert.equal(created.status, 201);
    const list = async (role: "finance" | "tenant_admin") => {
      const response = await requestJson(baseUrl, "/api/v1/financial-titles?direction=receivable", {
        headers: authHeaders(seed.tenantA, role),
      });
      assert.equal(response.status, 200);
      const item = response.body.items.find((row: { id: string }) => row.id === created.body.data.id);
      assert.ok(item, "o título está na lista comum");
      return item.partyName;
    };
    assert.equal(await list("finance"), "P. S. D. T.");
    assert.equal(await list("tenant_admin"), "Pessoa Sintética de Teste");
  });
});
