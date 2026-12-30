import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

async function fixture(t: TestContext) {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, parties, processes, impound] = await Promise.all([
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/core-saas.service.js"),
    import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../../src/modules/core-saas/store/core-saas.store.js"),
    import("../../src/modules/parties/party.service.js"),
    import("../../src/modules/parties/process-party.service.js"),
    import("../../src/modules/impound/impound.service.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização de teste", modules: ["customers", "patios"] });
  const admin = core.createUser({ tenantId: tenant.id, name: "Administração", email: "replay@example.invalid", roles: ["tenant_admin"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    parties.resetPartyRuntimeForTests();
    processes.resetProcessPartyRuntimeForTests();
    impound.resetImpoundRuntimeForTests();
  });
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const headers = { "x-tenant-id": tenant.id, "x-user-id": admin.id, "x-role": "tenant_admin", "content-type": "application/json" };
  const send = async (method: string, resource: string, body: object) => {
    const response = await fetch(origin + "/api/v1/" + resource, { method, headers, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const custodyProcess = await impound.getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId: tenant.id, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Vistoria", completedAt: new Date(), actorId: admin.id,
  });
  return { tenantId: tenant.id, send, process: custodyProcess,
    parties: parties.getMemoryPartyRepositoryForTests(),
    roles: processes.getMemoryProcessPartyRoleRepositoryForTests(),
  };
}

const person = {
  kind: "PERSON", display_name: "Pessoa de teste", document_type: "NONE",
  document_absence_reason: "Não apresentado",
  contacts: [{ kind: "PHONE", source: "operator", phone: "11999990000" }],
};

test("T-FPARTESB-REPETICAO: POST e PATCH devolvem a resposta original e rejeitam divergência", async (t) => {
  const { send, parties, tenantId } = await fixture(t);
  const create = { ...person, client_action_id: randomUUID() };
  const first = await send("POST", "parties", create);
  assert.equal(first.status, 201);
  const resource = "parties/" + first.body.data.id;
  const patch = { display_name: "Nome corrigido", client_action_id: randomUUID() };
  const updated = await send("PATCH", resource, patch);
  assert.equal(updated.status, 200);
  await send("PATCH", resource, { display_name: "Nome posterior", client_action_id: randomUUID() });

  assert.deepEqual(await send("POST", "parties", create), first);
  assert.deepEqual(await send("PATCH", resource, patch), updated);
  assert.equal((await send("PATCH", resource, { ...patch, display_name: "Nome divergente" })).status, 409);
  assert.equal((await parties.list({ tenantId })).length, 1);
  assert.equal(parties.accesses.length, 3);
});

test("T-FPARTESB-SIMULTANEOS: dois envios de vínculo inline gravam pessoa, papel e trilha uma vez", async (t) => {
  const { send, parties, roles, process, tenantId } = await fixture(t);
  const resource = "impound-processes/" + process.id + "/parties";
  const body = { ...person, role: "PAYER", client_action_id: randomUUID() };
  const results = await Promise.all([send("POST", resource, body), send("POST", resource, body)]);
  assert.deepEqual(results.map(({ status }) => status), [201, 201], JSON.stringify(results));
  assert.deepEqual(results[0], results[1]);
  assert.equal((await send("POST", resource, { ...body, role: "DRIVER" })).status, 409);
  assert.equal((await parties.list({ tenantId })).length, 1);
  assert.equal((await roles.listByProcess(tenantId, process.id)).length, 1);
  assert.equal(parties.accesses.length, 1);
});
