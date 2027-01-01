// Book 09 D1/D4 — quem despacha sem users.read recebe só id e nome de quem pode ser despachado.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";

test("o seletor de despacho entrega a lista mínima a quem tem field_dispatch:create", async () => {
  const registro = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registro.createTenant({ name: "Organização A" });
  const { id: outra } = registro.createTenant({ name: "Organização B" });
  const despacho = registro.createUser({ tenantId, name: "Despacho", email: "d@example.com", roles: ["field_dispatcher"] });
  const tecnico = registro.createUser({ tenantId, name: "Tânia Técnica", email: "t@example.com", roles: ["field_technician"] });
  registro.createUser({ tenantId, name: "Inácio Inativo", email: "i@example.com", roles: ["field_technician"], status: "inactive" });
  registro.createUser({ tenantId, name: "Olga Escritório", email: "o@example.com", roles: ["operator"] });
  registro.createUser({ tenantId: outra, name: "Técnico de Fora", email: "f@example.com", roles: ["field_technician"] });
  const admin = registro.createUser({ tenantId, name: "Admin", email: "a@example.com", roles: ["tenant_admin"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(registro)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/users/options`;
    const como = (id: string, role: string) => ({ headers: { "x-tenant-id": tenantId, "x-user-id": id, "x-roles": role } });
    for (const query of ["", "?purpose=dispatch"]) {
      const minima = await fetch(`${url}${query}`, como(despacho.id, "field_dispatcher"));
      assert.equal(minima.status, 200);
      assert.deepEqual(await minima.json(), { data: [{ id: tecnico.id, name: tecnico.name }] });
    }
    assert.equal((await fetch(url, como(tecnico.id, "field_technician"))).status, 403);
    const completa = await (await fetch(url, como(admin.id, "tenant_admin"))).json() as { data: Array<{ hasTeam?: boolean }> };
    assert.equal(completa.data.length, 5);
    assert.ok(completa.data.every((item) => item.hasTeam === false));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
