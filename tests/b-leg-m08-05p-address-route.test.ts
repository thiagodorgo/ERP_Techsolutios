import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import { abrirArnesDoGate } from "./helpers/san3-18-gate.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { PartyAddressService } from "../src/modules/parties/party-address.service.js";
import { InMemoryPartyRepository, type PartyRepository } from "../src/modules/parties/party.repository.js";
import { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { PartyError, type PartyActor } from "../src/modules/parties/party.types.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const address = {
  street: "Rua Sintética",
  number: "10",
  complement: "Sala 2",
  neighborhood: "Centro",
  city: "Cidade Teste",
  state: "SP",
  postal_code: "01001000",
  ibge_code: "3550308",
};

function actor(tenantId: string, permissions: readonly string[] = ["parties:update_address"]): PartyActor {
  return { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions } as PartyActor;
}

async function seed(repository: InMemoryPartyRepository, tenantId: string, displayName = "Pessoa Sintética") {
  const now = new Date("2026-12-04T12:00:00.000Z");
  return repository.create({
    tenantId,
    kind: "PERSON",
    displayName,
    tradeName: "Nome Fantasia Sintético",
    documentType: "CPF",
    documentKey: `${Math.floor(Math.random() * 89999999999 + 10000000000)}`,
    documentCountry: "BR",
    identityConfidence: "CONFIRMED",
    isActive: true,
    notes: "Observação sintética",
    documents: [{ type: "CPF", value: "DOCUMENTO-SINTETICO", source: "OPERATOR", validFrom: now }],
    contacts: [
      { kind: "ADDRESS", source: "OPERATOR", street: "Rua Antiga", number: "1", city: "Cidade Antiga", state: "SP", postalCode: "01001000" },
      { kind: "PHONE", source: "OPERATOR", phone: "11999990000" },
      { kind: "EMAIL", source: "OPERATOR", email: "pessoa@example.invalid" },
    ],
    kinds: ["OWNER"],
    createdBy: randomUUID(),
    updatedBy: randomUUID(),
  });
}

function snapshot(value: unknown) {
  return JSON.parse(JSON.stringify(value));
}

async function expectPartyError(promise: Promise<unknown>, statusCode: number, code = "PARTY_VALIDATION_ERROR") {
  await assert.rejects(promise, (error: unknown) => error instanceof PartyError && error.statusCode === statusCode && error.code === code);
}

test("T-A1: complemento perde PATCH amplo e conserva a rota estreita", async () => {
  resetPartyRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Sintética", modules: ["customers"] });
  const user = core.createUser({ tenantId: tenant.id, name: "Operador Sintético", email: "operator@example.invalid", roles: ["legacy_complement_notify_presentations"] });
  const party = await seed(getMemoryPartyRepositoryForTests(), tenant.id);
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/parties/${party.id}`;
    const headers = { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "legacy_complement_notify_presentations" };
    const wide = await fetch(base, { method: "PATCH", headers, body: JSON.stringify({ display_name: "Nome indevido" }) });
    assert.equal(wide.status, 403);
    const narrow = await fetch(`${base}/address`, { method: "PATCH", headers, body: JSON.stringify(address) });
    assert.equal(narrow.status, 200);
    assert.equal((await getMemoryPartyRepositoryForTests().findById(tenant.id, party.id))!.displayName, party.displayName);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetPartyRuntimeForTests();
  }
});

test("T-A2: correção encerra o endereço anterior e preserva o restante do cadastro", async () => {
  const repository = new InMemoryPartyRepository();
  const tenantId = randomUUID();
  const party = await seed(repository, tenantId);
  const before = snapshot(party);
  const result = await new PartyAddressService(repository).update(actor(tenantId), party.id, address);
  assert.equal(result.unchanged, false);
  const after = (await repository.findById(tenantId, party.id))!;
  const oldAddress = after.contacts.find((contact) => contact.street === "Rua Antiga")!;
  assert.equal(oldAddress.isCurrent, false);
  assert.ok(oldAddress.validTo instanceof Date);
  const omitMutableAddressFields = (value: ReturnType<typeof snapshot>) => {
    const copy = { ...value } as Record<string, unknown>;
    delete copy.contacts;
    delete copy.updatedAt;
    delete copy.updatedBy;
    return copy;
  };
  assert.deepEqual(omitMutableAddressFields(snapshot(after)), omitMutableAddressFields(before));
  assert.deepEqual(after.contacts.filter((contact) => contact.kind !== "ADDRESS").map(snapshot), party.contacts.filter((contact) => contact.kind !== "ADDRESS").map(snapshot));
});

test("T-A3: lista fechada rejeita cada chave fora do contrato sem escrever", async () => {
  const forbidden = ["display_name", "trade_name", "documents", "contacts", "kinds", "is_active", "notes", "phone", "email", "kind", "tenant_id"];
  for (const key of forbidden) {
    const repository = new InMemoryPartyRepository();
    const tenantId = randomUUID();
    const party = await seed(repository, tenantId, `Pessoa ${key}`);
    const before = snapshot(party);
    await expectPartyError(new PartyAddressService(repository).update(actor(tenantId), party.id, { ...address, [key]: "forjado" }), 400);
    assert.deepEqual(snapshot(await repository.findById(tenantId, party.id)), before, key);
  }
});

test("T-A4: três organizações retornam 404 sem alterar as duas organizações alheias", async () => {
  const repository = new InMemoryPartyRepository();
  const [tenantA, tenantB, tenantC] = [randomUUID(), randomUUID(), randomUUID()];
  const [partyA, partyB, partyC] = await Promise.all([seed(repository, tenantA, "Pessoa A"), seed(repository, tenantB, "Pessoa B"), seed(repository, tenantC, "Pessoa C")]);
  const beforeB = snapshot(partyB); const beforeC = snapshot(partyC);
  const service = new PartyAddressService(repository);
  await expectPartyError(service.update(actor(tenantA), partyB.id, address), 404, "PARTY_NOT_FOUND");
  await expectPartyError(service.update(actor(tenantA), partyC.id, address), 404, "PARTY_NOT_FOUND");
  assert.deepEqual(snapshot(await repository.findById(tenantB, partyB.id)), beforeB);
  assert.deepEqual(snapshot(await repository.findById(tenantC, partyC.id)), beforeC);
  assert.equal((await service.update(actor(tenantA), partyA.id, address)).unchanged, false);
});

test("T-A4h: pela rota, pessoa de outra organização responde 404 e nada muda", async () => {
  resetPartyRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização A Sintética", modules: ["customers"] });
  const tenantB = core.createTenant({ name: "Organização B Sintética", modules: ["customers"] });
  const userA = core.createUser({ tenantId: tenantA.id, name: "Complemento A Sintético", email: "complemento-a@example.invalid", roles: ["legacy_complement_notify_presentations"] });
  core.createUser({ tenantId: tenantB.id, name: "Operador B Sintético", email: "operador-b@example.invalid", roles: ["tenant_admin"] });
  const repository = getMemoryPartyRepositoryForTests();
  const partyA = await seed(repository, tenantA.id, "Pessoa A Sintética");
  const partyB = await seed(repository, tenantB.id, "Pessoa B Sentinela 05P");
  const beforeB = snapshot(await repository.findById(tenantB.id, partyB.id));
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/parties`;
    const headers = { "content-type": "application/json", "x-tenant-id": tenantA.id, "x-user-id": userA.id, "x-role": "legacy_complement_notify_presentations" };
    const alien = await fetch(`${base}/${partyB.id}/address`, { method: "PATCH", headers, body: JSON.stringify(address) });
    assert.equal(alien.status, 404);
    const envelope = await alien.json() as { error: { code: string } };
    assert.equal(envelope.error.code, "PARTY_NOT_FOUND");
    const serialized = JSON.stringify(envelope);
    for (const sentinel of [partyB.displayName, partyB.documentKey!]) assert.equal(serialized.includes(sentinel), false, `sentinela da pessoa de B vazou na resposta: ${sentinel}`);
    assert.deepEqual(snapshot(await repository.findById(tenantB.id, partyB.id)), beforeB, "os contatos da pessoa de B mudaram");
    const own = await fetch(`${base}/${partyA.id}/address`, { method: "PATCH", headers, body: JSON.stringify(address) });
    assert.equal(own.status, 200, "controle: o mesmo ator corrige o endereço da pessoa da própria organização");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetPartyRuntimeForTests();
  }
});
test("T-A4b: serviço não tenta update quando a pessoa é de outra organização", async () => {
  const repository = new InMemoryPartyRepository();
  const tenantA = randomUUID(); const tenantB = randomUUID();
  const partyA = await seed(repository, tenantA, "Pessoa A"); const partyB = await seed(repository, tenantB, "Pessoa B");
  let updates = 0;
  const counting = new Proxy(repository as PartyRepository, {
    get(target, property, receiver) {
      if (property === "update") return async (...args: Parameters<PartyRepository["update"]>) => { updates += 1; return target.update(...args); };
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const service = new PartyAddressService(counting);
  await expectPartyError(service.update(actor(tenantA), partyB.id, address), 404, "PARTY_NOT_FOUND");
  assert.equal(updates, 0);
  await service.update(actor(tenantA), partyA.id, address);
  assert.equal(updates, 1);
});

test("T-A5: resposta contém somente o endereço digitado e metadados mínimos", async () => {
  resetPartyRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Sintética", modules: ["customers"] });
  const user = core.createUser({ tenantId: tenant.id, name: "Operador Sintético", email: "operator@example.invalid", roles: ["legacy_complement_notify_presentations"] });
  const party = await seed(getMemoryPartyRepositoryForTests(), tenant.id);
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/parties/${party.id}/address`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "legacy_complement_notify_presentations" },
      body: JSON.stringify(address),
    });
    assert.equal(response.status, 200);
    const envelope = await response.json() as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(envelope.data).sort(), ["address", "contactId", "partyId", "unchanged", "validFrom"]);
    const serialized = JSON.stringify(envelope.data);
    for (const sentinel of [party.displayName, party.documentKey!, "11999990000", "pessoa@example.invalid"]) assert.ok(!serialized.includes(sentinel));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetPartyRuntimeForTests();
  }
});

test("T-A6: endereço idêntico não cria nova versão", async () => {
  const repository = new InMemoryPartyRepository(); const tenantId = randomUUID(); const party = await seed(repository, tenantId); const service = new PartyAddressService(repository);
  const first = await service.update(actor(tenantId), party.id, address);
  const count = (await repository.findById(tenantId, party.id))!.contacts.length;
  const second = await service.update(actor(tenantId), party.id, { ...address, street: ` ${address.street} ` });
  assert.equal(second.unchanged, true); assert.equal(second.contactId, first.contactId); assert.equal((await repository.findById(tenantId, party.id))!.contacts.length, count);
});

test("T-A7: UUID, obrigatórios, UF e CEP inválidos não gravam", async () => {
  const repository = new InMemoryPartyRepository(); const tenantId = randomUUID(); const party = await seed(repository, tenantId); const service = new PartyAddressService(repository);
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ["street", party.id, { ...address, street: undefined }], ["city", party.id, { ...address, city: undefined }],
    ["state", party.id, { ...address, state: "SPX" }], ["postal", party.id, { ...address, postal_code: "0100100" }],
    ["uuid", "nao-uuid", address],
  ];
  for (const [label, id, body] of cases) {
    const before = snapshot(await repository.findById(tenantId, party.id));
    await expectPartyError(service.update(actor(tenantId), id, body), 400);
    assert.deepEqual(snapshot(await repository.findById(tenantId, party.id)), before, label);
  }
});

test("T-A8: manager e operador de pátio não recebem a chave estreita", () => {
  assert.ok(!ROLE_PERMISSIONS.manager.includes("parties:update_address"));
  assert.ok(!ROLE_PERMISSIONS.legacy_yard_operator.includes("parties:update_address"));
});

test("T-A9: gate de módulo recusa a rota nova e o controle habilitado responde 200", async () => {
  const gate = await abrirArnesDoGate();
  try {
    const call = async (modules: readonly string[]) => {
      const organization = gate.criarOrganizacao(modules);
      const user = gate.criarUsuario(organization.id, ["legacy_complement_notify_presentations"]);
      const party = await seed(getMemoryPartyRepositoryForTests(), organization.id);
      const token = await gate.token({ tenantId: organization.id, userId: user.id, email: user.email, roles: ["legacy_complement_notify_presentations"] });
      return gate.chamar("PATCH", `/api/v1/parties/${party.id}/address`, { token, body: address });
    };
    const blocked = await call(["work_orders"]);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.reason, "module_not_enabled");
    assert.equal((await call(["customers"])).status, 200);
  } finally {
    await gate.fechar();
  }
});
