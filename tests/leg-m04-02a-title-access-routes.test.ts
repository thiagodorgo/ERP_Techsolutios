import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

// B-LEG-M04-02a — as rotas de título cobram a chave de EXCLUIR (T-A1), a matriz de perfis do catálogo
// real (T-A2), o lado do título (T-A4), o recorte da lista por lado (T-A5) e o 404 de outra organização
// ANTES do 403 de lado (T-A7). T-A9 prende o comportamento declarado de N-7: "retirar" o lançamento de
// frota continua com financial_titles:update (caminho interno, deleteUnchecked).

const PAYABLE_KEYS = [
  "financial_payables:read",
  "financial_payables:create",
  "financial_payables:update",
  "financial_payables:delete",
] as const satisfies readonly Permission[];

const RECEIVABLE_KEYS = [
  "financial_receivables:read",
  "financial_receivables:create",
  "financial_receivables:update",
  "financial_receivables:delete",
] as const satisfies readonly Permission[];

test("07c: criação e prévia de parcelas vinculam a ação à subtela Pagamentos", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    for (const suffix of ["", "/preview"]) {
      const call = (permissions: readonly Permission[]) =>
        requestJson(baseUrl, `/api/v1/financial-titles/installments${suffix}`, {
          method: "POST",
          headers: permissionHeaders(tenantA, "legacy_finance", permissions),
          body: { direction: "payable" },
        });
      const actionOnly = await call(["financial_titles:create"]);
      assert.equal(actionOnly.status, 403, `sem a tela de Pagamentos: installments${suffix}`);
      assert.equal(actionOnly.body.error.reason, "screen_permission_required");
      const screenOnly = await call(["screen:finance.payables"]);
      assert.equal(screenOnly.status, 403);
      assert.equal(screenOnly.body.error.reason, "permission_required");
      const allowed = await call(["screen:finance.payables", "financial_titles:create"]);
      assert.equal(allowed.status, 400, "com tela e ação, a requisição chega à validação do título");
    }
  });
});

test("T-07A-02: 07a exige simultaneamente ação e subtela financeira", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const receivable = await createTitle(baseUrl, tenantA, "receivable");
    const payable = await createTitle(baseUrl, tenantA, "payable");
    const read = (id: string, permissions: readonly Permission[], screen?: string) =>
      requestJson(baseUrl, `/api/v1/financial-titles/${id}`, {
        headers: { ...permissionHeaders(tenantA, "legacy_finance", permissions), ...(screen ? { "x-screen-path": screen } : {}) },
      });
    const rec = "screen:finance.receivables";
    const pay = "screen:finance.payables";
    const action = "financial_titles:read";
    assert.equal((await read(receivable, [action], "/finance?aba=rec")).status, 403);
    assert.equal((await read(receivable, [rec], "/finance?aba=rec")).status, 403);
    assert.equal((await read(receivable, [rec, action], "/finance?aba=rec")).status, 200);
    assert.equal((await read(payable, [rec, action])).status, 403);
    assert.equal((await read(payable, [rec, pay, action], "/finance?aba=rec")).status, 403);
    assert.equal((await read(payable, [pay, action], "/finance?aba=pag")).status, 200);
  });
});

test("T-07A-02: a baixa exige a tela do lado da conta", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const payable = await createTitle(baseUrl, tenantA, "payable");
    const accountId = await seedMemoryTitleAccount(tenantA.id);
    const settle = (screen: Permission) => requestJson(baseUrl, `/api/v1/financial-titles/${payable}/pay`, {
      method: "POST",
      headers: permissionHeaders(tenantA, "legacy_finance", [screen, "financial_entries:create", "financial_titles:read"]),
      body: { account_id: accountId, amount: 100, payment_method: "pix", occurred_at: "2026-03-10" },
    });
    assert.equal((await settle("screen:finance.receivables")).status, 403);
    assert.equal((await settle("screen:finance.payables")).status, 201);
  });
});

test("T-TOP-03: as cinco rotas exigem a tela do lado efetivo do título", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    for (const [allowed, denied, screen, tab] of [
      ["payable", "receivable", "screen:finance.payables", "pag"],
      ["receivable", "payable", "screen:finance.receivables", "rec"],
    ] as const) {
      const allowedId = await createTitle(baseUrl, tenantA, allowed);
      const deniedId = await createTitle(baseUrl, tenantA, denied);
      const allowedBody = await titleBody(tenantA, allowed);
      const deniedBody = await titleBody(tenantA, denied);
      const payment = { account_id: allowedBody.account_id, amount: 100, payment_method: "pix", occurred_at: "2026-03-10" };
      const routes = (side: string, id: string, body: typeof allowedBody) => [
        ["GET", `/financial-titles?view=${side}_open`, undefined, 200],
        ["GET", `/financial-titles/next-document?direction=${side}`, undefined, 200],
        ["GET", `/financial-titles/${id}`, undefined, 200],
        ["POST", "/financial-titles", body, 201],
        ["POST", `/financial-titles/${id}/pay`, payment, 201],
      ] as const;
      const call = (method: string, path: string, body?: Record<string, unknown>, page?: string) =>
        requestJson(baseUrl, `/api/v1${path}`, {
          method, body,
          headers: {
            ...permissionHeaders(tenantA, "legacy_finance", [screen, "financial_titles:read", "financial_titles:create", "financial_entries:create"]),
            ...(page ? { "x-screen-path": page } : {}),
          },
        });
      for (const [method, path, body] of routes(denied, deniedId, deniedBody)) {
        for (const page of ["/finance", "/finance?aba=pag", "/finance?aba=rec", undefined]) {
          const response = await call(method, path, body, page);
          assert.deepEqual([response.status, response.body.error?.reason], [403, "screen_permission_required"], `${method} ${path} de ${page}`);
        }
      }
      const list = await call("GET", "/financial-titles");
      assert.equal(list.status, 200);
      assert.ok(list.body.items.some(({ id }: { id: string }) => id === allowedId));
      assert.ok(list.body.items.every(({ direction }: { direction: string }) => direction === allowed));
      const unknownId = randomUUID();
      const missingTitle = await call("POST", `/financial-titles/${unknownId}/pay`, payment);
      assert.deepEqual([missingTitle.status, missingTitle.body.error?.reason], [404, "title_not_found"]);
      for (const query of ["", "?direction=invalid"]) {
        const next = await call("GET", `/financial-titles/next-document${query}`);
        assert.deepEqual([next.status, next.body.error?.reason], [400, "invalid_direction"]);
      }
      for (const [method, path, body, status] of routes(allowed, allowedId, allowedBody)) {
        const response = await call(method, path, body, `/finance?aba=${tab}`);
        assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(response.body)}`);
      }
    }
  });
});

for (const [name, path, action, screen] of [
  ["Contas", "/financial-accounts", "financial_accounts:read", "screen:finance.accounts"],
  ["Conciliação", "/financial-entries/reconciliation-policy", "financial_entries:read", "screen:finance.reconciliation"],
] as const) {
  test(`T-07A-02 · ${name} exige ação e tela na leitura`, async () => {
    await withTitleApi(async ({ baseUrl, tenantA }) => {
      const read = (permissions: readonly Permission[]) =>
        requestJson(baseUrl, `/api/v1${path}`, { headers: permissionHeaders(tenantA, "legacy_finance", permissions) });
      const noScreen = await read([action]);
      assert.equal(noScreen.status, 403, `sem tela: HTTP ${noScreen.status}`);
      assert.equal(noScreen.body.error.reason, "screen_permission_required");
      assert.equal((await read([screen])).status, 403);
      assert.equal((await read([action, screen])).status, 200);
    });
  });
}

test("T-07A-02 · seletor de Cheques usa a lista sem exigir a tela de Contas", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const get = (permissions: readonly Permission[]) =>
      requestJson(baseUrl, "/api/v1/financial-accounts", { headers: permissionHeaders(tenantA, "finance", permissions) });
    assert.equal((await get(["financial_accounts:read"])).status, 403);
    assert.equal((await get(["cheques:read"])).status, 403);
    assert.equal((await get(["financial_accounts:read", "cheques:read"])).status, 200);
  });
});

for (const [screen, permissions] of [
  ["Contas", ["screen:finance.accounts"]],
  ["Extrato", ["screen:finance.statement", "financial_entries:read"]],
  ["Conciliação", ["screen:finance.reconciliation", "financial_entries:read"]],
  ["Financeiro", ["screen:finance.dashboard", "financial_entries:read"]],
  ["Cheques", ["cheques:read"]],
  ["A receber", ["screen:finance.receivables", "financial_receivables:read"]],
  ["A pagar", ["screen:finance.payables", "financial_payables:read"]],
  ["Recebidos", ["financial_entries:read", "financial_receivables:read"]],
  ["Pagos", ["financial_entries:read", "financial_payables:read"]],
  ["Recebidos e Pagos pela leitura geral", ["financial_entries:read", "financial_titles:read"]],
  ["Sem pátio", ["financial_titles:update", "financial_entries:update"]],
  ["Pátios", ["screen:patios.yards", "yard:read"]],
  ["Detalhe do pátio", ["screen:patios.yardDetail", "yard:read"]],
] as const satisfies readonly (readonly [string, readonly Permission[]])[]) {
  test(`G-02 · a lista de contas atende ${screen} no perfil legado`, async () => {
    await withTitleApi(async ({ baseUrl, tenantA }) => {
      const accountId = await seedMemoryTitleAccount(tenantA.id);
      // Em memória o cabeçalho só recorta a união do catálogo. A sessão com
      // permissões legadas personalizadas é exercitada na matriz -db.
      const headers = permissionHeaders(tenantA, "legacy_finance,tenant_admin", ["financial_accounts:read", ...permissions]);
      const listed = await requestJson(baseUrl, "/api/v1/financial-accounts", { headers });
      assert.equal(listed.status, 200, JSON.stringify(listed.body));
      assert.equal(listed.body.items[0]?.id, accountId);
      if (screen === "Contas" || screen === "Extrato") return;
      const detail = await requestJson(baseUrl, `/api/v1/financial-accounts/${accountId}`, { headers });
      assert.equal(detail.status, 403);
      assert.equal(detail.body.error.reason, "screen_permission_required");
    });
  });
}

test("G-02 · ações incompletas das telas consumidoras não autorizam a lista", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    for (const permissions of [
      [],
      ["financial_titles:update"],
      ["financial_entries:update"],
      ["financial_entries:read"],
      ["financial_titles:read"],
    ] as const) {
      const headers = permissionHeaders(tenantA, "legacy_finance", ["financial_accounts:read", ...permissions]);
      const response = await requestJson(baseUrl, "/api/v1/financial-accounts", { headers });
      assert.equal(response.status, 403, permissions.join(", "));
      assert.equal(response.body.error.reason, "screen_permission_required");
    }
  });
});

test("G-02 e G-01 · HEAD exige a mesma autorização que GET nas leituras financeiras", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const accountId = await seedMemoryTitleAccount(tenantA.id);
    const head = async (path: string, permissions: readonly Permission[]) => {
      const headers: Record<string, string> = permissionHeaders(tenantA, "legacy_finance", permissions);
      await grantOrganizationScope(headers["x-tenant-id"], headers["x-user-id"]);
      return (await fetch(`${baseUrl}/api/v1${path}`, { method: "HEAD", headers })).status;
    };
    assert.equal(await head("/financial-accounts", ["financial_accounts:read"]), 403);
    const stampAccess = ["financial_accounts:read", "financial_titles:update", "financial_entries:update"] as const;
    assert.equal(await head("/financial-accounts", stampAccess), 200);
    assert.equal(await head(`/financial-accounts/${accountId}`, stampAccess), 403);
    assert.equal(await head("/financial-entries/reconciliation-policy", ["financial_entries:read"]), 403);
    assert.equal(await head("/financial-entries/reconciliation-policy", ["financial_entries:read", "screen:finance.reconciliation"]), 200);
  });
});

test("T-A1: DELETE exige financial_titles:delete; só com financial_titles:update devolve 403", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const created = await createTitle(baseUrl, tenantA, "receivable");

    const withUpdate = await requestJson(baseUrl, `/api/v1/financial-titles/${created}`, {
      method: "DELETE",
      headers: permissionHeaders(tenantA, "tenant_admin", ["financial_titles:update"]),
    });
    assert.equal(withUpdate.status, 403);
    assert.equal(withUpdate.body.error.reason, "permission_required");

    const withDelete = await requestJson(baseUrl, `/api/v1/financial-titles/${created}`, {
      method: "DELETE",
      headers: permissionHeaders(tenantA, "tenant_admin", ["financial_titles:delete"]),
    });
    assert.equal(withDelete.status, 200);
    assert.equal(withDelete.body.data.active, false);
  });
});

const PROFILE_MATRIX = [
  { role: "finance", read: true, create: true, update: true, remove: true },
  { role: "legacy_finance", read: true, create: true, update: true, remove: true },
  { role: "legacy_complement_manage_financial_titles", read: true, create: true, update: true, remove: false },
  { role: "manager", read: true, create: false, update: false, remove: false },
  { role: "auditor", read: true, create: false, update: false, remove: false },
  { role: "viewer", read: true, create: false, update: false, remove: false },
  { role: "operator", read: false, create: false, update: false, remove: false },
] as const;

test("T-A2 (catálogo): a matriz perfil × ação do catálogo real — finance e legado excluem; complemento não", async () => {
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  for (const expected of PROFILE_MATRIX) {
    const permissions: readonly string[] = ROLE_PERMISSIONS[expected.role];
    assert.equal(permissions.includes("financial_titles:read"), expected.read, `read de ${expected.role}`);
    assert.equal(permissions.includes("financial_titles:create"), expected.create, `create de ${expected.role}`);
    assert.equal(permissions.includes("financial_titles:update"), expected.update, `update de ${expected.role}`);
    assert.equal(permissions.includes("financial_titles:delete"), expected.remove, `delete de ${expected.role}`);
  }
});

test("T-A2 (HTTP): a mesma matriz nas rotas reais, papel a papel", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    // Papéis sem camada de tela + o perfil legado Financeiro (que TEM as telas do Financeiro: o portão
    // de tela do `requireAnyPermission` exige o cabeçalho `x-screen-path` para GET/POST desta rota).
    const httpRows = PROFILE_MATRIX.filter((row) => row.role !== "legacy_complement_manage_financial_titles");
    for (const expected of httpRows) {
      const base = roleHeaders(tenantA, expected.role);
      const headers = expected.role.startsWith("legacy_") ? { ...base, "x-screen-path": "/finance" } : base;
      const titleId = await createTitle(baseUrl, tenantA, "payable");

      const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
      assert.equal(list.status, expected.read ? 200 : 403, `GET lista como ${expected.role}`);

      const detail = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { headers });
      assert.equal(detail.status, expected.read ? 200 : 403, `GET detalhe como ${expected.role}`);

      const post = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers,
        body: await titleBody(tenantA, "payable"),
      });
      assert.equal(post.status, expected.create ? 201 : 403, `POST como ${expected.role}`);

      const patch = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, {
        method: "PATCH",
        headers,
        body: { amount: 150 },
      });
      assert.equal(patch.status, expected.update ? 200 : 403, `PATCH como ${expected.role}`);

      const status = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/status`, {
        method: "PATCH",
        headers,
        body: { status: "scheduled" },
      });
      assert.equal(status.status, expected.update ? 200 : 403, `PATCH status como ${expected.role}`);

      const removed = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { method: "DELETE", headers });
      assert.equal(removed.status, expected.remove ? 200 : 403, `DELETE como ${expected.role}`);
    }

    // O complemento "lançar títulos" não carrega tela nenhuma: GET/POST desta rota já passam pelo portão
    // de tela. PATCH e DELETE NÃO estão em `relatedEndpoints`, então são a sonda limpa da chave de ação:
    // editar continua, excluir passa a ser recusado.
    const complement = roleHeaders(tenantA, "legacy_complement_manage_financial_titles");
    const complementTitle = await createTitle(baseUrl, tenantA, "payable");
    const complementPatch = await requestJson(baseUrl, `/api/v1/financial-titles/${complementTitle}`, {
      method: "PATCH",
      headers: complement,
      body: { amount: 120 },
    });
    assert.equal(complementPatch.status, 200, "o complemento continua editando");
    const complementDelete = await requestJson(baseUrl, `/api/v1/financial-titles/${complementTitle}`, {
      method: "DELETE",
      headers: complement,
    });
    assert.equal(complementDelete.status, 403, "o complemento NÃO exclui");
  });
});

test("T-A4: só com as chaves de um lado, o outro lado devolve 403 direction_forbidden (e o espelho)", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    for (const side of [
      { keys: PAYABLE_KEYS, allowed: "payable", blocked: "receivable" },
      { keys: RECEIVABLE_KEYS, allowed: "receivable", blocked: "payable" },
    ] as const) {
      const headers = permissionHeaders(tenantA, "tenant_admin", side.keys);
      const blockedId = await createTitle(baseUrl, tenantA, side.blocked);
      const allowedId = await createTitle(baseUrl, tenantA, side.allowed);

      const post = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers,
        body: await titleBody(tenantA, side.blocked),
      });
      assert.equal(post.status, 403, `POST ${side.blocked}`);
      assert.equal(post.body.error.code, "FINANCIAL_TITLE_FORBIDDEN");
      assert.equal(post.body.error.reason, "direction_forbidden");

      const detail = await requestJson(baseUrl, `/api/v1/financial-titles/${blockedId}`, { headers });
      assert.equal(detail.status, 403, `GET ${side.blocked}`);
      assert.equal(detail.body.error.reason, "direction_forbidden");

      const patch = await requestJson(baseUrl, `/api/v1/financial-titles/${blockedId}`, {
        method: "PATCH",
        headers,
        body: { amount: 90 },
      });
      assert.equal(patch.status, 403, `PATCH ${side.blocked}`);
      assert.equal(patch.body.error.reason, "direction_forbidden");

      const cancel = await requestJson(baseUrl, `/api/v1/financial-titles/${blockedId}/status`, {
        method: "PATCH",
        headers,
        body: { status: "cancelled" },
      });
      assert.equal(cancel.status, 403, `PATCH status ${side.blocked}`);
      assert.equal(cancel.body.error.reason, "direction_forbidden");

      const remove = await requestJson(baseUrl, `/api/v1/financial-titles/${blockedId}`, { method: "DELETE", headers });
      assert.equal(remove.status, 403, `DELETE ${side.blocked}`);
      assert.equal(remove.body.error.reason, "direction_forbidden");

      const ownPost = await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers,
        body: await titleBody(tenantA, side.allowed),
      });
      assert.equal(ownPost.status, 201, `POST ${side.allowed}`);
      assert.equal((await requestJson(baseUrl, `/api/v1/financial-titles/${allowedId}`, { headers })).status, 200);
      assert.equal(
        (await requestJson(baseUrl, `/api/v1/financial-titles/${allowedId}`, { method: "PATCH", headers, body: { amount: 90 } })).status,
        200,
      );
      assert.equal(
        (await requestJson(baseUrl, `/api/v1/financial-titles/${allowedId}/status`, { method: "PATCH", headers, body: { status: "scheduled" } })).status,
        200,
      );
      assert.equal((await requestJson(baseUrl, `/api/v1/financial-titles/${allowedId}`, { method: "DELETE", headers })).status, 200);
    }
  });
});

test("T-A5: a lista de quem só tem um lado traz só aquele lado, nos itens E no total", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    await createTitle(baseUrl, tenantA, "receivable");
    await createTitle(baseUrl, tenantA, "payable");
    await createTitle(baseUrl, tenantA, "payable");

    for (const side of [
      { keys: ["financial_payables:read"] as const, direction: "payable", total: 2, other: "receivable" },
      { keys: ["financial_receivables:read"] as const, direction: "receivable", total: 1, other: "payable" },
    ] as const) {
      const headers = permissionHeaders(tenantA, "tenant_admin", side.keys);
      const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
      assert.equal(list.status, 200);
      assert.equal(list.body.pagination.total, side.total);
      assert.deepEqual([...new Set(list.body.items.map((item: { direction: string }) => item.direction))], [side.direction]);

      const first = list.body.items[0];
      const initials = side.direction === "receivable" ? "C. 0." : "F. 0.";
      assert.equal(first.partyName, initials);
      const path = `/api/v1/financial-titles/${first.id}`;
      const detail = await requestJson(baseUrl, path, { headers });
      assert.equal(detail.body.data.partyName, initials);
      const personal = permissionHeaders(tenantA, "tenant_admin", [...side.keys, "parties:read_personal"]);
      const full = await requestJson(baseUrl, path, { headers: personal });
      assert.equal(full.body.data.partyName, side.direction === "receivable" ? "Cliente 02a" : "Fornecedor 02a");

      const filtered = await requestJson(baseUrl, `/api/v1/financial-titles?direction=${side.direction}`, { headers });
      assert.equal(filtered.status, 200);
      assert.equal(filtered.body.pagination.total, side.total);

      const forbidden = await requestJson(baseUrl, `/api/v1/financial-titles?direction=${side.other}`, { headers });
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.body.error.reason, "direction_forbidden");
    }
  });
});

test("T-A7: título de outra organização devolve 404 ANTES do 403 de lado", async () => {
  await withTitleApi(async ({ baseUrl, tenantA, tenantB }) => {
    const receivableId = await createTitle(baseUrl, tenantA, "receivable");
    const headers = permissionHeaders(tenantB, "tenant_admin", PAYABLE_KEYS);

    for (const attempt of [
      { method: "GET", path: `/api/v1/financial-titles/${receivableId}` },
      { method: "PATCH", path: `/api/v1/financial-titles/${receivableId}`, body: { amount: 10 } },
      { method: "PATCH", path: `/api/v1/financial-titles/${receivableId}/status`, body: { status: "cancelled" } },
      { method: "DELETE", path: `/api/v1/financial-titles/${receivableId}` },
    ]) {
      const response = await requestJson(baseUrl, attempt.path, { method: attempt.method, headers, body: attempt.body });
      assert.equal(response.status, 404, `${attempt.method} cross-tenant`);
      assert.equal(response.body.error.reason, "title_not_found");
    }
  });
});

test("T-A9 (N-7 declarado): retirar o lançamento de frota segue com financial_titles:update; excluir direto exige a chave própria", async () => {
  const { createMemoryFinancialTitleService, resetFinancialTitleRuntimeForTests } = await import(
    "../src/modules/financial-titles/index.js"
  );
  resetFinancialTitleRuntimeForTests();
  const service = createMemoryFinancialTitleService();
  const tenantId = randomUUID();
  const actor = {
    tenantId,
    userId: randomUUID(),
    roles: ["finance" as const],
    permissions: ["financial_titles:read", "financial_titles:create", "financial_titles:update"] as Permission[],
  };
  const sourceId = randomUUID();
  const launched = await service.createForSource(actor, {
    direction: "payable",
    partyType: "supplier",
    partyName: "Posto Central",
    amount: 100,
    currency: "BRL",
    dueDate: new Date("2027-02-10T00:00:00.000Z"),
    sourceType: "fuel_log",
    sourceId,
  });

  await assert.rejects(
    () => service.delete(actor, launched.id),
    (error: unknown) => (error as { reason?: string }).reason === "permission_required" || (error as { statusCode?: number }).statusCode === 403,
  );

  const removed = await service.removeForSource(actor, "fuel_log", sourceId);
  assert.equal(removed.id, launched.id);
  assert.equal(removed.deletedAt instanceof Date, true);
  resetFinancialTitleRuntimeForTests();
});

// ---------- harness (molde de tests/financial-titles-routes.test.ts) ----------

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
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetFinancialTitleRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização M04 02a A", modules: ["dashboard", "finance"] });
  const tenantB = core.createTenant({ name: "Organização M04 02a B", modules: ["dashboard", "finance"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);

  try {
    await callback({ baseUrl: await getBaseUrl(server), tenantA, tenantB });
  } finally {
    await closeServer(server);
    resetFinancialTitleRuntimeForTests();
  }
}

async function titleBody(tenant: Tenant, direction: "receivable" | "payable") {
  return {
    account_id: await seedMemoryTitleAccount(tenant.id),
    direction,
    party_type: direction === "receivable" ? "customer" : "supplier",
    party_name: direction === "receivable" ? "Cliente 02a" : "Fornecedor 02a",
    amount: 100,
    due_date: "2026-03-10",
    issue_date: "2027-01-10",
  };
}

async function createTitle(baseUrl: string, tenant: Tenant, direction: "receivable" | "payable"): Promise<string> {
  const created = await requestJson(baseUrl, "/api/v1/financial-titles", {
    method: "POST",
    headers: roleHeaders(tenant, "finance"),
    body: await titleBody(tenant, direction),
  });
  assert.equal(created.status, 201, `criação do título falhou: ${JSON.stringify(created.body)}`);
  return created.body.data.id as string;
}

function roleHeaders(tenant: Tenant, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": role };
}

function permissionHeaders(tenant: Tenant, role: string, permissions: readonly Permission[]): Record<string, string> {
  return { ...roleHeaders(tenant, role), "x-permissions": permissions.join(",") };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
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
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

test("T-07A-02: API exclusiva do extrato exige ação e tela nos perfis Financeiro", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const account = await seedMemoryTitleAccount(tenantA.id);
    for (const role of ["finance", "legacy_finance"]) {
      const read = (permissions: readonly Permission[]) => requestJson(
        baseUrl, `/api/v1/financial-accounts/${account}/statement?from=2026-12-01&to=2026-12-31`,
        { headers: permissionHeaders(tenantA, role, permissions) },
      );
      assert.equal((await read(["financial_entries:read"])).body.error.reason, "screen_permission_required");
      assert.equal((await read(["screen:finance.statement"])).body.error.reason, "permission_required");
      assert.equal((await read(["financial_entries:read", "screen:finance.statement"])).status, 200);
    }
  });
});
