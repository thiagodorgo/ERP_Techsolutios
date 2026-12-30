import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import { MemoryPartyWriteReceipts, type PartyWriteReplay } from "../../src/modules/parties/party-write-receipt.js";
import { toPartyDto } from "../../src/modules/parties/party.dto.js";
import { InMemoryPartyRepository } from "../../src/modules/parties/party.repository.js";
import { PartyService } from "../../src/modules/parties/party.service.js";
import type { PartyActor } from "../../src/modules/parties/party.types.js";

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

test("T-FPARTESBB-MASCARA: criação, edição e seus recibos ocultam todos os caracteres dos documentos curtos", async () => {
  const repository = new InMemoryPartyRepository();
  const receipts = new MemoryPartyWriteReceipts();
  const saved: unknown[] = [];
  const run: PartyWriteReplay = (receipt, write) => receipts.run(receipt, async () => {
    const response = await write();
    saved.push(structuredClone(response));
    return response;
  });
  const service = new PartyService(repository, run);
  const actor: PartyActor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["parties:create", "parties:update"] };
  for (const document of ["7", "72", "723"]) {
    const masked = "*".repeat(document.length);
    const body = { ...person, document_type: "FOREIGN", document, client_action_id: randomUUID() };
    const create = () => service.writeResponse(actor, "party:create", body, async (scoped, payload) => {
      const party = await scoped.create(actor, payload);
      return (personal) => toPartyDto(party, personal);
    });
    const created = await create();
    assert.equal(created.document, masked);
    assert.deepEqual(await create(), created);
    const patch = { documents: [{ type: "RG", value: document, source: "operator" }], client_action_id: randomUUID() };
    const update = () => service.writeResponse(actor, "party:update:" + created.id, patch, async (scoped, payload) => {
      const party = await scoped.update(actor, created.id, payload);
      return (personal) => toPartyDto(party, personal);
    });
    const updated = await update();
    assert.equal(updated.document, masked);
    assert.equal(updated.documents[0]?.value, masked);
    assert.deepEqual(await update(), updated);
    assert.deepEqual(saved.slice(-2), [{ maskVersion: 2, masked: created }, { maskVersion: 2, masked: updated }]);
    assert.equal(toPartyDto(await service.get(actor, created.id), true).document, document);
  }
});

test("T-FPARTESBB-DOCUMENTO-UNICODE: a escrita e o recibo mascaram três caracteres Unicode", async () => {
  const service = new PartyService(new InMemoryPartyRepository());
  const actor: PartyActor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["parties:create"] };
  const body = {
    ...person,
    documents: [{ type: "FOREIGN_ID", value: "𐐀𐐁𐐂", source: "operator" }],
    client_action_id: randomUUID(),
  };
  const create = () => service.writeResponse(actor, "party:create", body, async (scoped, payload) => {
    const party = await scoped.create(actor, payload);
    return (personal) => toPartyDto(party, personal);
  });
  const first = await create();
  assert.equal(first.documents[0]?.value, "***");
  assert.deepEqual(await create(), first);
});

test("T-FPARTESBB-RECIBO-ANTERIOR: reenvio mascara todos os campos curtos de um retrato já guardado", async () => {
  const repository = new InMemoryPartyRepository();
  const actor: PartyActor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["parties:create"] };
  const party = await new PartyService(repository).create(actor, { ...person, document_type: "FOREIGN", document: "72" });
  const dto = toPartyDto(party, true);
  const legacy = {
    ...dto, document: "72", documents: [{ value: "8" }, { value: "**𐐁A" }], contacts: [{ phone: "239", postalCode: null }],
  };
  const snapshot = { ...legacy, procuracaoReference: "27", authorization: "1" };
  const previous = { party: legacy, snapshot };
  const receipts = new MemoryPartyWriteReceipts();
  const body = { client_action_id: randomUUID() };
  const operation = "process-party:register:" + randomUUID();
  const legacyStore: PartyWriteReplay = (receipt, write) => receipts.run(receipt, async () => {
    const response = await write();
    if (response && typeof response === "object") Reflect.deleteProperty(response, "maskVersion");
    return response;
  });
  await new PartyService(repository, legacyStore).writeResponse(actor, operation, body, async () => () => previous);
  const response = await new PartyService(repository, receipts.run).writeResponse(actor, operation, body, async () => () => previous);
  assert.deepEqual(response.party, {
    ...legacy, document: "**", documents: [{ value: "*" }, { value: "****" }], contacts: [{ phone: "***", postalCode: null }],
  });
  assert.deepEqual(response.snapshot, { ...response.party, procuracaoReference: "**", authorization: "*" });
});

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
