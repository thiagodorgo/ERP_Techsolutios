import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setProcessYardAccount } from "../helpers/grv-patio-conta-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../../src/modules/impound/impound.service.js";
import { createMemoryPartyService, resetPartyRuntimeForTests } from "../../src/modules/parties/party.service.js";
import { createMemoryProcessPartyService, getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests } from "../../src/modules/parties/process-party.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../../src/modules/release/release.service.js";
import type { ReleaseActorContext } from "../../src/modules/release/release.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../../src/modules/tariffs/tariff.service.js";
import { attachReleaseDocument } from "../helpers/release-approval-document.js";
import { contatoEmail, contatosDoProprietario } from "../helpers/pessoa-completa.js";
import { recipientForStart } from "../helpers/release-recipient-start.js";

const { recipient_name: _name, ...recipientContacts } = recipientForStart;

// B-LEG-M08-03 — quem retira entre as pessoas do processo: relação derivada do papel, procuração exigida para
// procurador, terceiro com autorização explícita, quem recebe a nota, isolamento e cadeia sem PII. Fixtures sintéticas.

function actor(tenantId: string): ReleaseActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "impound:update", "release:process", "release:approve", "charging:settle", "parties:read", "parties:create", "parties:read_personal"],
  };
}

// B-LEG-M03-04a: o ato de quitação passou a exigir corpo completo (conta + meio + valor + client_action_id).
// Helper de reparo: quita INTEGRALMENTE o devido do processo com conta caixa criada na hora (memória).
async function quitFull(
  charge: ReturnType<typeof createMemoryChargeService>,
  tenantId: string,
  processId: string,
  who: ReleaseActorContext,
) {
  const due = await charge.getSettleableDueCents(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: `Caixa do balcão ${randomUUID()}`,
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id); // GRV-PI CA-05: só arranjo
  return charge.settle(who, processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}
function partyActor(tenantId: string) {
  return { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["parties:read", "parties:create", "parties:update", "parties:read_personal", "impound:read", "impound:update"] } as never;
}

function reset(): string {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  return randomUUID();
}

async function makeActiveProcess(tenantId: string): Promise<{ processId: string; dailyServiceCatalogId: string }> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const arrivedAt = new Date(Date.now() - 2 * 86_400_000);
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: arrivedAt,
    actorId: undefined,
  });
  // Desde o B-LEG-M01-03 (#676, A-02) a remoção concluída abre o processo Em remoção (IN_REMOVAL); a chegada ao
  // pátio (IN_REMOVAL→RECEPTION, que fixa entered_at) é um passo separado. Mesmo molde de tests/release.test.ts.
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: arrivedAt, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: priceTable.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40, currency: "BRL", origin: "test", status: "active" });
  return { processId: process.id, dailyServiceCatalogId };
}

async function addRemoval(tenantId: string, processId: string): Promise<void> {
  await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { reason?: string }).reason === reason, `expected reason ${reason}`);
}

const ownerInput = { contacts: contatosDoProprietario(), role: "OWNER", display_name: "Proprietário Sintético Alfa", document_type: "CPF", document: "52998224725" };

test("quem retira escolhido entre as pessoas do processo: retrato preenchido da pessoa e relação derivada do papel", async () => {
  const tenantId = reset();
  try {
    const { processId } = await makeActiveProcess(tenantId);
    const who = actor(tenantId);
    const parties = createMemoryProcessPartyService();
    const owner = await parties.register(partyActor(tenantId), processId, ownerInput);
    const release = createMemoryReleaseService();
    const started = await release.start(who, processId, { ...recipientContacts, recipient_party_id: owner.party.id });
    assert.equal(started.release.recipientPartyId, owner.party.id);
    assert.equal(started.release.recipientName, "Proprietário Sintético Alfa");
    assert.equal(started.release.recipientDocument, "52998224725");
    assert.equal(started.release.recipientRelationship, "OWNER");
    // Troca para condutor via setRecipient (papel DRIVER da mesma pessoa em outro processo não vale).
    const driver = await parties.register(partyActor(tenantId), processId, { contacts: [contatoEmail()], role: "DRIVER", display_name: "Condutor Sintético Beta", document_type: "CPF", document: "11144477735" });
    const updated = await release.setRecipient(who, processId, { ...recipientContacts, recipient_party_id: driver.party.id });
    assert.equal(updated.recipientRelationship, "DRIVER");
    assert.equal(updated.recipientName, "Condutor Sintético Beta");
    assert.equal(updated.recipientPartyId, driver.party.id);
  } finally { reset(); }
});

test("procurador: procuração no retrato libera; sem procuração o backend recusa (422)", async () => {
  const tenantId = reset();
  try {
    const { processId } = await makeActiveProcess(tenantId);
    const who = actor(tenantId);
    const parties = createMemoryProcessPartyService();
    const release = createMemoryReleaseService();
    await release.start(who, processId, recipientForStart);
    const attorney = await parties.register(partyActor(tenantId), processId, { contacts: [contatoEmail()], role: "ATTORNEY", display_name: "Procurador Sintético", document_type: "CPF", document: "11144477735", procuracao_reference: "PROC-2026-0001" });
    const ok = await release.setRecipient(who, processId, { ...recipientContacts, recipient_party_id: attorney.party.id });
    assert.equal(ok.recipientRelationship, "ATTORNEY");
    // Papel ATTORNEY sem procuração no retrato (inserido direto no repositório) → a liberação recusa mesmo assim.
    const bare = await parties.register(partyActor(tenantId), processId, { contacts: [contatoEmail()], role: "ATTORNEY", display_name: "Procurador Sem Procura", document_type: "CPF", document: "39053344705", procuracao_reference: "PROC-X" });
    await getMemoryProcessPartyRoleRepositoryForTests().create({
      tenantId, processId, partyId: bare.party.id, role: "ATTORNEY",
      snapshot: { displayName: "Procurador Sem Procura", documentType: "CPF", documentKey: "39053344705", documents: [], contacts: [], recordedAt: new Date().toISOString() },
      source: "operator",
    });
    // encerra o papel COM procuração para cair no papel sem procuração
    await parties.end(partyActor(tenantId), processId, attorney.role.id);
    await parties.end(partyActor(tenantId), processId, bare.role.id);
    await expectReason(release.setRecipient(who, processId, { recipient_party_id: bare.party.id }), "procuracao_required");
  } finally { reset(); }
});

test("terceiro fora das pessoas do processo exige autorização explícita e vira papel RECIPIENT com retrato", async () => {
  const tenantId = reset();
  try {
    const { processId } = await makeActiveProcess(tenantId);
    const who = actor(tenantId);
    const release = createMemoryReleaseService();
    await release.start(who, processId, recipientForStart);
    const stranger = await createMemoryPartyService().create(partyActor(tenantId), { kind: "PERSON", display_name: "Terceiro Sintético", document_type: "CPF", document: "39053344705", documents: [], contacts: [contatoEmail()], kinds: [] });
    await expectReason(release.setRecipient(who, processId, { recipient_party_id: stranger.id }), "third_party_authorization_required");
    const ok = await release.setRecipient(who, processId, { ...recipientContacts, recipient_party_id: stranger.id, recipient_authorization: "AUT-2026-0001" });
    assert.equal(ok.recipientRelationship, "THIRD_PARTY");
    assert.equal(ok.recipientPartyId, stranger.id);
    const roles = await getMemoryProcessPartyRoleRepositoryForTests().findActiveByParty(tenantId, processId, stranger.id);
    assert.equal(roles.length, 1);
    assert.equal(roles[0]!.role, "RECIPIENT");
    assert.equal(roles[0]!.snapshot.authorization, "AUT-2026-0001");
    assert.equal(roles[0]!.source, "release");
  } finally { reset(); }
});

test("quem recebe a nota: exige papel ativo correspondente; valor inválido recusa; persiste a escolha", async () => {
  const tenantId = reset();
  try {
    const { processId } = await makeActiveProcess(tenantId);
    const who = actor(tenantId);
    const release = createMemoryReleaseService();
    await release.start(who, processId, recipientForStart);
    await expectReason(release.setRecipient(who, processId, { invoice_recipient: "OWNER" }), "invoice_recipient_role_missing");
    await expectReason(release.setRecipient(who, processId, { invoice_recipient: "PAYER" }), "invalid_invoice_recipient");
    const parties = createMemoryProcessPartyService();
    const owner = await parties.register(partyActor(tenantId), processId, ownerInput);
    const ok = await release.setRecipient(who, processId, { ...recipientContacts, recipient_party_id: owner.party.id, invoice_recipient: "OWNER" });
    assert.equal(ok.invoiceRecipientRole, "OWNER");
    // A escolha sobrevive a um setRecipient seguinte sem o campo.
    const again = await release.setRecipient(who, processId, { ...recipientContacts, recipient_party_id: owner.party.id });
    assert.equal(again.invoiceRecipientRole, "OWNER");
  } finally { reset(); }
});

test("pessoa de outra organização nunca é aceita como quem retira (isolamento)", async () => {
  const tenantId = reset();
  const otherTenant = randomUUID();
  try {
    const { processId } = await makeActiveProcess(tenantId);
    const who = actor(tenantId);
    const release = createMemoryReleaseService();
    await release.start(who, processId, recipientForStart);
    const other = await createMemoryProcessPartyService().register(partyActor(otherTenant), await makeActiveProcess(otherTenant).then((c) => c.processId), ownerInput);
    await expectReason(release.setRecipient(who, processId, { recipient_party_id: other.party.id }), "recipient_party_not_found");
    await expectReason(release.setRecipient(who, processId, { recipient_party_id: randomUUID() }), "recipient_party_not_found");
  } finally { reset(); }
});

test("consumação com quem retira por pessoa: comprovante persiste e a cadeia NÃO leva PII", async () => {
  const tenantId = reset();
  try {
    const { processId } = await makeActiveProcess(tenantId);
    await addRemoval(tenantId, processId);
    const who = actor(tenantId);
    const parties = createMemoryProcessPartyService();
    const owner = await parties.register(partyActor(tenantId), processId, ownerInput);
    const release = createMemoryReleaseService();
    const charge = createMemoryChargeService();
    await release.start(who, processId, { ...recipientContacts, recipient_party_id: owner.party.id, invoice_recipient: "OWNER" });
    await release.setRecipient(who, processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
    await quitFull(charge, tenantId, processId, who);
    await release.approve(who, processId, { authority_reference: "OFICIO-2026-0042", ...(await attachReleaseDocument(who, processId)) });
    const consumed = await release.consume(who, processId);
    assert.equal(consumed.release.status, "COMPLETED");
    assert.equal(consumed.release.recipientPartyId, owner.party.id);
    assert.equal(consumed.release.recipientName, "Proprietário Sintético Alfa");
    assert.equal(consumed.release.invoiceRecipientRole, "OWNER");
    assert.ok(consumed.release.releasedAt);
    const events = await getMemoryImpoundRepositoryForTests().listEvents(tenantId, processId);
    const releaseEvent = events.find((event) => event.type === "RELEASE");
    assert.ok(releaseEvent);
    const serialized = JSON.stringify(releaseEvent!.payload);
    assert.equal(serialized.includes("Proprietário Sintético"), false, "RELEASE payload sem nome");
    assert.equal(serialized.includes("52998224725"), false, "RELEASE payload sem documento");
  } finally { reset(); }
});

test("texto livre continua funcionando (compatibilidade): sem recipient_party_id nada muda", async () => {
  const tenantId = reset();
  try {
    const { processId } = await makeActiveProcess(tenantId);
    const who = actor(tenantId);
    const release = createMemoryReleaseService();
    const started = await release.start(who, processId, { ...recipientContacts, recipient_name: "Maria Sintética", recipient_document: "***", recipient_relationship: "OWNER" });
    assert.equal(started.release.recipientName, "Maria Sintética");
    assert.equal(started.release.recipientRelationship, "OWNER");
    assert.equal(started.release.recipientPartyId, undefined);
    assert.equal(started.release.invoiceRecipientRole, undefined);
  } finally { reset(); }
});
