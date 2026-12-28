import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";

// B-J4 (P-J4-ROTA-CONTA-PATIOS, f4) — PUT /api/v1/financial-accounts/:id/yards: substituição atômica e
// idempotente do conjunto de pátios de uma conta, com financial_accounts:update (sem chave nova), auditoria
// e trava contra duas edições. Em memória não há pátio nem concessão persistida (a fábrica de memória não
// injeta FinancialYardAccess): aqui provam-se a rota, a validação, a substituição, a idempotência, o RBAC,
// o isolamento por organização e o recorte puro da leitura (accountYardsSlice). O alcance do ator por pátio,
// o caixa aberto, o cadastro do pátio e a prova da segunda conta ficam no -db (GitHub).

test("T-CP-01 PUT /yards grava o conjunto e as leituras trazem yardIds/hasMoreYards", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta Pátios 1");
    const [y1, y2] = [randomUUID(), randomUUID()];

    const put = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}/yards`, {
      method: "PUT",
      headers,
      body: { yard_ids: [y2, y1] },
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.data.id, accountId);
    assert.deepEqual(put.body.data.yardIds, [y1, y2].sort());
    assert.equal(put.body.data.hasMoreYards, false);

    const detail = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}`, { headers });
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.data.yardIds, [y1, y2].sort());
    assert.equal(detail.body.data.hasMoreYards, false);

    const list = await requestJson(baseUrl, "/api/v1/financial-accounts", { headers });
    assert.equal(list.status, 200);
    const item = list.body.items.find((row: { id: string }) => row.id === accountId);
    assert.deepEqual(item.yardIds, [y1, y2].sort());
    assert.equal(item.hasMoreYards, false);
  });
});

test("T-CP-02 substituição atômica: PUT [B,C] depois do [A,B] deixa exatamente [B,C]", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta Pátios 2");
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    assert.equal((await putYards(baseUrl, headers, accountId, [a, b])).status, 200);
    const second = await putYards(baseUrl, headers, accountId, [b, c]);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.data.yardIds, [b, c].sort());
    const detail = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}`, { headers });
    assert.deepEqual(detail.body.data.yardIds, [b, c].sort(), "o pátio A saiu junto na mesma escrita");
  });
});

test("T-CP-03 idempotente: o mesmo PUT duas vezes devolve o mesmo corpo e o mesmo estado", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta Pátios 3");
    const [a, b] = [randomUUID(), randomUUID()];
    const first = await putYards(baseUrl, headers, accountId, [a, b]);
    const second = await putYards(baseUrl, headers, accountId, [a, b]);
    assert.equal(first.status, 200);
    assert.deepEqual(second.body, first.body);
    const detail = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}`, { headers });
    assert.deepEqual(detail.body.data.yardIds, [a, b].sort());
  });
});

test("T-CP-04 [isolamento] PUT em conta de outra organização → 404 account_not_found e nada grava", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headersA = authHeaders(seed.tenantA, "finance");
    const headersB = authHeaders(seed.tenantB, "finance");
    const accountId = await createAccount(baseUrl, headersA, "Conta Só do A");
    const yard = randomUUID();

    const cross = await putYards(baseUrl, headersB, accountId, [yard]);
    assert.equal(cross.status, 404);
    assert.equal(cross.body.error.reason, "account_not_found");

    const ghost = await putYards(baseUrl, headersB, randomUUID(), [yard]);
    assert.deepEqual([ghost.status, ghost.body.error.reason], [404, "account_not_found"]);

    const detail = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}`, { headers: headersA });
    assert.deepEqual(detail.body.data.yardIds, [], "a tentativa de B não gravou nada");
  });
});

test("T-CP-05 conta inativa (delete lógico) → PUT 404 account_not_found", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta Pátios 5");
    assert.equal((await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}`, { method: "DELETE", headers })).status, 200);
    const put = await putYards(baseUrl, headers, accountId, [randomUUID()]);
    assert.equal(put.status, 404);
    assert.equal(put.body.error.reason, "account_not_found");
  });
});

test("T-CP-06 [RBAC] manager/auditor/viewer leem mas não vinculam (403); operator nem lê", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const accountId = await createAccount(baseUrl, authHeaders(seed.tenantA, "finance"), "Conta Pátios 6");
    for (const role of ["manager", "auditor", "viewer"] as const) {
      const put = await putYards(baseUrl, authHeaders(seed.tenantA, role), accountId, [randomUUID()]);
      assert.equal(put.status, 403, `PUT as ${role}`);
    }
    const blocked = await putYards(baseUrl, authHeaders(seed.tenantA, "operator"), accountId, [randomUUID()]);
    assert.equal(blocked.status, 403);
  });
});

test("T-CP-07 validação: yard_ids obrigatório, array de UUID; [] limpa tudo; duplicadas colapsam", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta Pátios 7");

    const missing = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}/yards`, { method: "PUT", headers, body: {} });
    assert.deepEqual([missing.status, missing.body.error.reason], [400, "required_field"]);

    const notArray = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}/yards`, { method: "PUT", headers, body: { yard_ids: randomUUID() } });
    assert.deepEqual([notArray.status, notArray.body.error.reason], [400, "invalid_yard_ids"]);

    const badUuid = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}/yards`, { method: "PUT", headers, body: { yard_ids: ["nao-uuid"] } });
    assert.deepEqual([badUuid.status, badUuid.body.error.reason], [400, "invalid_yard_ids"]);

    const yard = randomUUID();
    const duplicated = await putYards(baseUrl, headers, accountId, [yard, yard.toUpperCase()]);
    assert.equal(duplicated.status, 200, JSON.stringify(duplicated.body));
    assert.deepEqual(duplicated.body.data.yardIds, [yard]);

    const cleared = await putYards(baseUrl, headers, accountId, []);
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.body.data.yardIds, []);
    assert.equal(cleared.body.data.hasMoreYards, false);
  });
});

test("T-CP-08 accountYardsSlice: restrito vê só os pátios que alcança, com sinal de que há outros", async () => {
  const { accountYardsSlice } = await import("../src/modules/financial-accounts/financial-account.service.js");
  const [a, b] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];

  assert.deepEqual(accountYardsSlice(true, undefined, [b, a]), { yardIds: [a, b], hasMoreYards: false });
  assert.deepEqual(accountYardsSlice(false, new Set([a]), [a, b]), { yardIds: [a], hasMoreYards: true });
  assert.deepEqual(accountYardsSlice(false, new Set([a]), [b]), { yardIds: [], hasMoreYards: true });
  assert.deepEqual(accountYardsSlice(false, new Set([a]), []), { yardIds: [], hasMoreYards: false });
});

test("T-CP-09 [escalada] serviço recusa 404 quando o ator restrito não alcança a conta (fast-fail §4.5-1)", async () => {
  // A fábrica de memória não injeta yardAccess (organização inteira). Aqui construímos o serviço com um
  // yardAccess restrito de mentira para provar o fast-fail do serviço: conta fora de `reachable` → account_not_found,
  // antes de tocar o repositório. A revalidação sob a trava fica no -db (T-CP-DB-08).
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta Pátios 9");
    const { FinancialAccountService, getMemoryFinancialAccountRepositoryForTests } = await import(
      "../src/modules/financial-accounts/financial-account.service.js"
    );
    const restricted = new FinancialAccountService(getMemoryFinancialAccountRepositoryForTests(), {
      accountReach: async () => ({ organizationWide: false, reachable: new Set<string>(), consolidated: new Set<string>() }),
      resolveScope: async () => ({
        organizationWide: false,
        branchIds: new Set<string>(),
        yardIds: new Set<string>(),
        teamIds: new Set<string>(),
        authorityIds: new Set<string>(),
      }),
    });
    const actor = { tenantId: seed.tenantA.id, userId: randomUUID(), roles: [], permissions: [] } as const;
    await assert.rejects(
      () => restricted.replaceYards(actor, accountId, { yard_ids: [randomUUID()] }),
      (error: { statusCode?: number; reason?: string }) => error.statusCode === 404 && error.reason === "account_not_found",
    );
  });
});

test("T-CP-10 G-01: retirada após a leitura do avulso impede a gravação", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const { getMemoryFinancialEntryRepositoryForTests } = await import("../src/modules/financial-entries/financial-entry.service.js");
    const entries = getMemoryFinancialEntryRepositoryForTests();
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta G-01");
    const yardId = randomUUID();
    assert.equal((await putYards(baseUrl, headers, accountId, [yardId])).status, 200);
    const create = entries.create.bind(entries);
    const beforeWrite = test.mock.method(entries, "create", async (input: Parameters<typeof create>[0]) => {
      assert.equal(input.yardId, yardId);
      assert.equal((await putYards(baseUrl, headers, accountId, [])).status, 200);
      return create(input);
    });
    try {
      const reply = await requestJson(baseUrl, "/api/v1/financial-entries", {
        method: "POST", headers, body: { account_id: accountId, yard_id: yardId, direction: "in", amount: 10, payment_method: "pix" },
      });
      assert.equal(beforeWrite.mock.callCount(), 1);
      assert.deepEqual(
        [reply.status, reply.body?.error?.reason ?? reply.body?.reason, entries.snapshotTenantForUow(seed.tenantA.id).length],
        [422, "account_not_linked_to_yard", 0],
      );
    } finally {
      beforeWrite.mock.restore();
    }
  });
});

test("T-CP-11 PUT aceita o UUID da conta em maiúsculas e responde com o ID canônico", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, "finance");
    const accountId = await createAccount(baseUrl, headers, "Conta UUID");
    const yardId = randomUUID();
    const reply = await putYards(baseUrl, headers, accountId.toUpperCase(), [yardId]);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual(reply.body.data, { id: accountId, yardIds: [yardId], hasMoreYards: false });
  });
});

// ---------- harness (espelho de tests/financial-accounts-routes.test.ts) ----------

type SeedData = { readonly tenantA: Tenant; readonly tenantB: Tenant };
type ApiContext = { readonly baseUrl: string; readonly seed: SeedData };

async function withApi(callback: (context: ApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetFinancialAccountRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/financial-accounts/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetFinancialAccountRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Tenant Conta-Pátios A", modules: ["dashboard", "finance"] });
  const tenantB = core.createTenant({ name: "Tenant Conta-Pátios B", modules: ["dashboard", "finance"] });
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed: { tenantA, tenantB } });
  } finally {
    await closeServer(server);
    resetFinancialAccountRuntimeForTests();
  }
}

async function createAccount(baseUrl: string, headers: Record<string, string>, name: string): Promise<string> {
  const created = await requestJson(baseUrl, "/api/v1/financial-accounts", { method: "POST", headers, body: { name } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.data.id as string;
}

function putYards(baseUrl: string, headers: Record<string, string>, accountId: string, yardIds: readonly string[]) {
  return requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}/yards`, { method: "PUT", headers, body: { yard_ids: yardIds } });
}

function authHeaders(tenant: Tenant, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": role };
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
  return { status: response.status, body: text ? (JSON.parse(text) as any) : null };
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
