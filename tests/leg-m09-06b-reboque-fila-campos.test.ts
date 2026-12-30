import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { signAccessToken } from "../src/modules/auth/index.js";
import { toAuthorityRemovalQueueItem } from "../src/modules/authority/authority-removal-queue.dto.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/supplier.service.js";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";

const { createApp } = await import("../src/app.js");
const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");

// B-LEG-M09-06 (T-F03) — o equipamento guarda marca, modelo e a segunda placa (a do reboque), pela rota.
test("M09-06 equipamento: marca, modelo e placa do reboque gravam, mudam um a um e saem com vazio ou nulo", async (t) => {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: "Organização de teste", modules: ["patios"] } as never);
  const user = service.createUser({ tenantId: tenant.id, name: "Supervisor de teste", email: "supervisor-marca@example.test", roles: ["legacy_yard_supervisor"] } as never);
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["legacy_yard_supervisor"] } as never);
  const suppliers = getMemorySupplierRepositoryForTests();
  suppliers.accessDirectory.grant(tenant.id, user.id, { type: "ORGANIZATION", resourceId: null });
  const supplier = await suppliers.create({ tenantId: tenant.id, name: "Prestador de teste", status: "active" });
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId: tenant.id, branchId: randomUUID(), name: "Pátio de teste", address: "sint" });
  const server = createApp(new MemoryCoreSaasAdapter(service)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/cadastros/reboques" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as { data?: Record<string, unknown>; error?: { reason?: string } } };
  };
  const three = (row?: Record<string, unknown>) => [row?.brand, row?.model, row?.trailerPlate];
  const base = { kind: "RAMPA", supplier_id: supplier.id, yard_id: yard.id, authorized_until: "2099-12-31" };

  const created = await call("POST", "", { ...base, plate: "TST2A34", brand: " Marca Um ", model: "Modelo Um", trailerPlate: "abc-1d23" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(three(created.body.data), ["Marca Um", "Modelo Um", "ABC1D23"]);
  const id = String(created.body.data?.id);

  assert.deepEqual(three((await call("PATCH", `/${id}`, { model: "Modelo Dois" })).body.data), ["Marca Um", "Modelo Dois", "ABC1D23"], "o que não veio não muda");
  const refused = await call("PATCH", `/${id}`, { brand: "Outra", trailerPlate: "12" });
  assert.deepEqual([refused.status, refused.body.error?.reason], [400, "invalid_trailer_plate"]);
  assert.deepEqual(three((await call("GET", `/${id}`)).body.data), ["Marca Um", "Modelo Dois", "ABC1D23"], "recusa não grava nada");
  assert.deepEqual(three((await call("PATCH", `/${id}`, { brand: "", trailerPlate: null })).body.data), [null, "Modelo Dois", null]);

  const bare = await call("POST", "", { ...base, plate: "TST3A45" });
  assert.equal(bare.status, 201, JSON.stringify(bare.body));
  assert.deepEqual(three(bare.body.data), [null, null, null], "os três são opcionais");
});

test("M09-06 fila da autoridade: a distância é a gravada na ordem de serviço, sem conta nova", () => {
  const row = (tow_km_to_delivery?: unknown) => ({ id: "r1", status: "REQUESTED", joined_count: 0, owner_name: null, address: "Rua Exemplo", location_note: null, tow_km_to_delivery }) as never;
  const actor = { permissions: [] } as never;
  assert.equal(toAuthorityRemovalQueueItem(row({ toString: () => "12.5" }), actor).towKmToDelivery, "12.5");
  assert.equal(toAuthorityRemovalQueueItem(row(null), actor).towKmToDelivery, null);
  assert.equal(toAuthorityRemovalQueueItem(row(), actor).towKmToDelivery, null);
});
