import { completeQuoteFields } from "./helpers/service-quote-complete.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { exigenciasDoServico } from "./helpers/service-requirements.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../src/modules/service-catalog/service-catalog.service.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

test("POST /service-quotes congela o preço da Tarifa publicada e retorna 201 (DTO completo)", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedTariff, seedServiceCatalog }) => {
    const serviceCatalogId = await seedServiceCatalog(seed.tenantA.id, true);
    await seedTariff(seed.tenantA.id, { serviceCatalogId, unitPrice: 175.5 });
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: serviceCatalogId, quantity: 2 },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.frozenUnitPrice, 175.5);
    assert.equal(created.body.data.frozenTotal, 351);
    assert.equal(created.body.data.frozenCurrency, "BRL");
    assert.equal(created.body.data.priceSource, "tariff");
    assert.equal(created.body.data.status, "draft");
    assert.equal(created.body.data.tenantId, undefined);
    assert.ok(created.body.data.id);
  });
});

test("o operador faz o orçamento de ponta a ponta sem abrir o cadastro nem as tarifas", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedTariff, seedServiceCatalog }) => {
    const headers = authHeaders(seed.tenantA, seed.operatorA, "operator");
    const call = (path: string, method = "GET", body?: unknown) => requestJson(baseUrl, `/api/v1${path}`, { method, headers, body });
    const serviceId = await seedServiceCatalog(seed.tenantA.id, true);
    await seedTariff(seed.tenantA.id, { serviceCatalogId: serviceId, unitPrice: 175.5 });
    assert.equal((await call("/service-catalog")).status, 403);

    const options = await call("/work-orders/options/services");
    assert.deepEqual([options.status, options.body.items.map((item: { id: string }) => item.id)], [200, [serviceId]]);
    for (const path of ["/customers", "/work-orders", "/work-orders/options/yards", "/service-quotes"]) assert.equal((await call(path)).status, 200, path);

    const created = await call("/service-quotes", "POST", { ...completeQuoteFields(), service_catalog_id: options.body.items[0].id });
    assert.deepEqual([created.status, created.body.data.frozenUnitPrice], [201, 175.5]);
    const { id, version } = created.body.data;
    const updated = await call(`/service-quotes/${id}`, "PATCH", { vehicle_color: "Preta", expected_version: version });
    assert.equal(updated.status, 200);
    const approved = await call(`/service-quotes/${id}/approve`, "POST", { expected_version: updated.body.data.version });
    assert.ok(approved.status < 300 && approved.body.data.workOrderId, JSON.stringify(approved));
  });
});

test("GET /service-quotes lista com DTO completo (moeda + links) e pagina", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedTariff, seedServiceCatalog }) => {
    const serviceCatalogId = await seedServiceCatalog(seed.tenantA.id, true);
    await seedTariff(seed.tenantA.id, { serviceCatalogId, unitPrice: 10 });
    await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: serviceCatalogId },
    });
    const list = await requestJson(baseUrl, "/api/v1/service-quotes", {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(list.status, 200);
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].frozenCurrency, "BRL");
    assert.equal(list.body.items[0].priceSource, "tariff");
    assert.equal(list.body.pagination.total, 1);
  });
});

test("POST source=manual congela unit_price informado (201)", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 88, quantity: 3 },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.frozenUnitPrice, 88);
    assert.equal(created.body.data.frozenTotal, 264);
    assert.equal(created.body.data.sourceTariffId, null);
  });
});

test("POST sem tarifa aplicável (source=tariff) → 422 tariff_not_found_for_service", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const res = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true) },
    });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.reason, "tariff_not_found_for_service");
  });
});

test("POST quantity=0 → 400 invalid_quantity", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const res = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10, quantity: 0 },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.reason, "invalid_quantity");
  });
});

test("POST duplicado (mesma work_order + service ativo) → 409; void libera re-orçar", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedTariff, seedServiceCatalog }) => {
    const serviceCatalogId = await seedServiceCatalog(seed.tenantA.id, true);
    const workOrderId = randomUUID();
    await seedTariff(seed.tenantA.id, { serviceCatalogId, unitPrice: 10 });
    const first = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), work_order_id: workOrderId, service_catalog_id: serviceCatalogId },
    });
    const dup = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), work_order_id: workOrderId, service_catalog_id: serviceCatalogId },
    });
    assert.equal(first.status, 201);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.reason, "duplicate_quote_for_service");

    await requestJson(baseUrl, `/api/v1/service-quotes/${first.body.data.id}/status`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { status: "void" },
    });
    const reQuote = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), work_order_id: workOrderId, service_catalog_id: serviceCatalogId },
    });
    assert.equal(reQuote.status, 201);
  });
});

test("POST /:id/approve muda draft→approved; depois PATCH quantidade → 422 quote_not_editable", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id), price_source: "manual", unit_price: 10 },
    });
    const approved = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/approve`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { expected_version: created.body.data.version },
    });
    const edit = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { quantity: 5 },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.status, "approved");
    assert.equal(edit.status, 422);
    assert.equal(edit.body.error.reason, "quote_not_editable");
  });
});

test("PATCH /:id/status transição inválida (approved→draft) → 422 decision_route_required", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id), price_source: "manual", unit_price: 10 },
    });
    await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/approve`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { expected_version: created.body.data.version },
    });
    const invalid = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/status`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { status: "draft" },
    });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.error.reason, "decision_route_required");
  });
});

test("[isolamento] GET /service-quotes/:id de outra organização → 404", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10 },
    });
    const cross = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    assert.equal(cross.status, 404);
    assert.equal(cross.body.error.reason, "not_found");
  });
});

test("[isolamento] a lista da organização B nunca contém itens da A", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10 },
    });
    const listB = await requestJson(baseUrl, "/api/v1/service-quotes", {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.pagination.total, 0);
  });
});

test("[RBAC] POST sem service_quotes:create (viewer) → 403; sem headers → 403", async () => {
  await withQuoteApi(async ({ baseUrl, seed }) => {
    const asViewer = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { ...completeQuoteFields(), service_catalog_id: randomUUID(), price_source: "manual", unit_price: 10 },
    });
    const anon = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      body: { service_catalog_id: randomUUID(), price_source: "manual", unit_price: 10 },
    });
    assert.equal(asViewer.status, 403);
    assert.equal(anon.status, 403);
  });
});

test("[RBAC] viewer LÊ a lista (service_quotes:read) → 200", async () => {
  await withQuoteApi(async ({ baseUrl, seed }) => {
    const read = await requestJson(baseUrl, "/api/v1/service-quotes", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });
    assert.equal(read.status, 200);
  });
});

test("[RBAC] operator CRIA orçamento (service_quotes:create) → 201", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 20 },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.frozenUnitPrice, 20);
  });
});

test("[isolamento] POST forjando tenant_id no corpo é ignorado; registro pertence ao claim", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10, tenant_id: seed.tenantB.id, tenantId: seed.tenantB.id },
    });
    const fromForged = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, seed.managerB, "manager"),
    });
    assert.equal(created.status, 201);
    assert.equal(fromForged.status, 404);
  });
});

// ---------- Ω3F-4b: approve → cria OS + share ----------

test("T-78 aprovação completa a placa da OS de veículo no próprio pedido", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
    const serviceCatalogId = await seedServiceCatalog(seed.tenantA.id, true);
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST", headers,
      body: { ...completeQuoteFields(), service_catalog_id: serviceCatalogId,
        price_source: "manual", unit_price: 120 },
    });
    assert.equal(created.status, 201);
    const { getMemoryServiceQuoteRepositoryForTests } = await import("../src/modules/service-quotes/service-quote.service.js");
    const legacy = await getMemoryServiceQuoteRepositoryForTests().update({
      tenantId: seed.tenantA.id, serviceQuoteId: created.body.data.id,
      expectedStatus: "draft", expectedVersion: created.body.data.version,
      fields: { vehiclePlate: undefined },
    });
    assert.ok(legacy);
    const approved = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/approve`, {
      method: "POST", headers, body: { expected_version: legacy.version, plate: "abc-1d23" },
    });
    assert.equal(approved.status, 200);
    const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
    const order = await getMemoryWorkOrderRepositoryForTests().findById(seed.tenantA.id, approved.body.data.workOrderId);
    assert.equal(order?.serviceDetails?.plate, "ABC1D23");
    assert.equal(order?.serviceDetails?.is_vehicle, true);
  });
});

test("POST /:id/approve (manager) cria OS: 200 com workOrderId+createdWorkOrderId e status approved; replay → 409", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const serviceCatalogId = await seedServiceCatalog(seed.tenantA.id);
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: serviceCatalogId, price_source: "manual", unit_price: 120 },
    });
    assert.equal(created.status, 201);

    const approved = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/approve`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { expected_version: created.body.data.version },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.status, "approved");
    assert.ok(approved.body.data.workOrderId);
    assert.equal(approved.body.data.createdWorkOrderId, approved.body.data.workOrderId);

    const replay = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/approve`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { expected_version: created.body.data.version },
    });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.error.reason, "quote_already_approved");
    // B-O6R-09 (emenda 1.1, EM1-02) — o corpo do erro leva o id da OS já criada.
    assert.equal(replay.body.error.details?.workOrderId, approved.body.data.workOrderId);
  });
});

test("[RBAC] POST /:id/approve sem service_quotes:approve (viewer) → 403; sem headers → 403", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10 },
    });
    const asViewer = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/approve`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: {},
    });
    const anon = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/approve`, {
      method: "POST",
      body: {},
    });
    assert.equal(asViewer.status, 403);
    assert.equal(anon.status, 403);
  });
});

test("POST /:id/share (manager) devolve shareToken+sharePath; token NÃO aparece no GET /:id", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10 },
    });
    const shared = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/share`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: {},
    });
    assert.equal(shared.status, 200);
    assert.ok(shared.body.data.shareToken);
    assert.equal(shared.body.data.sharePath, `/orcamentos/compartilhado/${shared.body.data.shareToken}`);

    // 2ª chamada reusa o mesmo token (idempotente).
    const again = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/share`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: {},
    });
    assert.equal(again.body.data.shareToken, shared.body.data.shareToken);

    // §2.8 — o token nunca vaza no DTO normal.
    const got = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(got.body.data.shareToken, undefined);
    assert.equal(JSON.stringify(got.body).includes(shared.body.data.shareToken), false);
  });
});

test("[RBAC] POST /:id/share sem service_quotes:update (viewer) → 403", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const created = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10 },
    });
    const asViewer = await requestJson(baseUrl, `/api/v1/service-quotes/${created.body.data.id}/share`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: {},
    });
    assert.equal(asViewer.status, 403);
  });
});

for (const [label, declared] of [["cadastro", true], ["resposta", false]] as const) {
  test(`[T-F25-NAO-${label}] POST e PATCH sem dados de veículo gravam e aprovação cria OS com Não`, async () => {
    await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
      const serviceCatalogId = declared ? await seedServiceCatalog(seed.tenantA.id, false) : await seedLegacyQuoteService(seed.tenantA.id);
      const answer = declared ? {} : { is_vehicle: false };
      const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
      const created = await requestJson(baseUrl, "/api/v1/service-quotes", { method: "POST", headers, body: {
        ...completeQuoteFields(), vehicle_plate: "", vehicle_model: "", vehicle_color: "",
        service_catalog_id: serviceCatalogId, price_source: "manual", unit_price: 15, ...answer,
      } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.deepEqual(created.body.data.missingFields, []);
      const path = `/api/v1/service-quotes/${created.body.data.id}`;
      const updated = await requestJson(baseUrl, path, { method: "PATCH", headers, body: {
        expected_version: created.body.data.version, notes: "Serviço confirmado", ...answer,
      } });
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      assert.equal(updated.body.data.notes, "Serviço confirmado");
      assert.deepEqual(updated.body.data.missingFields, []);
      const missingOnRead = declared ? [] : ["is_vehicle"];
      const detail = await requestJson(baseUrl, path, { headers });
      assert.equal(detail.status, 200);
      assert.deepEqual(detail.body.data.missingFields, missingOnRead);
      const list = await requestJson(baseUrl, "/api/v1/service-quotes", { headers });
      assert.equal(list.status, 200);
      assert.deepEqual(list.body.items[0].missingFields, missingOnRead);
      const approved = await requestJson(baseUrl, `${path}/approve`, { method: "POST", headers, body: {
        expected_version: updated.body.data.version, ...answer,
      } });
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      const { createMemoryWorkOrderService } = await import("../src/modules/work-orders/index.js");
      const order = await createMemoryWorkOrderService().get({
        tenantId: seed.tenantA.id, userId: seed.managerA.id, roles: ["manager"], permissions: [],
      }, approved.body.data.workOrderId);
      assert.equal(order.serviceDetails?.is_vehicle, false);
      assert.equal(order.serviceDetails?.plate, undefined);
    });
  });
}

for (const [name, declaration, answer, reason, missing] of [
  ["T-F25-SIM-CADASTRO", true, {}, "quote_incomplete", ["vehicle_plate"]],
  ["T-F25-SIM-RESPOSTA", undefined, { is_vehicle: true }, "quote_incomplete", ["vehicle_plate"]],
  ["T-F25-SEM-RESPOSTA", undefined, {}, "quote_incomplete", ["is_vehicle"]],
  ["T-F25-CONFLITO-TRUE", true, { is_vehicle: false }, "is_vehicle_conflict", undefined],
  ["T-F25-CONFLITO-FALSE", false, { is_vehicle: true }, "is_vehicle_conflict", undefined],
] as const) {
  test(`[${name}] POST e PATCH recusam com 422 e mantêm o orçamento intacto`, async () => {
    await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
      const serviceCatalogId = declaration === undefined
        ? await seedLegacyQuoteService(seed.tenantA.id)
        : await seedServiceCatalog(seed.tenantA.id, declaration);
      const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
      const collection = "/api/v1/service-quotes";
      const full = { ...completeQuoteFields(), service_catalog_id: serviceCatalogId, price_source: "manual", unit_price: 15 };
      const invalid = { ...answer, vehicle_plate: "" };
      const refused = await requestJson(baseUrl, collection, { method: "POST", headers, body: { ...full, ...invalid } });
      assert.equal(refused.status, 422, JSON.stringify(refused.body));
      assert.equal(refused.body.error.reason, reason);
      assert.deepEqual(refused.body.error.details?.missing, missing);
      const list = await requestJson(baseUrl, collection, { headers });
      assert.equal(list.body.pagination.total, 0);
      const created = await requestJson(baseUrl, collection, { method: "POST", headers, body: {
        ...full, ...(declaration === undefined ? { is_vehicle: true } : {}),
      } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const path = `${collection}/${created.body.data.id}`;
      const update = await requestJson(baseUrl, path, { method: "PATCH", headers, body: {
        expected_version: created.body.data.version, ...invalid,
      } });
      assert.equal(update.status, 422, JSON.stringify(update.body));
      assert.equal(update.body.error.reason, reason);
      assert.deepEqual(update.body.error.details?.missing, missing);
      assert.deepEqual((await requestJson(baseUrl, path, { headers })).body.data, created.body.data);
    });
  });
}

test("[T-F25-OUTRA-ORG] POST com serviço de outra organização e PATCH de orçamento dela retornam 404", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const serviceCatalogId = await seedServiceCatalog(seed.tenantA.id, false);
    const owner = authHeaders(seed.tenantA, seed.managerA, "manager");
    const outsider = authHeaders(seed.tenantB, seed.managerB, "manager");
    const collection = "/api/v1/service-quotes";
    const body = { ...completeQuoteFields(), service_catalog_id: serviceCatalogId, price_source: "manual", unit_price: 15 };
    const created = await requestJson(baseUrl, collection, { method: "POST", headers: owner, body });
    assert.equal(created.status, 201);
    assert.equal((await requestJson(baseUrl, collection, { method: "POST", headers: outsider, body })).status, 404);
    const path = `${collection}/${created.body.data.id}`;
    assert.equal((await requestJson(baseUrl, path, { method: "PATCH", headers: outsider, body: { notes: "Entrada de teste" } })).status, 404);
    assert.deepEqual((await requestJson(baseUrl, path, { headers: owner })).body.data, created.body.data);
  });
});

async function seedLegacyQuoteService(tenantId: string): Promise<string> {
  const service = await getMemoryServiceCatalogRepositoryForTests().create({
    tenantId, name: `Serviço legado ${randomUUID()}`, requiresDestination: false, status: "active",
  });
  return service.id;
}

// ---------- harness ----------

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly operatorA: User;
  readonly viewerA: User;
};

type SeedTariffFn = (
  tenantId: string,
  opts: { readonly serviceCatalogId: string; readonly customerId?: string; readonly unitPrice: number; readonly currency?: string },
) => Promise<void>;

type SeedServiceCatalogFn = (tenantId: string, isVehicleService?: boolean) => Promise<string>;

type QuoteApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly seedTariff: SeedTariffFn;
  readonly seedServiceCatalog: SeedServiceCatalogFn;
};

async function withQuoteApi(callback: (context: QuoteApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetServiceQuoteRuntimeForTests },
    { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests },
    { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests },
    { createMemoryServiceCatalogService, resetServiceCatalogRuntimeForTests },
    { resetWorkOrderRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/service-quotes/index.js"),
    import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
    import("../src/modules/service-catalog/index.js"),
    import("../src/modules/work-orders/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetServiceQuoteRuntimeForTests();
  resetServiceCatalogRuntimeForTests();
  resetWorkOrderRuntimeForTests();

  const seedServiceCatalog: SeedServiceCatalogFn = async (tenantId, isVehicleService = false) => {
    const catalogActor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] } as never;
    const created = await createMemoryServiceCatalogService().create(catalogActor,
      exigenciasDoServico({ name: `Serviço ${randomUUID()}`, is_vehicle_service: isVehicleService }));
    return created.id;
  };

  const seedTariff: SeedTariffFn = async (tenantId, opts) => {
    const table = await getMemoryPriceTableRepositoryForTests().create({
      tenantId,
      name: `Tabela ${randomUUID()}`,
      currency: opts.currency ?? "BRL",
      version: 1,
      status: "published",
    });
    await getMemoryTariffRepositoryForTests().create({
      tenantId,
      priceTableId: table.id,
      serviceCatalogId: opts.serviceCatalogId,
      customerId: opts.customerId,
      unitPrice: opts.unitPrice,
      currency: opts.currency ?? "BRL",
      origin: "seed",
      status: "active",
    });
  };

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed, seedTariff, seedServiceCatalog });
  } finally {
    await closeServer(server);
    resetPriceTableRuntimeForTests();
    resetTariffRuntimeForTests();
    resetServiceQuoteRuntimeForTests();
    resetServiceCatalogRuntimeForTests();
    resetWorkOrderRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Quotes A", modules: ["dashboard", "work_orders"] });
  const tenantB = service.createTenant({ name: "Tenant Quotes B", modules: ["dashboard", "work_orders"] });
  const managerA = service.createUser({ tenantId: tenantA.id, name: "Manager A", email: "quotes-manager-a@example.com", roles: ["manager"] });
  const managerB = service.createUser({ tenantId: tenantB.id, name: "Manager B", email: "quotes-manager-b@example.com", roles: ["manager"] });
  const operatorA = service.createUser({ tenantId: tenantA.id, name: "Operator A", email: "quotes-operator-a@example.com", roles: ["operator"] });
  const viewerA = service.createUser({ tenantId: tenantA.id, name: "Viewer A", email: "quotes-viewer-a@example.com", roles: ["viewer"] });
  return { tenantA, tenantB, managerA, managerB, operatorA, viewerA };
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

test("[CA-01 · CA-09] a API devolve os campos faltantes e distingue a repetição válida", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
    const payload = {
      ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10,
      client_action_id: randomUUID(),
    };
    const send = (body: Record<string, unknown>) => requestJson(baseUrl, "/api/v1/service-quotes", { method: "POST", headers, body });
    const incomplete = await send({ ...payload, owner_name: "" });
    assert.equal(incomplete.status, 422);
    assert.equal(incomplete.body.error.reason, "quote_incomplete");
    assert.deepEqual(incomplete.body.error.details, { missing: ["owner_name"] });
    const first = await send(payload);
    const replay = await send(payload);
    assert.deepEqual([first.status, replay.status], [201, 200]);
    assert.deepEqual(replay.body, first.body);
    const conflict = await send({ ...payload, vehicle_plate: "XYZ9X87" });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.reason, "client_action_reused");
  });
});

test("[CA-08] a API de recusa exige motivo e conserva a primeira decisão", async () => {
  await withQuoteApi(async ({ baseUrl, seed, seedServiceCatalog }) => {
    const headers = authHeaders(seed.tenantA, seed.managerA, "manager");
    const first = await requestJson(baseUrl, "/api/v1/service-quotes", {
      method: "POST", headers,
      body: { ...completeQuoteFields(), service_catalog_id: await seedServiceCatalog(seed.tenantA.id, true), price_source: "manual", unit_price: 10 },
    });
    assert.equal(first.status, 201);
    const path = "/api/v1/service-quotes/" + first.body.data.id + "/reject";
    const send = (reason: string) => requestJson(baseUrl, path, {
      method: "POST", headers, body: { reason, expected_version: first.body.data.version },
    });
    const invalid = await send(" ");
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "rejection_reason_required");
    const rejected = await send(" Serviço dispensado ");
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.data.status, "rejected");
    assert.equal(rejected.body.data.rejectionReason, "Serviço dispensado");
    const repeated = await send("Outro motivo");
    assert.equal(repeated.status, 409);
    assert.equal(repeated.body.error.reason, "quote_already_rejected");
  });
});
