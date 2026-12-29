import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M04-07 07e — GET /work-orders?billing_status=not_invoiced: OS CONCLUÍDA e sem título de
// faturamento VÁLIDO (título cancelado não conta como faturado; parcialmente pago CONTA — não se
// confunde parcial com "sem faturar"). Campo `billingStatus` na lista e no detalhe só para quem tem
// `work_order_financials:read` (a leitura da tela irmã, /work-orders/:id/financial-items); sem a
// permissão o filtro responde 403 e a chave não aparece. `billingTotals` = contagem + Σ dos itens
// FATURÁVEIS (ativos E não faturados — work-order-financial.repository.ts:14) do MESMO recorte da
// lista (organização, pátios do usuário e demais filtros), agrupado por moeda.

test("filtro not_invoiced: só concluída sem título válido; cancelado volta, faturada e em andamento não", async () => {
  await withBillingApi(async ({ baseUrl, seed, createWorkOrder, seedReceivableTitle }) => {
    const w1 = await createWorkOrder(seed.tenantA, seed.managerA, "concluída limpa");
    const w2 = await createWorkOrder(seed.tenantA, seed.managerA, "concluída faturada");
    const w3 = await createWorkOrder(seed.tenantA, seed.managerA, "em andamento", undefined, "in_progress");
    const w4 = await createWorkOrder(seed.tenantA, seed.managerA, "concluída com título cancelado");
    await seedReceivableTitle(seed.tenantA.id, w2, "open");
    await seedReceivableTitle(seed.tenantA.id, w4, "cancelled");

    const list = await requestJson(baseUrl, "/api/v1/work-orders?billing_status=not_invoiced", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(list.status, 200);
    const ids = list.body.items.map((item: { id: string }) => item.id).sort();
    assert.deepEqual(ids, [w1, w4].sort());
    assert.equal(list.body.pagination.total, 2);
    // O campo vem em cada item da lista filtrada.
    for (const item of list.body.items) assert.equal(item.billingStatus, "not_invoiced");
    // w3 (in_progress) nunca entra, mesmo sem título: o filtro exige concluída.
    assert.ok(!ids.includes(w3));
  });
});

test("campo billingStatus na lista sem filtro e no detalhe: faturada, não faturada e título cancelado", async () => {
  await withBillingApi(async ({ baseUrl, seed, createWorkOrder, seedReceivableTitle }) => {
    const w1 = await createWorkOrder(seed.tenantA, seed.managerA, "limpa");
    const w2 = await createWorkOrder(seed.tenantA, seed.managerA, "faturada");
    const w4 = await createWorkOrder(seed.tenantA, seed.managerA, "título cancelado");
    await seedReceivableTitle(seed.tenantA.id, w2, "open");
    // Parcialmente pago é título VÁLIDO: a OS está faturada (mandato: não confundir parcial com faturada).
    await seedReceivableTitle(seed.tenantA.id, w4, "partially_paid");
    const w5 = await createWorkOrder(seed.tenantA, seed.managerA, "cancelada de vez");
    await seedReceivableTitle(seed.tenantA.id, w5, "cancelled");

    const list = await requestJson(baseUrl, "/api/v1/work-orders", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(list.status, 200);
    const byId = new Map(list.body.items.map((item: { id: string; billingStatus?: string }) => [item.id, item.billingStatus]));
    assert.equal(byId.get(w1), "not_invoiced");
    assert.equal(byId.get(w2), "invoiced");
    assert.equal(byId.get(w4), "invoiced", "título parcialmente pago conta como faturada");
    assert.equal(byId.get(w5), "not_invoiced", "título cancelado não conta como faturado");

    const detail = await requestJson(baseUrl, `/api/v1/work-orders/${w2}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.billingStatus, "invoiced");
    const detailW5 = await requestJson(baseUrl, `/api/v1/work-orders/${w5}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(detailW5.body.data.billingStatus, "not_invoiced");
  });
});

test("billingTotals: contagem e soma do MESMO filtro (itens faturáveis; carimbado e deletado ficam fora)", async () => {
  await withBillingApi(async ({ baseUrl, seed, createWorkOrder, seedReceivableTitle, addFinancialItem, markItemInvoiced, deleteItem }) => {
    const w1 = await createWorkOrder(seed.tenantA, seed.managerA, "com itens");
    await addFinancialItem(baseUrl, seed, w1, 150.5);
    await addFinancialItem(baseUrl, seed, w1, 49.5);
    // Item carimbado (faturado) e item deletado NÃO entram na soma — a soma é do que AINDA se faturaria.
    const stamped = await addFinancialItem(baseUrl, seed, w1, 999);
    await markItemInvoiced(seed.tenantA.id, w1, stamped);
    const deleted = await addFinancialItem(baseUrl, seed, w1, 888);
    await deleteItem(seed.tenantA.id, w1, deleted);

    const w4 = await createWorkOrder(seed.tenantA, seed.managerA, "cancelado com item");
    await addFinancialItem(baseUrl, seed, w4, 30);
    await seedReceivableTitle(seed.tenantA.id, w4, "cancelled");

    const w2 = await createWorkOrder(seed.tenantA, seed.managerA, "faturada com item caro");
    await addFinancialItem(baseUrl, seed, w2, 5000);
    await seedReceivableTitle(seed.tenantA.id, w2, "open");

    // limit=1: a página tem 1 OS, mas o total cobre o recorte INTEIRO (soma e contagem no servidor).
    const list = await requestJson(baseUrl, "/api/v1/work-orders?billing_status=not_invoiced&limit=1", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(list.status, 200);
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.pagination.total, 2);
    assert.deepEqual(list.body.billingTotals, {
      count: 2,
      byCurrency: [{ currency: "BRL", amount: 230 }],
    });
  });
});

test("portão: sem work_order_financials:read o filtro é 403 e o campo não aparece (lista e detalhe)", async () => {
  await withBillingApi(async ({ baseUrl, seed, createWorkOrder, workOrders }) => {
    const w1 = await createWorkOrder(seed.tenantA, seed.managerA, "alvo");
    // Ator sintético: tem a leitura da OS (rota passa) mas NÃO a leitura financeira da tela irmã.
    const semFinanceiro = {
      tenantId: seed.tenantA.id,
      userId: seed.viewerA.id,
      roles: ["viewer"] as never,
      permissions: ["work_orders:read"] as never,
    };

    await assert.rejects(
      workOrders.list(semFinanceiro, { billing_status: "not_invoiced" }),
      (error: { statusCode?: number; reason?: string }) => {
        assert.equal(error.statusCode, 403);
        assert.equal(error.reason, "billing_filter_requires_financial_read");
        return true;
      },
    );
    // Sem o filtro, a lista responde — mas o mapa de billingStatus não é produzido (a chave some do DTO).
    const semFiltro = await workOrders.list(semFinanceiro, {});
    assert.ok(semFiltro.items.some((item: { id: string }) => item.id === w1));
    assert.equal(await workOrders.describeBillingStatusForList(semFinanceiro, semFiltro.items), undefined);
    assert.equal(
      await workOrders.describeBillingStatus(semFinanceiro, semFiltro.items[0] as never),
      undefined,
    );

    // Valor inválido do filtro → 400 (mesmo para quem tem a permissão).
    const invalido = await requestJson(baseUrl, "/api/v1/work-orders?billing_status=invoiced", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(invalido.status, 400);
    assert.equal(invalido.body.error.reason, "invalid_billing_status");
  });
});

test("isolamento: OS e títulos de outra organização não vazam na lista nem no total", async () => {
  await withBillingApi(async ({ baseUrl, seed, createWorkOrder, seedReceivableTitle, addFinancialItem }) => {
    const wA = await createWorkOrder(seed.tenantA, seed.managerA, "A concluída");
    await addFinancialItem(baseUrl, seed, wA, 100);
    const wB = await createWorkOrder(seed.tenantB, seed.managerB, "B concluída");
    await seedReceivableTitle(seed.tenantB.id, wB, "open");
    // Título da organização B apontando para a OS da A não pode existir nem contar: id de OS da A com tenant B.
    const wB2 = await createWorkOrder(seed.tenantB, seed.managerB, "B2 concluída limpa");

    const listA = await requestJson(baseUrl, "/api/v1/work-orders?billing_status=not_invoiced", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(listA.status, 200);
    assert.deepEqual(listA.body.items.map((item: { id: string }) => item.id), [wA]);
    assert.deepEqual(listA.body.billingTotals, { count: 1, byCurrency: [{ currency: "BRL", amount: 100 }] });

    const listB = await requestJson(baseUrl, "/api/v1/work-orders?billing_status=not_invoiced", {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    assert.deepEqual(listB.body.items.map((item: { id: string }) => item.id), [wB2]);
    assert.ok(!listB.body.items.some((item: { id: string }) => item.id === wA));
  });
});

test("o total herda os DEMAIS filtros da lista (search): soma e contagem do mesmo recorte", async () => {
  await withBillingApi(async ({ baseUrl, seed, createWorkOrder, addFinancialItem }) => {
    const w1 = await createWorkOrder(seed.tenantA, seed.managerA, `Alpha ${randomUUID()}`);
    const w2 = await createWorkOrder(seed.tenantA, seed.managerA, `Beta ${randomUUID()}`);
    await addFinancialItem(baseUrl, seed, w1, 10);
    await addFinancialItem(baseUrl, seed, w2, 90);
    const search = (await requestJson(baseUrl, `/api/v1/work-orders/${w1}`, { headers: authHeaders(seed.tenantA, seed.managerA, "manager") })).body.data.title as string;

    const list = await requestJson(baseUrl, `/api/v1/work-orders?billing_status=not_invoiced&search=${encodeURIComponent(search.split(" ")[0])}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.items.map((item: { id: string }) => item.id), [w1]);
    // O total é do recorte inteiro (search ∩ billing_status), não da página nem da organização toda.
    assert.deepEqual(list.body.billingTotals, { count: 1, byCurrency: [{ currency: "BRL", amount: 10 }] });
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Arnês (molde de tests/work-order-financials-routes.test.ts): app em memória, mesmos singletons.

type BillingApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly createWorkOrder: (tenant: Tenant, user: User, title: string, yardId?: string, status?: string) => Promise<string>;
  readonly seedReceivableTitle: (tenantId: string, workOrderId: string, status: string) => Promise<string>;
  readonly addFinancialItem: (baseUrl: string, seed: SeedData, workOrderId: string, unitAmount: number) => Promise<string>;
  readonly markItemInvoiced: (tenantId: string, workOrderId: string, itemId: string) => Promise<void>;
  readonly deleteItem: (tenantId: string, workOrderId: string, itemId: string) => Promise<void>;
  readonly workOrders: import("../src/modules/work-orders/work-order.service.js").WorkOrderService;
};

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly viewerA: User;
};

async function withBillingApi(callback: (context: BillingApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetWorkOrderFinancialRuntimeForTests, getMemoryWorkOrderFinancialRepositoryForTests },
    { resetWorkOrderRuntimeForTests, getMemoryWorkOrderRepositoryForTests, createMemoryWorkOrderService },
    { getMemoryFinancialTitleRepositoryForTests, resetFinancialTitleRuntimeForTests },
    { resetTariffRuntimeForTests },
    { resetPriceTableRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/work-order-financials/index.js"),
    import("../src/modules/work-orders/work-order.service.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  const resetAll = () => {
    resetPriceTableRuntimeForTests();
    resetTariffRuntimeForTests();
    resetWorkOrderRuntimeForTests();
    resetWorkOrderFinancialRuntimeForTests();
    resetFinancialTitleRuntimeForTests();
  };
  resetAll();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  const workOrderRepo = getMemoryWorkOrderRepositoryForTests();
  const itemRepo = getMemoryWorkOrderFinancialRepositoryForTests();
  const titleRepo = getMemoryFinancialTitleRepositoryForTests();
  const workOrders = createMemoryWorkOrderService();

  // A OS nasce concluída pelo repositório (a caminhada de status não é o que este arquivo mede;
  // molde de tests/b-aprov-duraveis-memory.test.ts, que também prepara a situação direto no armazém).
  const createWorkOrder = async (tenant: Tenant, user: User, title: string, yardId?: string, status = "completed"): Promise<string> => {
    const created = await requestJson(baseUrl, "/api/v1/work-orders", {
      method: "POST",
      headers: authHeaders(tenant, user, "manager"),
      body: { service_details: { is_vehicle: false }, title, ...(yardId ? { yard_id: yardId } : {}) },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.id as string;
    const row = workOrderRepo.liveWorkOrder(tenant.id, id);
    assert.ok(row);
    (row as { status: string }).status = status;
    return id;
  };

  const seedReceivableTitle = async (tenantId: string, workOrderId: string, status: string): Promise<string> => {
    const now = new Date();
    const title = await titleRepo.create({
      tenantId,
      direction: "receivable",
      partyType: "customer",
      partyName: "Cliente do teste",
      amount: 100,
      currency: "BRL",
      issueDate: now,
      dueDate: now,
      status,
      competencia: "2026-12",
      workOrderId,
    });
    return title.id;
  };

  const addFinancialItem = async (_baseUrl: string, seedLocal: SeedData, workOrderId: string, unitAmount: number): Promise<string> => {
    const created = await requestJson(_baseUrl, `/api/v1/work-orders/${workOrderId}/financial-items`, {
      method: "POST",
      headers: authHeaders(seedLocal.tenantA, seedLocal.managerA, "manager"),
      body: { source: "manual", description: `Item ${unitAmount}`, unit_amount: unitAmount },
    });
    if (created.status !== 201) {
      // OS da organização B: cria com o gestor B.
      const retry = await requestJson(_baseUrl, `/api/v1/work-orders/${workOrderId}/financial-items`, {
        method: "POST",
        headers: authHeaders(seedLocal.tenantB, seedLocal.managerB, "manager"),
        body: { source: "manual", description: `Item ${unitAmount}`, unit_amount: unitAmount },
      });
      assert.equal(retry.status, 201, JSON.stringify(retry.body));
      return retry.body.data.id as string;
    }
    return created.body.data.id as string;
  };

  const markItemInvoiced = async (tenantId: string, workOrderId: string, itemId: string): Promise<void> => {
    const count = await itemRepo.markInvoiced({
      tenantId,
      workOrderId,
      itemIds: [itemId],
      titleId: randomUUID(),
      invoicedAt: new Date(),
      updatedBy: randomUUID(),
    });
    assert.equal(count, 1);
  };

  const deleteItem = async (tenantId: string, workOrderId: string, itemId: string): Promise<void> => {
    assert.ok(await itemRepo.softDelete(tenantId, workOrderId, itemId));
  };

  try {
    await callback({ baseUrl, seed, createWorkOrder, seedReceivableTitle, addFinancialItem, markItemInvoiced, deleteItem, workOrders });
  } finally {
    await closeServer(server);
    resetAll();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Billing A", modules: ["dashboard", "work_orders"] });
  const tenantB = service.createTenant({ name: "Tenant Billing B", modules: ["dashboard", "work_orders"] });
  const managerA = service.createUser({ tenantId: tenantA.id, name: "Manager A", email: "billing-manager-a@example.com", roles: ["manager"] });
  const managerB = service.createUser({ tenantId: tenantB.id, name: "Manager B", email: "billing-manager-b@example.com", roles: ["manager"] });
  const viewerA = service.createUser({ tenantId: tenantA.id, name: "Viewer A", email: "billing-viewer-a@example.com", roles: ["viewer"] });
  return { tenantA, tenantB, managerA, managerB, viewerA };
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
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
