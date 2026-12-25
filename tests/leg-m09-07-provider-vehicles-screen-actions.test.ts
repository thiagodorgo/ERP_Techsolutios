import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { signAccessToken } from "../src/modules/auth/index.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/supplier.service.js";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";

const { createApp } = await import("../src/app.js");

// Cadastros 2412: o cadastro de reboque exige prestador + pátio + validade. Aqui se semeia um prestador
// (direto no repositório de memória, sem passar pela regra de completude da rota) e um pátio real.
async function seedCadastros(tenantId: string): Promise<{ readonly supplier_id: string; readonly yard_id: string }> {
  const supplier = await getMemorySupplierRepositoryForTests().create({ tenantId, name: `Prestador ${randomUUID()}`, status: "active" });
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId, branchId: randomUUID(), name: "Pátio reboques", address: "sint" });
  return { supplier_id: supplier.id, yard_id: yard.id };
}

test("B-LEG-M09-07: supervisor legado com create cria reboque pela tela", async (t) => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Organização de teste", modules: ["patios"] } as never);
  const user = service.createUser({
    tenantId: tenant.id,
    name: "Supervisor de teste",
    email: "supervisor-reboques@example.test",
    roles: ["legacy_yard_supervisor"],
  } as never);
  const token = await signAccessToken({
    user_id: user.id,
    tenant_id: tenant.id,
    email: user.email,
    roles: ["legacy_yard_supervisor"],
  } as never);
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenant.id, user.id, { type: "ORGANIZATION", resourceId: null });
  const server = createApp(new MemoryCoreSaasAdapter(service)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());

  const address = server.address();
  assert.ok(address && typeof address === "object");
  const cadastros = await seedCadastros(tenant.id);
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-screen-path": "/cadastros/reboques",
    },
    body: JSON.stringify({ plate: "TST1A23", kind: "RAMPA", ...cadastros, authorized_until: "2099-12-31" }),
  });

  const created = await response.json() as { data?: { id?: string } };
  assert.equal(response.status, 201, JSON.stringify(created));
  assert.ok(created.data?.id);

  const patched = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles/${created.data.id}`, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-screen-path": "/cadastros/reboques",
    },
    body: JSON.stringify({ isActive: false }),
  });
  assert.equal(patched.status, 200, JSON.stringify(await patched.json()));
});

test("B-LEG-M09-07: complemento autorizado acessa GET/POST/PATCH de reboques", async (t) => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Organização de teste", modules: ["patios"] } as never);
  const user = service.createUser({
    tenantId: tenant.id,
    name: "Complemento de teste",
    email: "complemento-reboques@example.test",
    roles: ["legacy_complement_transport_authorizations"],
  } as never);
  const token = await signAccessToken({
    user_id: user.id,
    tenant_id: tenant.id,
    email: user.email,
    roles: ["legacy_complement_transport_authorizations"],
  } as never);
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenant.id, user.id, { type: "ORGANIZATION", resourceId: null });
  const server = createApp(new MemoryCoreSaasAdapter(service)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());

  const address = server.address();
  assert.ok(address && typeof address === "object");
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "x-screen-path": "/cadastros/reboques",
  };

  const listed = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles`, { headers });
  assert.equal(listed.status, 200, JSON.stringify(await listed.json()));

  const cadastros = await seedCadastros(tenant.id);
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles`, {
    method: "POST",
    headers,
    body: JSON.stringify({ plate: "TST9Z87", kind: "RAMPA", ...cadastros, authorized_until: "2099-12-31" }),
  });
  const created = await response.json() as { data?: { id?: string } };
  assert.equal(response.status, 201, JSON.stringify(created));
  assert.ok(created.data?.id);

  const patched = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles/${created.data.id}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ isActive: false }),
  });
  assert.equal(patched.status, 200, JSON.stringify(await patched.json()));
});
