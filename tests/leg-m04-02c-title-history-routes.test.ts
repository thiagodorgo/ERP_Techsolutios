import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

// B-LEG-M04-02c (§6.3, suíte de ROTAS em memória) — GET /financial-titles/:id/history na forma real:
// o corpo { items: [...] } do mais novo para o mais antigo com id/kind/occurredAt/changes/actor
// (§3.8), o 404 de outra organização ANTES do 403 de lado, o 403 direction_forbidden para o lado não
// permitido (T-C4), o limit 1..100 com padrão 50 (fora → 400 invalid_limit) e o histórico do título
// EXCLUÍDO que continua consultável (T-C2 na rota).

const ACTOR_ID = randomUUID();

test("T-C4 (rota): histórico responde 200 do mais novo para o mais antigo, com o formato do §3.8", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: {
        account_id: await seedMemoryTitleAccount(tenantA.id),
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente histórico",
        amount: "100.00",
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const titleId = created.body.data.id;

    await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
      method: "PATCH",
      headers,
      body: { amount: "150.00" },
    });

    const history = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history`, { headers });
    assert.equal(history.status, 200, JSON.stringify(history.body));
    assert.equal(history.body.items.length, 2, "launched + updated");
    const [newest, oldest] = history.body.items;
    assert.equal(newest.kind, "updated", "do mais novo para o mais antigo");
    assert.deepEqual(newest.changes, { amount: { from: 100, to: 150 } });
    assert.equal(newest.actor.userId, ACTOR_ID, "o ator vem da sessão, nunca do corpo");
    assert.ok(typeof newest.id === "string" && newest.id.length > 0);
    assert.ok(!Number.isNaN(Date.parse(newest.occurredAt)), "occurredAt é ISO-8601");
    assert.equal(oldest.kind, "launched");
    assert.deepEqual(oldest.changes.amount, 100);
    // Allowlist (§2.8): nem tenant_id nem texto livre onde não deve.
    assert.equal(history.body.tenant_id, undefined);
    assert.equal(JSON.stringify(history.body).includes(tenantA.id), false, "tenant_id nunca aparece no corpo");
  });
});

test("T-C4 (rota): 404 de outra organização vem antes de tudo; lado não permitido → 403 direction_forbidden", async () => {
  await withTitleApi(async ({ baseUrl, tenantA, tenantB }) => {
    const headers = roleHeaders(tenantA, "finance");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: {
        account_id: await seedMemoryTitleAccount(tenantA.id),
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente histórico",
        amount: "100.00",
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      },
    });
    const titleId = created.body.data.id;

    const otherOrg = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history`, {
      headers: roleHeaders(tenantB, "finance"),
    });
    assert.equal(otherOrg.status, 404, "outra organização não descobre nada pelo histórico");
    assert.equal(otherOrg.body.error.reason, "title_not_found");

    const unknown = await requestJson(baseUrl, `/api/v1/financial-titles/${randomUUID()}/history`, { headers });
    assert.equal(unknown.status, 404);

    const payablesOnly = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history`, {
      headers: permissionHeaders(tenantA, ["financial_payables:read"]),
    });
    assert.equal(payablesOnly.status, 403, "quem só tem o lado a pagar não lê o histórico de título a receber");
    assert.equal(payablesOnly.body.error.reason, "direction_forbidden");

    const receivablesOnly = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history`, {
      headers: permissionHeaders(tenantA, ["financial_receivables:read"]),
    });
    assert.equal(receivablesOnly.status, 200, "o lado permitido lê");
  });
});

test("T-C4 (rota): limit 1..100 (padrão 50); fora do intervalo → 400 invalid_limit", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: {
        account_id: await seedMemoryTitleAccount(tenantA.id),
        direction: "payable",
        party_type: "supplier",
        party_name: "Fornecedor histórico",
        amount: "100.00",
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      },
    });
    const titleId = created.body.data.id;

    for (const limit of ["0", "101", "-1", "abc", "1.5"]) {
      const response = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history?limit=${limit}`, { headers });
      assert.equal(response.status, 400, `limit=${limit}`);
      assert.equal(response.body.error.reason, "invalid_limit", `limit=${limit}`);
    }

    const defaultLimit = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history`, { headers });
    assert.equal(defaultLimit.status, 200, "sem limit → padrão 50");
    const explicit = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history?limit=100`, { headers });
    assert.equal(explicit.status, 200, "limit=100 é aceito");
    const one = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history?limit=1`, { headers });
    assert.equal(one.status, 200);
    assert.equal(one.body.items.length, 1, "limit recorta do mais novo");
    assert.equal(one.body.items[0].kind, "launched");
  });
});

test("T-C2 (rota): o histórico do título EXCLUÍDO continua respondendo 200, com a linha deleted", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: {
        account_id: await seedMemoryTitleAccount(tenantA.id),
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente excluído",
        amount: "80.00",
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      },
    });
    const titleId = created.body.data.id;

    const deleted = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { method: "DELETE", headers });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));

    // O detalhe do excluído segue o comportamento de hoje (200 com active=false).
    const history = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/history`, { headers });
    assert.equal(history.status, 200, "o excluído continua consultável no histórico");
    assert.equal(history.body.items[0].kind, "deleted");
    assert.deepEqual(history.body.items[0].changes, { status: "open", amount: 80 });
    assert.equal(history.body.items.length, 2, "launched + deleted");
  });
});

// ---------- harness (molde de tests/leg-m04-02b-installments-routes.test.ts) ----------

type TitleApiContext = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
};

async function withTitleApi(callback: (context: TitleApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetFinancialTitleRuntimeForTests },
    classifications,
    documentTypes,
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/registry/financial-classifications/index.js"),
    import("../src/modules/document-types/document-types.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetFinancialTitleRuntimeForTests();
  classifications.getMemoryFinancialCategoryRepositoryForTests().reset?.();
  classifications.getMemoryCostCenterRepositoryForTests().reset?.();
  documentTypes.getMemoryDocumentTypeRepositoryForTests().reset?.();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização M04 02c A", modules: ["dashboard", "finance"] });
  const tenantB = core.createTenant({ name: "Organização M04 02c B", modules: ["dashboard", "finance"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);

  try {
    await callback({ baseUrl: await getBaseUrl(server), tenantA, tenantB });
  } finally {
    await closeServer(server);
    resetFinancialTitleRuntimeForTests();
    classifications.getMemoryFinancialCategoryRepositoryForTests().reset?.();
    documentTypes.getMemoryDocumentTypeRepositoryForTests().reset?.();
  }
}

function roleHeaders(tenant: Tenant, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": ACTOR_ID, "x-role": role };
}

function permissionHeaders(tenant: Tenant, permissions: readonly string[]): Record<string, string> {
  return { ...roleHeaders(tenant, "tenant_admin"), "x-permissions": permissions.join(",") };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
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