import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { classifyRoute } from "../src/modules/navigation/route-modules.js";
import { classifyYardArea } from "../src/modules/navigation/yard-areas.js";
import { InMemoryServiceCatalogRepository } from "../src/modules/service-catalog/service-catalog.repository.js";
import { createServiceCatalogRouter } from "../src/modules/service-catalog/service-catalog.routes.js";
import { ServiceCatalogService } from "../src/modules/service-catalog/service-catalog.service.js";

// O operador lê o catálogo de serviços, mas não tem a tela do cadastro: a lista da OS voltava vazia para ele.
// A rota de opções serve o formulário da OS sem abrir o cadastro nem mostrar preço.
const ROTA = "/work-orders/options/services";
const tenantId = randomUUID();
const outraOrganizacao = randomUUID();
const repository = new InMemoryServiceCatalogRepository();
const app = express();
app.use(createServiceCatalogRouter(async () => new ServiceCatalogService(repository)));
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));

async function get(path: string, role: string, tenant = tenantId) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    headers: { "x-tenant-id": tenant, "x-user-id": randomUUID(), "x-role": role },
  });
  return { status: response.status, body: (await response.json()) as any };
}

const comPreco = {
  tenantId, requiresDestination: true, status: "active", category: "remocao", description: "Texto interno", serviceType: "reboque",
  basePrice: 987.65, pricingMode: "fixed" as const, isVehicleService: true, freeAllowance: 12, quantityCap: 34, estimatedDurationMinutes: 56,
};
const reboque = await repository.create({ ...comPreco, name: "Reboque" });
await repository.create({ ...comPreco, name: "Desativado", isActive: false });
await repository.create({ ...comPreco, tenantId: outraOrganizacao, name: "Da outra organização" });
test.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));

test("papel a papel: abre só para quem lê o catálogo e cria OS, sem abrir o cadastro", async () => {
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    const has = (permission: string) => (permissions as readonly string[]).includes(permission);
    const esperado = has("service_catalog:read") && has("work_orders:create") ? 200 : 403;
    assert.equal((await get(ROTA, role)).status, esperado, role);
  }
  for (const role of ["operator", "field_dispatcher", "manager", "tenant_admin"]) assert.equal((await get(ROTA, role)).status, 200, role);
  for (const role of ["viewer", "auditor", "field_technician", "technician", "finance", "inventory", "support"]) assert.equal((await get(ROTA, role)).status, 403, role);
  // O cadastro, com preço, continua fechado para o operador.
  assert.equal((await get("/service-catalog", "operator")).status, 403);
  assert.equal((await get(`/service-catalog/${reboque.id}`, "operator")).status, 403);
});

test("só os ativos da organização do ator, sem preço nem termo de cobrança", async () => {
  for (const query of ["", "?is_active=false", `?tenant_id=${outraOrganizacao}`]) {
    const { status, body } = await get(`${ROTA}${query}`, "operator");
    assert.equal(status, 200);
    assert.deepEqual(body, {
      items: [{ id: reboque.id, name: "Reboque", serviceType: "reboque", requiresDestination: true, isVehicleService: true, opensCustody: false }],
      pagination: { limit: 100, offset: 0, total: 1 },
    });
  }
  assert.deepEqual((await get(ROTA, "operator", outraOrganizacao)).body.items.map((item: any) => item.name), ["Da outra organização"]);
  assert.deepEqual((await get(`${ROTA}?search=nada`, "operator")).body.items, []);
});

test("diz se o serviço abre custódia sem revelar o perfil; cadastro antigo sai sem resposta", async () => {
  const organizacao = randomUUID();
  const antigo = { id: randomUUID(), tenantId: organizacao, name: "Antigo", requiresDestination: false, status: "active", isActive: true, createdAt: new Date(), updatedAt: new Date() };
  const perfil = randomUUID();
  const lista = { items: [{ ...antigo, custodyProfileId: perfil, custodyProfileName: "Perfil" }, { ...antigo, id: randomUUID(), name: "Sem custódia" }], total: 2, limit: 100, offset: 0, hasActiveCustodyLink: true };
  const original = repository.list;
  repository.list = async () => lista;
  try {
    const { body } = await get(ROTA, "operator", organizacao);
    assert.deepEqual(body.items.map((item: any) => [item.opensCustody, item.serviceType, item.isVehicleService]), [[true, null, null], [false, null, null]]);
    assert.ok(!JSON.stringify(body).includes(perfil));
  } finally {
    repository.list = original;
  }
});

test("a rota é do módulo de OS e não nasce trancada pela área do pátio", () => {
  assert.deepEqual(classifyRoute("GET", ROTA), { kind: "MODULO", modules: ["work_orders"] });
  const area = classifyYardArea("GET", `/api/v1${ROTA}`);
  assert.equal(area.class, "DA_ORGANIZACAO");
  assert.deepEqual(area.reach, ["service_catalog:read", "work_orders:create"]);
});
