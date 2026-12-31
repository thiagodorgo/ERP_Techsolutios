// Book 03 item 2 — a trilha diz o nome de quem fez, só da própria organização e sem metadado.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("GET /audit-events devolve o nome de quem fez, sem e-mail nem metadado", async () => {
  const registro = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registro.createTenant({ name: "Organização" });
  const admin = registro.createUser({ tenantId, name: "Administração Exemplo", email: "a@example.com", roles: ["tenant_admin"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(registro)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const headers = { "x-tenant-id": tenantId, "x-user-id": admin.id, "x-roles": "tenant_admin", "content-type": "application/json" };
    const created = await fetch(`${base}/users`, { method: "POST", headers, body: JSON.stringify({ name: "Nova Pessoa", email: "n@example.com", cpf: "529.982.247-25", roles: ["operator"] }) });
    assert.equal(created.status, 201);
    const { data } = await (await fetch(`${base}/audit-events`, { headers })).json() as { data: Array<Record<string, unknown>> };
    const acts = data.filter((event) => event.actor_user_id === admin.id);
    assert.ok(acts.length > 0);
    assert.ok(acts.every((event) => event.actorName === "Administração Exemplo"));
    assert.ok(acts.every((event) => Object.keys(event).sort().join() === "action,actorName,actor_user_id,id,tenant_id,timestamp"));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
