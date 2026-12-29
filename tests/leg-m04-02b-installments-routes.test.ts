import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

// B-LEG-M04-02b (§6.2, suíte de ROTAS em memória) — o endpoint de parcelas na forma real: rótulos e
// vínculo no corpo (T-B1), a quantidade e a chave obrigatória (T-B6), o replay e o conflito da chave
// contra duplicidade (T-B7, com a normalização de padrões da E1-2), o fechamento de N-1 no lançamento
// simples (T-B11), o DTO aditivo e os filtros novos (T-B16) e a prévia que não escreve nada (T-B17).
// O `x-user-id` é FIXO por suíte: a chave de idempotência é organização + ATOR + client_action_id.

const ACTOR_ID = randomUUID();

test("T-B1 (rota): 1.000,00 em 3 -> 01/03..03/03, mesmo documento, mesmo launchId, soma exata", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const created = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
      method: "POST",
      headers,
      body: installmentsBody({ account_id: await seedMemoryTitleAccount(tenantA.id), total_amount: "1000.00", document: "1001" }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.replayed, false);
    assert.equal(created.body.data.launch.installmentsCount, 3);
    assert.equal(created.body.data.launch.totalAmount, 1000);
    assert.equal(created.body.data.launch.direction, "receivable");
    assert.equal(created.body.data.launch.document, "1001", "documento comum das parcelas");

    const titles = created.body.data.titles;
    assert.equal(titles.length, 3);
    assert.deepEqual(
      titles.map((title: { installment: { label: string } }) => title.installment.label),
      ["01/03", "02/03", "03/03"],
    );
    assert.deepEqual(
      titles.map((title: { amount: number }) => title.amount),
      [333.33, 333.33, 333.34],
    );
    assert.deepEqual([...new Set(titles.map((title: { document: string }) => title.document))], ["1001"]);
    assert.deepEqual(
      [...new Set(titles.map((title: { installment: { launchId: string } }) => title.installment.launchId))],
      [created.body.data.launch.id],
    );
    assert.deepEqual(
      titles.map((title: { dueDate: string }) => title.dueDate.slice(0, 10)),
      ["2027-01-31", "2027-02-28", "2027-03-31"],
    );
    assert.equal(
      titles.reduce((sum: number, title: { amount: number }) => sum + Math.round(title.amount * 100), 0),
      100000,
      "Σ parcelas == total ao centavo",
    );

    // O filtro launch_id devolve exactly as parcelas do lançamento, em ordem.
    const byLaunch = await requestJson(baseUrl, `/api/v1/financial-titles?launch_id=${created.body.data.launch.id}`, { headers });
    assert.equal(byLaunch.status, 200);
    assert.equal(byLaunch.body.pagination.total, 3);
    assert.deepEqual(
      byLaunch.body.items.map((item: { installment: { number: number } }) => item.installment.number).sort(),
      [1, 2, 3],
      "a lista sai por created_at DESC; o que importa é o conjunto de parcelas do lançamento",
    );
  });
});

test("T-B6 (rota): N = 1 -> 01/01; N = 0, 100, 1,5 e vazio -> 400; sem client_action_id -> 400", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");

    const single = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
      method: "POST",
      headers,
      body: installmentsBody({ account_id: await seedMemoryTitleAccount(tenantA.id), total_amount: "250.00", installments: { count: 1, first_due_date: "2027-02-10" } }),
    });
    assert.equal(single.status, 201, JSON.stringify(single.body));
    assert.equal(single.body.data.titles.length, 1);
    assert.equal(single.body.data.titles[0].installment.label, "01/01");
    assert.equal(single.body.data.titles[0].amount, 250);

    for (const installments of [
      { count: 0, first_due_date: "2027-02-10" },
      { count: 100, first_due_date: "2027-02-10" },
      { count: 1.5, first_due_date: "2027-02-10" },
      { first_due_date: "2027-02-10" },
    ]) {
      const response = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
        method: "POST",
        headers,
        body: installmentsBody({ total_amount: "250.00", installments }),
      });
      assert.equal(response.status, 400, `count=${JSON.stringify(installments.count)}`);
      assert.equal(response.body.error.reason, "invalid_installments", `count=${JSON.stringify(installments.count)}`);
    }

    const { client_action_id: _omitted, ...withoutKey } = installmentsBody({});
    const missingKey = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
      method: "POST",
      headers,
      body: withoutKey,
    });
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.body.error.reason, "client_action_id_required");
  });
});

test("T-B7 (rota): mesma chave e mesmo pedido -> 200 replayed com os mesmos ids; pedido diferente -> 409", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const clientActionId = randomUUID();
    const body = installmentsBody({ account_id: await seedMemoryTitleAccount(tenantA.id), total_amount: "900.00", client_action_id: clientActionId, document: "777" });

    const first = await requestJson(baseUrl, "/api/v1/financial-titles/installments", { method: "POST", headers, body });
    assert.equal(first.status, 201, JSON.stringify(first.body));

    const replay = await requestJson(baseUrl, "/api/v1/financial-titles/installments", { method: "POST", headers, body });
    assert.equal(replay.status, 200, "repetição do mesmo pedido -> 200");
    assert.equal(replay.body.replayed, true);
    assert.equal(replay.body.data.launch.id, first.body.data.launch.id, "mesmo lançamento");
    assert.deepEqual(
      replay.body.data.titles.map((title: { id: string }) => title.id),
      first.body.data.titles.map((title: { id: string }) => title.id),
      "mesmos títulos, na mesma ordem",
    );
    assert.equal(replay.body.party, undefined, "party não volta no replay (o vínculo está no partyId)");

    const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(list.body.pagination.total, 3, "contagens iguais: 3 títulos, não 6");

    // E1-2 — um reenvio SEMANTICAMENTE igual, com o padrão omitido de um lado e explícito do outro,
    // devolve o MESMO lançamento (replay), nunca 409.
    const explicitInterval = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
      method: "POST",
      headers,
      body: { ...body, installments: { count: 3, first_due_date: "2027-01-31", interval_months: 1 } },
    });
    assert.equal(explicitInterval.status, 200, "interval_months explícito = omitido -> replay");
    assert.equal(explicitInterval.body.data.launch.id, first.body.data.launch.id);

    // Um centavo a mais com a MESMA chave -> conflito, e nada de novo é gravado.
    const conflict = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
      method: "POST",
      headers,
      body: { ...body, total_amount: "900.01" },
    });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.equal(conflict.body.error.code, "FINANCIAL_TITLE_CONFLICT");
    assert.equal(conflict.body.error.reason, "client_action_conflict");

    const after = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(after.body.pagination.total, 3, "o conflito não gravou nada");

  });
});

test("T-B11 (rota): POST /financial-titles com client_action_id repetido -> 1 título; sem a chave -> 2", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const clientActionId = randomUUID();
    const body = {
      direction: "payable",
      party_type: "supplier",
      party_name: "Fornecedor N-1",
      account_id: await seedMemoryTitleAccount(tenantA.id),
      amount: 100,
      due_date: "2027-03-10",
      issue_date: "2027-01-10",
      client_action_id: clientActionId,
    };

    const first = await requestJson(baseUrl, "/api/v1/financial-titles", { method: "POST", headers, body });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const second = await requestJson(baseUrl, "/api/v1/financial-titles", { method: "POST", headers, body });
    assert.equal(second.status, 200, "repetição com a mesma chave -> 200 replayed");
    assert.equal(second.body.data.id, first.body.data.id, "o MESMO título volta");
    assert.deepEqual(Object.keys(second.body), Object.keys(first.body), "corpo igual ao do 201, sem campo novo");
    assert.equal(second.body.data.installment.label, "01/01", "o título simples nasce como parcela 1/1");
    assert.equal(second.body.data.installment.total, 1);

    const withKey = await requestJson(baseUrl, "/api/v1/financial-titles?direction=payable", { headers });
    assert.equal(withKey.body.pagination.total, 1, "N-1 fechado: 1 título só");

    // SEM a chave, o comportamento de hoje fica intacto: 2 chamadas -> 2 títulos.
    const { client_action_id: _ignored, ...keyless } = body;
    await requestJson(baseUrl, "/api/v1/financial-titles", { method: "POST", headers, body: keyless });
    await requestJson(baseUrl, "/api/v1/financial-titles", { method: "POST", headers, body: keyless });
    const withoutKey = await requestJson(baseUrl, "/api/v1/financial-titles?direction=payable", { headers });
    assert.equal(withoutKey.body.pagination.total, 3, "sem chave, 2 chamadas criam 2 títulos (1 + 2)");
    const keylessItems = withoutKey.body.items.filter((item: { installment: unknown }) => item.installment === null);
    assert.equal(keylessItems.length, 2, "os títulos sem chave nascem sem parcela");
  });
});

test("T-B16 (rota): DTO aditivo em lista e detalhe, sem tenant_id, e os três filtros novos", async () => {
  const [{ getMemoryFinancialCategoryRepositoryForTests }, { getMemoryDocumentTypeRepositoryForTests }] = await Promise.all([
    import("../src/modules/registry/financial-classifications/index.js"),
    import("../src/modules/document-types/document-types.service.js"),
  ]);

  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const origin = await getMemoryFinancialCategoryRepositoryForTests().create({
      tenantId: tenantA.id,
      kind: "ORIGEM",
      name: "Origem da organização",
    });
    const form = await getMemoryDocumentTypeRepositoryForTests().create({
      tenantId: tenantA.id,
      name: "Boleto",
      shortName: "BOL",
      paymentMethod: "boleto",
    });

    const created = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
      method: "POST",
      headers,
      body: installmentsBody({
        account_id: await seedMemoryTitleAccount(tenantA.id),
        total_amount: "300.00",
        origin_category_id: origin.id,
        document_type_id: form.id,
        installments: { count: 2, first_due_date: "2027-02-10" },
      }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const titleId = created.body.data.titles[0].id as string;
    const launchId = created.body.data.launch.id as string;

    const detail = await requestJson(baseUrl, `/api/v1/financial-titles/${titleId}`, { headers });
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.data.installment, { launchId, number: 1, total: 2, label: "01/02" });
    assert.equal(detail.body.data.originCategoryId, origin.id);
    assert.equal(detail.body.data.documentTypeId, form.id);
    assert.equal("tenant_id" in detail.body.data, false, "nunca expõe tenant_id");
    assert.equal("tenantId" in detail.body.data, false, "nunca expõe tenantId");

    const list = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(list.status, 200);
    for (const item of list.body.items) {
      assert.equal("tenant_id" in item, false, "lista sem tenant_id");
      assert.notEqual(item.installment, undefined, "lista traz installment");
      assert.notEqual(item.originCategoryId, undefined, "lista traz originCategoryId");
      assert.notEqual(item.documentTypeId, undefined, "lista traz documentTypeId");
    }
    assert.deepEqual(
      list.body.items.map((item: { installment: { number: number } }) => item.installment.number).sort(),
      [1, 2],
    );

    for (const [query, expected] of [
      [`launch_id=${launchId}`, 2],
      [`origin_category_id=${origin.id}`, 2],
      [`document_type_id=${form.id}`, 2],
      [`launch_id=${randomUUID()}`, 0],
      [`origin_category_id=${randomUUID()}`, 0],
      [`document_type_id=${randomUUID()}`, 0],
    ] as const) {
      const filtered = await requestJson(baseUrl, `/api/v1/financial-titles?${query}`, { headers });
      assert.equal(filtered.status, 200, query);
      assert.equal(filtered.body.pagination.total, expected, `filtro ${query}`);
    }
  });
});

test("T-B17 (rota): a prévia devolve a MESMA grade do lançamento e não cria linha", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");
    const input = {
      direction: "payable",
      party_type: "supplier",
      party_name: "Fornecedor prévia",
      total_amount: "1000.00",
      installments: { count: 3, first_due_date: "2027-01-31" },
    };

    const before = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(before.body.pagination.total, 0);

    const preview = await requestJson(baseUrl, "/api/v1/financial-titles/installments/preview", {
      method: "POST",
      headers,
      body: input,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.data.totalAmount, 1000);
    assert.deepEqual(
      preview.body.data.installments.map((row: { label: string }) => row.label),
      ["01/03", "02/03", "03/03"],
    );
    assert.deepEqual(
      preview.body.data.installments.map((row: { amount: number }) => row.amount),
      [333.33, 333.33, 333.34],
    );
    assert.deepEqual(
      preview.body.data.installments.map((row: { dueDate: string }) => row.dueDate.slice(0, 10)),
      ["2027-01-31", "2027-02-28", "2027-03-31"],
    );

    const afterPreview = await requestJson(baseUrl, "/api/v1/financial-titles", { headers });
    assert.equal(afterPreview.body.pagination.total, 0, "a prévia não escreve nada");

    const launched = await requestJson(baseUrl, "/api/v1/financial-titles/installments", {
      method: "POST",
      headers,
      body: { ...input, account_id: await seedMemoryTitleAccount(tenantA.id), document: "3003", issue_date: "2027-01-10", client_action_id: randomUUID() },
    });
    assert.equal(launched.status, 201);
    assert.deepEqual(
      launched.body.data.titles.map((title: { amount: number; dueDate: string; installment: { label: string } }) => [
        title.installment.label,
        title.amount,
        title.dueDate.slice(0, 10),
      ]),
      preview.body.data.installments.map((row: { label: string; amount: number; dueDate: string }) => [
        row.label,
        row.amount,
        row.dueDate.slice(0, 10),
      ]),
      "a grade lançada é idêntica à prévia para a mesma entrada (os títulos saem em ordem de parcela)",
    );

    // A prévia cobra a mesma validação de dinheiro e não depende do mês estar aberto.
    const mismatch = await requestJson(baseUrl, "/api/v1/financial-titles/installments/preview", {
      method: "POST",
      headers,
      body: { ...input, total_amount: "100.00", installments: [{ due_date: "2027-02-10", amount: "99.99" }] },
    });
    assert.equal(mismatch.status, 422);
    assert.equal(mismatch.body.error.reason, "installment_sum_mismatch");
  });
});

test("T-B14 (rota): next-document sugere o maior documento numérico + 1 por organização e direção", async () => {
  await withTitleApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");

    const empty = await requestJson(baseUrl, "/api/v1/financial-titles/next-document?direction=receivable", { headers });
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.equal(empty.body.data.suggestion, "1", "sem nenhum título -> 1");

    for (const document of ["12", "1234", "NF-9999", "0007"]) {
      await requestJson(baseUrl, "/api/v1/financial-titles", {
        method: "POST",
        headers,
        body: {
          account_id: await seedMemoryTitleAccount(tenantA.id),
          direction: "receivable",
          party_type: "customer",
          party_name: "Cliente documento",
          amount: 10,
          due_date: "2027-03-10",
          issue_date: "2027-01-10",
          document,
        },
      });
    }
    await requestJson(baseUrl, "/api/v1/financial-titles", {
      method: "POST",
      headers,
      body: {
        account_id: await seedMemoryTitleAccount(tenantA.id),
        direction: "payable",
        party_type: "supplier",
        party_name: "Fornecedor documento",
        amount: 10,
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
        document: "8888",
      },
    });

    const receivable = await requestJson(baseUrl, "/api/v1/financial-titles/next-document?direction=receivable", { headers });
    assert.equal(receivable.body.data.suggestion, "1235", "ignora NF-9999 e 0007, pega 1234 + 1");
    const payable = await requestJson(baseUrl, "/api/v1/financial-titles/next-document?direction=payable", { headers });
    assert.equal(payable.body.data.suggestion, "8889", "por direção");

    // Exclusão lógica sai da sugestão.
    const list = await requestJson(baseUrl, "/api/v1/financial-titles?direction=receivable", { headers });
    const biggest = list.body.items.find((item: { document: string | null }) => item.document === "1234");
    await requestJson(baseUrl, `/api/v1/financial-titles/${biggest.id}`, { method: "DELETE", headers });
    const afterDelete = await requestJson(baseUrl, "/api/v1/financial-titles/next-document?direction=receivable", { headers });
    assert.equal(afterDelete.body.data.suggestion, "13", "excluídos não contam");

    const forbidden = await requestJson(baseUrl, "/api/v1/financial-titles/next-document?direction=payable", {
      headers: permissionHeaders(tenantA, ["financial_receivables:read", "financial_receivables:create"]),
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error.reason, "direction_forbidden");
  });
});

// ---------- harness (molde de tests/leg-m04-02a-title-access-routes.test.ts) ----------

type TitleApiContext = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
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
  const tenantA = core.createTenant({ name: "Organização M04 02b A", modules: ["dashboard", "finance"] });
  core.createTenant({ name: "Organização M04 02b B", modules: ["dashboard", "finance"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);

  try {
    await callback({ baseUrl: await getBaseUrl(server), tenantA });
  } finally {
    await closeServer(server);
    resetFinancialTitleRuntimeForTests();
    classifications.getMemoryFinancialCategoryRepositoryForTests().reset?.();
    documentTypes.getMemoryDocumentTypeRepositoryForTests().reset?.();
  }
}

function installmentsBody(overrides: Record<string, unknown> = {}) {
  return {
    direction: "receivable",
    party_type: "customer",
    party_name: "Cliente parcelado",
    issue_date: "2027-01-10",
    total_amount: "600.00",
    installments: { count: 3, first_due_date: "2027-01-31" },
    client_action_id: randomUUID(),
    ...overrides,
  };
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