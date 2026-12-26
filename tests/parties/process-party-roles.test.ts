import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../../src/modules/impound/impound.service.js";
import { toPartyDto } from "../../src/modules/parties/party.dto.js";
import { createMemoryPartyService, resetPartyRuntimeForTests } from "../../src/modules/parties/party.service.js";
import { toProcessPartyDto } from "../../src/modules/parties/process-party.dto.js";
import { createMemoryProcessPartyService, getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests } from "../../src/modules/parties/process-party.service.js";
import { getMemoryPartyRepositoryForTests } from "../../src/modules/parties/party.service.js";
import type { PartyActor } from "../../src/modules/parties/party.types.js";
import { contatoEmail, contatosDoProprietario } from "../helpers/pessoa-completa.js";

// B-LEG-M08-03 — pessoas do processo: papéis com retrato imutável, máscara no servidor e isolamento.
// Fixtures 100% sintéticas (CPF 52998224725 é o exemplo público de dígito verificador, sem dado real).

function actor(tenantId: string, personal = true): PartyActor {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["tenant_admin"],
    permissions: ["impound:read", "impound:update", "parties:read", "parties:create", "parties:update", ...(personal ? ["parties:read_personal"] : [])],
  } as PartyActor;
}

function reset(): void {
  resetImpoundRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
}

async function makeProcess(tenantId: string): Promise<string> {
  const process = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId: randomUUID(),
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: new Date(),
    actorId: undefined,
  });
  return process.id;
}

const ownerBody = {
  role: "OWNER",
  display_name: "Pessoa Sintética Alfa",
  document_type: "CPF",
  document: "52998224725",
  documents: [{ type: "RG", value: "998877", source: "operator" }],
  contacts: [
    { kind: "ADDRESS", source: "operator", street: "Rua Exemplo", number: "10", complement: "Sala 2", neighborhood: "Centro", city: "Cidade Teste", state: "SP", postal_code: "01001000", ibge_code: "0000000" },
    { kind: "PHONE", source: "operator", phone: "11999990000" },
    { kind: "EMAIL", source: "operator", email: "fixture@example.invalid" },
  ],
};

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { reason?: string }).reason === reason, `expected reason ${reason}`);
}

test("registra proprietário com nome, CPF, endereço, fone, e-mail e RG; retrato guarda o escrito; leitura mascara sem permissão", async () => {
  reset();
  try {
    const tenantId = randomUUID();
    const processId = await makeProcess(tenantId);
    const service = createMemoryProcessPartyService();
    const full = actor(tenantId);
    const entry = await service.register(full, processId, ownerBody);
    assert.equal(entry.role.role, "OWNER");
    assert.equal(entry.role.snapshot.displayName, "Pessoa Sintética Alfa");
    assert.equal(entry.role.snapshot.documentKey, "52998224725");
    assert.equal(entry.role.snapshot.documents[0]?.type, "RG");
    assert.equal(entry.role.snapshot.contacts.length, 3);
    assert.equal(entry.party.displayName, "Pessoa Sintética Alfa");

    const listed = await service.list(full, processId);
    assert.equal(listed.length, 1);
    const masked = toProcessPartyDto(listed[0]!, false);
    assert.equal(masked.snapshot.displayName, "P. S. A.");
    assert.equal(masked.snapshot.document, "********725");
    assert.equal(masked.party.displayName, "P. S. A.");
    assert.equal(masked.snapshot.contacts[0]!.street, "R.");
    assert.equal(masked.snapshot.contacts[0]!.number, null);
    const open = toProcessPartyDto(listed[0]!, true);
    assert.equal(open.snapshot.displayName, "Pessoa Sintética Alfa");
    assert.equal(open.snapshot.document, "52998224725");
    // D5: cada abertura completa fica registrada, sem o valor aberto.
    const log = getMemoryPartyRepositoryForTests().accesses.find((a) => a.purpose === "process_party_roles");
    assert.ok(log, "abertura completa registrada em PartyDataAccessLog");
    assert.equal(JSON.stringify(log).includes("52998224725"), false);
  } finally { reset(); }
});

test("isolamento: processo e pessoa de outra organização nunca aparecem (três organizações sintéticas)", async () => {
  reset();
  try {
    const [ta, tb, tc] = [randomUUID(), randomUUID(), randomUUID()];
    const pa = await makeProcess(ta);
    const pb = await makeProcess(tb);
    const service = createMemoryProcessPartyService();
    const a = actor(ta), b = actor(tb), c = actor(tc);
    const entry = await service.register(a, pa, ownerBody);
    // tenant_id no payload NUNCA substitui o ator autenticado.
    const spoofed = await service.register(a, pa, { ...ownerBody, role: "BUYER", tenant_id: tb, display_name: "Comprador Sintético" });
    assert.equal(spoofed.party.tenantId, ta);
    assert.equal(spoofed.role.tenantId, ta);
    // O mesmo documento em outra organização cria OUTRA pessoa (nada atravessa).
    const other = await service.register(b, pb, ownerBody);
    assert.notEqual(other.party.id, entry.party.id);
    assert.equal((await service.list(a, pa)).length, 2, "OWNER + BUYER na organização A; nada da B");
    await expectReason(service.list(b, pa), "process_not_found");
    await expectReason(service.list(c, pa), "process_not_found");
    await expectReason(service.register(a, pa, { role: "BUYER", party_id: other.party.id }), "not_found");
    await expectReason(service.list(a, randomUUID()), "process_not_found");
  } finally { reset(); }
});

test("retrato imutável: corrigir a pessoa não reescreve o retrato; encerrar preserva o retrato", async () => {
  reset();
  try {
    const tenantId = randomUUID();
    const processId = await makeProcess(tenantId);
    const service = createMemoryProcessPartyService();
    const a = actor(tenantId);
    const entry = await service.register(a, processId, ownerBody);
    const before = JSON.stringify(entry.role.snapshot);
    // Correção da pessoa (cadastro vigente) — o retrato da entrada NÃO muda.
    await createMemoryPartyService().update(a, entry.party.id, {
      display_name: "Nome Corrigido Depois",
      contacts: [{ kind: "ADDRESS", source: "operator", street: "Avenida Nova", city: "Cidade Teste", state: "SP", postal_code: "01001001" }],
    });
    const listed = await service.list(a, processId);
    assert.equal(listed[0]!.role.snapshot.displayName, "Pessoa Sintética Alfa");
    assert.equal(JSON.stringify(listed[0]!.role.snapshot), before);
    assert.equal(listed[0]!.party.displayName, "Nome Corrigido Depois");
    const ended = await service.end(a, processId, entry.role.id);
    assert.ok(ended.endedAt);
    assert.equal(JSON.stringify(ended.snapshot), before);
  } finally { reset(); }
});

test("RN-PP-039: pagador com o mesmo documento reutiliza a pessoa e NUNCA altera o proprietário", async () => {
  reset();
  try {
    const tenantId = randomUUID();
    const processId = await makeProcess(tenantId);
    const service = createMemoryProcessPartyService();
    const a = actor(tenantId);
    const owner = await service.register(a, processId, ownerBody);
    const ownerSnapshot = JSON.stringify(owner.role.snapshot);
    const payer = await service.register(a, processId, {
      contacts: [contatoEmail()],
      role: "PAYER",
      display_name: "Pagador Sintética Beta",
      document_type: "CPF",
      document: "52998224725",
      contacts: [{ kind: "PHONE", source: "operator", phone: "11888880000" }],
    });
    assert.equal(payer.party.id, owner.party.id, "mesmo documento válido = mesma pessoa, sem duplicar");
    assert.equal(payer.role.snapshot.displayName, "Pagador Sintética Beta", "retrato do pagador guarda o que foi escrito");
    const listed = await service.list(a, processId);
    const ownerAfter = listed.find((e) => e.role.role === "OWNER")!;
    assert.equal(JSON.stringify(ownerAfter.role.snapshot), ownerSnapshot, "retrato do proprietário intacto");
    assert.equal(ownerAfter.party.displayName, "Pessoa Sintética Alfa", "cadastro do proprietário intacto");
    assert.equal(listed.length, 2);
  } finally { reset(); }
});

test("procurador exige procuração; documento de estrangeiro é aceito sem validação de CPF", async () => {
  reset();
  try {
    const tenantId = randomUUID();
    const processId = await makeProcess(tenantId);
    const service = createMemoryProcessPartyService();
    const a = actor(tenantId);
    await expectReason(
      service.register(a, processId, { contacts: [contatoEmail()], role: "ATTORNEY", display_name: "Procurador Sintético", document_type: "CPF", document: "52998224725" }),
      "procuracao_required",
    );
    const attorney = await service.register(a, processId, { contacts: [contatoEmail()], role: "ATTORNEY", display_name: "Procurador Sintético", document_type: "CPF", document: "11144477735", procuracao_reference: "PROC-2026-0001" });
    assert.equal(attorney.role.snapshot.procuracaoReference, "PROC-2026-0001");
    const foreign = await service.register(a, processId, { contacts: contatosDoProprietario(), role: "OWNER", display_name: "Estrangeiro Sintético", document_type: "FOREIGN", document: "1234", document_country: "A confirmar" });
    assert.equal(foreign.party.documentType, "FOREIGN");
    assert.equal(foreign.role.snapshot.documentKey, "1234");
  } finally { reset(); }
});

test("papel ativo duplicado recusa; encerrado permite novo registro com novo retrato", async () => {
  reset();
  try {
    const tenantId = randomUUID();
    const processId = await makeProcess(tenantId);
    const service = createMemoryProcessPartyService();
    const a = actor(tenantId);
    const first = await service.register(a, processId, ownerBody);
    await expectReason(service.register(a, processId, { ...ownerBody, display_name: "Outro Nome" }), "role_already_active");
    await service.end(a, processId, first.role.id);
    const second = await service.register(a, processId, { ...ownerBody, display_name: "Nome Atualizado" });
    assert.equal(second.role.snapshot.displayName, "Nome Atualizado");
    const listed = await service.list(a, processId);
    assert.equal(listed.length, 2);
    assert.equal(listed.filter((e) => !e.role.endedAt).length, 1);
    assert.equal(listed.find((e) => e.role.id === first.role.id)!.role.snapshot.displayName, "Pessoa Sintética Alfa");
  } finally { reset(); }
});

test("máscara do retrato vale também para procuração e autorização; DTO não expõe valor sem permissão", async () => {
  reset();
  try {
    const tenantId = randomUUID();
    const processId = await makeProcess(tenantId);
    const service = createMemoryProcessPartyService();
    const a = actor(tenantId);
    const attorney = await service.register(a, processId, { contacts: [contatoEmail()], role: "ATTORNEY", display_name: "Procurador Sintético", document_type: "NONE", document_absence_reason: "Documento não apresentado", procuracao_reference: "PROC-2026-0002" });
    const masked = toProcessPartyDto(attorney, false);
    assert.equal(masked.snapshot.procuracaoReference, `${"*".repeat("PROC-2026-0002".length - 3)}002`);
    assert.equal(masked.snapshot.displayName, "P. S.");
    const partyMasked = toPartyDto(attorney.party, false);
    assert.equal(partyMasked.displayName, "P. S.");
  } finally { reset(); }
});
