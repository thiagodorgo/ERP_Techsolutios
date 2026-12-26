import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { createMemoryPartyService, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { createMemoryProcessPartyService, resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { PartyError, type PartyActor } from "../src/modules/parties/party.types.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F12, T-30) — pessoa nova: documento (ou o motivo escrito da falta) e um contato;
// proprietário que nasce no processo também precisa do endereço com CEP. Pessoa já cadastrada segue
// operando. CPF 52998224725 é o exemplo público de dígito verificador.
// -----------------------------------------------------------------------------------------------

const telefone = { kind: "PHONE", source: "operator", phone: "11999990000" };
const endereco = { kind: "ADDRESS", source: "operator", street: "Rua Exemplo", city: "Cidade", state: "SP", postal_code: "01001000", ibge_code: "3550308" };
const completo = { kind: "PERSON", display_name: "Pessoa Sintética", document_type: "CPF", document: "52998224725", contacts: [telefone] };

function actor(): PartyActor {
  return { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"], permissions: ["parties:create", "parties:read", "impound:update"] } as PartyActor;
}

const recusa = (reason: string) => (e: unknown) => e instanceof PartyError && e.statusCode === 422 && e.reason === reason;

function reset() {
  resetImpoundRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
}

test("T-30a: sem documento e sem motivo → 422 document_absence_reason; com motivo entra e o motivo fica escrito", async () => {
  reset();
  const service = createMemoryPartyService();
  const ctx = actor();
  const semDocumento = { ...completo, document_type: "NONE", document: undefined };
  await assert.rejects(() => service.create(ctx, semDocumento), recusa("document_absence_reason"));
  const party = await service.create(ctx, { ...semDocumento, document_absence_reason: "Perdeu o documento" });
  assert.match(party.notes ?? "", /Sem documento: Perdeu o documento/);
  assert.equal(party.identityConfidence, "PROVISIONAL");
  assert.equal((await service.list(ctx, {})).length, 1);
});

test("T-30b: sem telefone nem e-mail → 422 party_contact_required (endereço não é contato)", async () => {
  reset();
  const service = createMemoryPartyService();
  const ctx = actor();
  await assert.rejects(() => service.create(ctx, { ...completo, contacts: [] }), recusa("party_contact_required"));
  await assert.rejects(() => service.create(ctx, { ...completo, contacts: [endereco] }), recusa("party_contact_required"));
  assert.equal((await service.list(ctx, {})).length, 0);
  await service.create(ctx, { ...completo, contacts: [{ kind: "EMAIL", source: "operator", email: "a@example.invalid" }] });
});

test("T-30c: proprietário que nasce no processo precisa do endereço com CEP; pessoa já cadastrada entra sem", async () => {
  reset();
  const ctx = actor();
  const service = createMemoryProcessPartyService();
  const processo = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId: ctx.tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade", unidentifiedReason: "Sem placa", completedAt: new Date(), actorId: undefined,
  });
  const novo = { role: "OWNER", ...completo };
  await assert.rejects(() => service.register(ctx, processo.id, novo), recusa("party_address_required"));
  await assert.rejects(
    () => service.register(ctx, processo.id, { ...novo, contacts: [telefone, { ...endereco, postal_code: "" }] }),
    recusa("party_address_required"),
  );
  assert.equal((await createMemoryPartyService().list(ctx, {})).length, 0);
  // condutor não é notificado: não exige endereço
  await service.register(ctx, processo.id, { ...novo, role: "DRIVER" });
  // a mesma pessoa, já cadastrada, vira proprietária sem o endereço (a operação nunca é recusada)
  const dono = await service.register(ctx, processo.id, novo);
  assert.equal(dono.role.role, "OWNER");
});
