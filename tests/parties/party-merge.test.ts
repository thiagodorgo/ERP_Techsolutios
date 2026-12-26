// B-LEG-M08-04 — regras da deduplicação (§3.4), fusão e desfusão em memória.
// Dados 100% sintéticos (CPFs de exemplo com dígito verificador válido, e-mails .invalid).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addressKey, nameKey, phoneKey, suggestDuplicatePairs } from "../../src/modules/parties/merge/party-dedup.js";
import { PartyMergeService, getMemoryPartyMergeRepositoryForTests, resetPartyMergeRuntimeForTests } from "../../src/modules/parties/merge/party-merge.service.js";
import { createMemoryPartyService, getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../../src/modules/parties/party.service.js";
import type { Party } from "../../src/modules/parties/party.types.js";
import { contatoEmail } from "../helpers/pessoa-completa.js";

const CPF_A = "52998224725";
const CPF_B = "11144477735";
const CPF_C = "98765432100";

const actor = (tenantId: string) =>
  ({ tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge"] }) as never;

const phone = (value: string) => ({ kind: "PHONE", source: "operator", phone: value });
const email = (value: string) => ({ kind: "EMAIL", source: "operator", email: value });
const address = (postal: string, number: string) => ({ kind: "ADDRESS", source: "operator", street: "Rua Sintética", number, city: "Cidade Teste", state: "SP", postal_code: postal });

function fresh() {
  resetPartyRuntimeForTests();
  resetPartyMergeRuntimeForTests();
  const parties = createMemoryPartyService();
  const repository = getMemoryPartyMergeRepositoryForTests();
  return { parties, repository, merge: new PartyMergeService(repository) };
}

function person(name: string, contacts: unknown[], document?: string) {
  return { kind: "PERSON", display_name: name, document_type: document ? "CPF" : "NONE", ...(document ? { document } : { document_absence_reason: "Documento não apresentado" }), contacts: contacts.length ? contacts : [contatoEmail()], kinds: [] };
}

test("normalização: nome sem acento e espaços, fone sem DDI, CEP+número", () => {
  assert.equal(nameKey("  José   da  SILVA "), "jose da silva");
  assert.equal(nameKey("JOÃO ÇÉU"), "joao ceu");
  assert.equal(phoneKey("+55 (11) 99999-0000"), "11999990000");
  assert.equal(phoneKey("123"), undefined);
  assert.equal(addressKey("01001-000", " 10 A"), "01001000#10a");
  assert.equal(addressKey("0100", "10"), undefined);
});

test("sugere só nome igual + contato igual, nunca dois documentos, nunca sem sinal, nunca entre organizações", async () => {
  const { parties } = fresh();
  const a = actor(randomUUID());
  const b = actor(randomUUID());
  try {
    const p1 = await parties.create(a, person("Pessoa Sintética Um", [phone("11999990001")]));
    const p2 = await parties.create(a, person("PESSOA SINTÉTICA  UM", [phone("+55 11 99999-0001")]));
    // homônimo SEM contato em comum: não é sugestão (só o nome não basta)
    await parties.create(a, person("Pessoa Sintética Um", [phone("11999990999")]));
    // dois com documento e mesmo e-mail: pessoas diferentes, nunca sugestão
    await parties.create(a, person("Pessoa Sintética Dois", [email("dois@example.invalid")], CPF_A));
    await parties.create(a, person("Pessoa Sintética Dois", [email("dois@example.invalid")], CPF_B));
    // mesmo nome e fone, mas em OUTRA organização: nada atravessa
    await parties.create(b, person("Pessoa Sintética Um", [phone("11999990001")]));
    const pairs = suggestDuplicatePairs(getMemoryPartyRepositoryForTests().rowsOfTenant(a.tenantId));
    assert.equal(pairs.length, 1);
    assert.deepEqual(new Set([pairs[0]!.target.id, pairs[0]!.merged.id]), new Set([p1.id, p2.id]));
    assert.deepEqual(pairs[0]!.signals, ["same_name", "same_phone"]);
    assert.throws(() => suggestDuplicatePairs([...getMemoryPartyRepositoryForTests().rowsOfTenant(a.tenantId), ...getMemoryPartyRepositoryForTests().rowsOfTenant(b.tenantId)]), /uma organização/);
    // §3.4: "com documento ausente ou INVÁLIDO" — CPF com dígito errado (herdado da carga) conta como ausente
    const valid = await parties.create(a, person("Pessoa Sintética Quatro", [phone("11999990004")], CPF_C));
    const legacy = await parties.create(a, person("Pessoa Sintética Quatro", [phone("11999990004")]));
    getMemoryPartyRepositoryForTests().replaceRow({ ...getMemoryPartyRepositoryForTests().rowsOfTenant(a.tenantId).find((row) => row.id === legacy.id)!, documentType: "CPF", documentKey: "12345678900" });
    const withInvalid = suggestDuplicatePairs(getMemoryPartyRepositoryForTests().rowsOfTenant(a.tenantId)).filter((pair) => pair.target.id === valid.id || pair.merged.id === valid.id);
    assert.equal(withInvalid.length, 1);
    assert.equal(withInvalid[0]!.target.id, valid.id);
    assert.equal(withInvalid[0]!.merged.id, legacy.id);
  } finally {
    fresh();
  }
});

test("o alvo sugerido é quem tem documento; sem documento, o mais antigo", async () => {
  const { parties, merge } = fresh();
  const a = actor(randomUUID());
  try {
    const semDoc = await parties.create(a, person("Pessoa Sintética Três", [email("tres@example.invalid")]));
    const comDoc = await parties.create(a, person("Pessoa Sintética Três", [email("TRES@example.invalid")], CPF_A));
    const queue = await merge.duplicates(a, {});
    assert.equal(queue.total, 1);
    assert.equal(queue.rows[0]!.target.id, comDoc.id);
    assert.equal(queue.rows[0]!.merged.id, semDoc.id);
    assert.deepEqual(queue.rows[0]!.signals, ["same_name", "same_email"]);
    assert.equal((await merge.duplicates(a, { party_id: semDoc.id })).total, 1);
    assert.equal((await merge.duplicates(a, { party_id: randomUUID() })).total, 0);
  } finally {
    fresh();
  }
});

test("fundir exige motivo; nunca funde dois documentos; o documento fica do lado que permanece", async () => {
  const { parties, merge } = fresh();
  const a = actor(randomUUID());
  try {
    const d1 = await parties.create(a, person("Pessoa Sintética Quatro", [], CPF_A));
    const d2 = await parties.create(a, person("Pessoa Sintética Quatro", [], CPF_B));
    const none = await parties.create(a, person("Pessoa Sintética Quatro", []));
    await assert.rejects(() => merge.merge(a, { target_party_id: d1.id, merged_party_id: none.id }), /reason is required/);
    await assert.rejects(() => merge.merge(a, { target_party_id: d1.id, merged_party_id: d1.id, reason: "x" }), /itself/);
    await assert.rejects(() => merge.merge(a, { target_party_id: d1.id, merged_party_id: d2.id, reason: "mesma pessoa" }), (error: { reason?: string }) => error.reason === "distinct_documents");
    await assert.rejects(() => merge.merge(a, { target_party_id: none.id, merged_party_id: d1.id, reason: "mesma pessoa" }), (error: { reason?: string }) => error.reason === "target_without_document");
    const event = await merge.merge(a, { target_party_id: d1.id, merged_party_id: none.id, reason: "mesma pessoa conferida" });
    assert.equal(event.action, "MERGE");
    await assert.rejects(() => merge.merge(a, { target_party_id: d1.id, merged_party_id: none.id, reason: "de novo" }), (error: { reason?: string }) => error.reason === "already_merged");
    await assert.rejects(() => merge.merge(a, { target_party_id: none.id, merged_party_id: d2.id, reason: "cadeia" }), (error: { reason?: string }) => error.reason === "target_is_merged");
    // a pessoa fundida sai da lista e do cadastro, e não se edita enquanto fundida
    assert.equal((await parties.list(a, {})).some((party: Party) => party.id === none.id), false);
    await assert.rejects(() => parties.update(a, none.id, { display_name: "Outro" }), /read-only/);
  } finally {
    fresh();
  }
});

test("fundir move os papéis da fundida e desfazer devolve EXATAMENTE os mesmos papéis e a linha como estava", async () => {
  const { parties, repository, merge } = fresh();
  const a = actor(randomUUID());
  const processId = randomUUID();
  repository.registerProcessForTests(a.tenantId, processId);
  try {
    const keep = await parties.create(a, person("Pessoa Sintética Cinco", [phone("11999990005")], CPF_A));
    const dup = await parties.create(a, person("Pessoa Sintética Cinco", [phone("11999990005")]));
    const keepRole = await repository.attachEntryRole({ tenantId: a.tenantId, processId, role: "OWNER", snapshot: { nome: "Pessoa Sintética Cinco" }, source: "test", actorId: randomUUID(), identity: { kind: "PERSON", displayName: "Pessoa Sintética Cinco", documentType: "CPF", documentKey: CPF_A, contacts: [] } });
    assert.equal(keepRole.party.id, keep.id);
    const dupRole = { id: randomUUID(), tenantId: a.tenantId, processId, partyId: dup.id, role: "DRIVER" as const, snapshot: { nome: "Pessoa Sintética Cinco" }, source: "test" };
    repository.roles.push(dupRole);
    const before = structuredClone({ rows: getMemoryPartyRepositoryForTests().rowsOfTenant(a.tenantId), roles: repository.roles });

    const merged = await merge.merge(a, { target_party_id: keep.id, merged_party_id: dup.id, reason: "conferido pelo gestor" });
    assert.deepEqual(merged.movedRoleIds, [dupRole.id]);
    assert.equal(repository.roles.find((role) => role.id === dupRole.id)?.partyId, keep.id);
    assert.equal(repository.roles.find((role) => role.id === keepRole.role.id)?.partyId, keep.id);
    const active = await merge.activeMerges(a, {});
    assert.equal(active.length, 1);
    assert.equal(active[0]!.event.id, merged.id);

    const undone = await merge.unmerge(a, dup.id, { reason: "fusão por engano" });
    assert.equal(undone.action, "UNMERGE");
    assert.deepEqual(undone.movedRoleIds, [dupRole.id]);
    assert.deepEqual({ rows: getMemoryPartyRepositoryForTests().rowsOfTenant(a.tenantId), roles: repository.roles }, before);
    assert.deepEqual(repository.events.map((event) => event.action), ["MERGE", "UNMERGE"]);
    assert.equal((await merge.activeMerges(a, {})).length, 0);
    await assert.rejects(() => merge.unmerge(a, dup.id, { reason: "de novo" }), (error: { reason?: string }) => error.reason === "not_merged");
  } finally {
    fresh();
  }
});

test("pessoa de outra organização é 404 na fusão e na desfusão", async () => {
  const { parties, merge } = fresh();
  const a = actor(randomUUID());
  const b = actor(randomUUID());
  try {
    const keep = await parties.create(a, person("Pessoa Sintética Seis", [], CPF_A));
    const other = await parties.create(b, person("Pessoa Sintética Seis", []));
    await assert.rejects(() => merge.merge(a, { target_party_id: keep.id, merged_party_id: other.id, reason: "x" }), (error: { statusCode?: number }) => error.statusCode === 404);
    await assert.rejects(() => merge.unmerge(a, other.id, { reason: "x" }), (error: { statusCode?: number }) => error.statusCode === 404);
  } finally {
    fresh();
  }
});

test("carga: mesmo CPF válido vira UMA pessoa e dois retratos; homônimo sem documento NÃO funde", async () => {
  const { repository, merge } = fresh();
  const a = actor(randomUUID());
  const p1 = randomUUID();
  const p2 = randomUUID();
  repository.registerProcessForTests(a.tenantId, p1);
  repository.registerProcessForTests(a.tenantId, p2);
  try {
    const first = await merge.attachEntryRole(a, { process_id: p1, role: "OWNER", source: "legacy", snapshot: { nome: "PESSOA SINTETICA SETE" }, identity: { display_name: "Pessoa Sintética Sete", document_type: "CPF", document: "529.982.247-25" } });
    const second = await merge.attachEntryRole(a, { process_id: p2, role: "OWNER", source: "legacy", snapshot: { nome: "Pessoa Sintetica 7" }, identity: { display_name: "Pessoa Sintetica 7", document_type: "CPF", document: CPF_A } });
    assert.equal(first.partyCreated, true);
    assert.equal(second.partyCreated, false);
    assert.equal(second.party.id, first.party.id);
    assert.deepEqual(repository.roles.map((role) => role.snapshot.nome), ["PESSOA SINTETICA SETE", "Pessoa Sintetica 7"]);
    const h1 = await merge.attachEntryRole(a, { process_id: p1, role: "DRIVER", source: "legacy", snapshot: { nome: "Homônimo Sintético" }, identity: { display_name: "Homônimo Sintético", contacts: [phone("11999990007")] } });
    const h2 = await merge.attachEntryRole(a, { process_id: p2, role: "DRIVER", source: "legacy", snapshot: { nome: "Homônimo Sintético" }, identity: { display_name: "Homônimo Sintético", contacts: [phone("11999990007")] } });
    assert.notEqual(h1.party.id, h2.party.id);
    assert.equal(h1.party.identityConfidence, "PROVISIONAL");
    // CPF inválido nunca funde sozinho: vira pessoa provisória sem documento
    const bad = await merge.attachEntryRole(a, { process_id: p1, role: "BUYER", source: "legacy", snapshot: { documento: "12345678900" }, identity: { display_name: "Pessoa Sintética Oito", document_type: "CPF", document: "12345678900" } });
    assert.equal(bad.party.documentType, "NONE");
    const queue = await merge.duplicates(a, {});
    assert.equal(queue.total, 1);
    assert.deepEqual(new Set([queue.rows[0]!.target.id, queue.rows[0]!.merged.id]), new Set([h1.party.id, h2.party.id]));
    await assert.rejects(() => merge.attachEntryRole(a, { process_id: randomUUID(), role: "OWNER", source: "legacy", snapshot: {}, identity: { display_name: "X Y Z" } }), (error: { statusCode?: number }) => error.statusCode === 404);
    await assert.rejects(() => merge.attachEntryRole(a, { process_id: p1, role: "CHEFE", source: "legacy", snapshot: {}, identity: { display_name: "X Y Z" } }), /role is invalid/);
  } finally {
    fresh();
  }
});

test("aviso de pessoa parecida: mesmo nome na organização, com o que coincide, sem fundir", async () => {
  const { parties, merge } = fresh();
  const a = actor(randomUUID());
  const b = actor(randomUUID());
  try {
    const existing = await parties.create(a, person("Pessoa Sintética Nove", [phone("11999990009"), address("01001000", "9")]));
    await parties.create(b, person("Pessoa Sintética Nove", [phone("11999990009")]));
    const similar = await merge.similar(a, { display_name: "pessoa sintetica  nove", phone: "(11) 99999-0009", postal_code: "01001-000", number: "9" });
    assert.equal(similar.length, 1);
    assert.equal(similar[0]!.party.id, existing.id);
    assert.deepEqual(similar[0]!.signals, ["same_name", "same_phone", "same_address"]);
    assert.equal((await merge.similar(a, { display_name: "Pessoa Sintética Nove", exclude_party_id: existing.id })).length, 0);
    assert.equal((await merge.similar(a, { display_name: "ab" })).length, 0);
    assert.equal((await parties.list(a, {})).length, 1);
  } finally {
    fresh();
  }
});
