import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

let server: Server;
let url: string;
let token: string;
let tenantId: string;

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.JWT_SECRET = "dev-only-change-me";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  tenantId = registry.createTenant({ name: "Critérios da tabela", modules: ["master_data", "patios"] }).id;
  const email = "criterio-tabela@example.com";
  const user = registry.createUser({ tenantId, name: "Admin", email, roles: ["tenant_admin"] });
  token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["tenant_admin"] });
  server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/price-tables`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

async function post(body: object) {
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.text() };
}

async function assertRejectedWithoutDraft(name: string, fields: object, reason: string) {
  const { getMemoryPriceTableRepositoryForTests } = await import("../src/modules/price-tables/price-table.service.js");
  const response = await post({ name, ...fields });
  assert.equal(response.status, 400, response.body);
  assert.equal(JSON.parse(response.body).error.reason, reason);
  const saved = await getMemoryPriceTableRepositoryForTests().list({ tenantId, search: name, limit: 20, offset: 0 });
  assert.equal(saved.total, 0);
}

test("T-32: POST sem início de vigência não cria rascunho", async () => {
  await assertRejectedWithoutDraft("Sem início", { scope: "PRIVATE_CONTRACT" }, "required_field");
});

test("T-32: POST sem escopo não cria rascunho", async () => {
  await assertRejectedWithoutDraft("Sem escopo", { validFrom: "2027-01-01" }, "required_field");
});

test("T-32: POST com início inválido não cria rascunho", async () => {
  await assertRejectedWithoutDraft("Início inválido", { validFrom: "sem data", scope: "PRIVATE_CONTRACT" }, "invalid_validFrom");
});

test("T-32: POST com início inexistente no calendário não cria rascunho", async () => {
  await assertRejectedWithoutDraft("Início não bissexto", { valid_from: "2027-02-29", scope: "PRIVATE_CONTRACT" }, "invalid_validFrom");
});

test("T-32: POST com fim inexistente no calendário não cria rascunho", async () => {
  await assertRejectedWithoutDraft("Fim inexistente", {
    validFrom: "2027-01-01",
    validTo: "2027-04-31T23:00:00-03:00",
    scope: "PRIVATE_CONTRACT",
  }, "invalid_validTo");
});

test("T-32: POST com escopo fora do enum não cria rascunho", async () => {
  await assertRejectedWithoutDraft("Escopo inválido", { validFrom: "2027-01-01", scope: "OTHER" }, "invalid_scope");
});

test("T-32: POST com início e escopo explícitos aceita fim em aberto, sem categoria nem filial", async () => {
  const response = await post({ name: "Fim em aberto", valid_from: "2027-01-01", scope: " private_contract " });
  assert.equal(response.status, 201, response.body);
  const { data } = JSON.parse(response.body);
  assert.equal(data.status, "draft");
  assert.equal(data.validFrom, "2027-01-01T00:00:00.000Z");
  assert.equal(data.validTo, null);
  assert.equal(data.scope, "PRIVATE_CONTRACT");
  assert.equal(data.vehicleCategory, null);
  assert.equal(data.branchId, null);
});

test("T-32: POST mantém a faixa explícita e a categoria informada", async () => {
  const response = await post({
    name: "Faixa explícita",
    validFrom: "2028-02-29T23:00:00-03:00",
    validTo: "2028-04-01T00:00:00Z",
    scope: "PUBLIC_AGREEMENT",
    vehicle_category: "CAR",
  });
  assert.equal(response.status, 201, response.body);
  const { data } = JSON.parse(response.body);
  assert.equal(data.validFrom, "2028-03-01T02:00:00.000Z");
  assert.equal(data.validTo, "2028-04-01T00:00:00.000Z");
  assert.equal(data.scope, "PUBLIC_AGREEMENT");
  assert.equal(data.vehicleCategory, "CAR");
});
