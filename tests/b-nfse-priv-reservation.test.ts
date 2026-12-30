import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFiscalDocumentRepository, type ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";

const now = new Date("2026-12-30T12:00:00Z");
function fixture() {
  const repository = new InMemoryFiscalDocumentRepository({
    loadProcess: async () => ({ status: "RELEASED", yardId: "yard-test", removalDocumentNumber: null }),
    loadYard: async () => ({ cityIbgeCode: "3550308" }),
    loadCharge: async (_org, _process, id) => ({ id, kind: "ADDITIONAL", totalAmount: "123.45", currency: "BRL", description: null, refDate: null, settledAt: now }),
  });
  const input: ReserveFiscalDocumentInput = {
    tenantId: "org-test", actorId: "actor-test", processId: "process-test", chargeId: "charge-test", clientActionId: "action-test", now,
    recipient: { role: "OWNER", partyId: "party-test", displayName: "Empresa de teste", documentType: "CNPJ", documentKey: "00000000000191", street: "Rua de teste", number: "1", neighborhood: "Centro", city: "Cidade de teste", state: "SP", postalCode: "01000000", ibgeCode: "3550308" },
    classification: { id: "classification-test", tenantId: "org-test", serviceCode: "010101", municipalServiceCode: "1.01", description: "Serviço de teste", isWithheld: false, isCte: false, status: "ACTIVE", createdBy: "actor-test", createdAt: now },
    taxRule: { id: "rule-test", tenantId: "org-test", yardId: "yard-test", scopeType: "YARD", taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "2", regime: "1", status: "ACTIVE", approvedBy: "actor-test", approvedAt: now, createdBy: "actor-test", createdAt: now },
    issuerSetting: { id: "setting-test", tenantId: "org-test", scopeType: "TENANT", issuerDocument: "00000000000191", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://test", dpsSeries: "1", status: "ACTIVE", createdBy: "actor-test", createdAt: now },
  };
  return { repository, input };
}

test("T-OFF-01 privada desligada recusa antes de gravar documento ou consumir número", async () => {
  const { repository, input } = fixture();
  for (const [providerCode, providerContractVersion] of [["FOCUSNFE", "focus-v2"], ["NFEIO", "nfeio-v1"], ["PLUGNOTAS", "2.4.2"]] as const) {
    await assert.rejects(repository.reserve({ ...input, issuerSetting: { ...input.issuerSetting, providerCode, providerContractVersion, providerEnvironment: "sandbox", providerRoute: "municipal", providerEmitterId: "company-test" } }), { reason: "private_channel_disabled" });
    assert.equal(await repository.findByCharge(input.tenantId, input.processId, input.chargeId), undefined);
  }
  const national = await repository.reserve(input);
  assert.equal(national.document.providerCode, "NATIONAL");
  assert.equal(national.document.dpsNumber, "1");
});

test("T-AUD-09 rejeição privada grava motivo em português sem copiar resposta externa", async () => {
  const { repository, input } = fixture();
  await repository.reserve(input);
  const leased = await repository.leaseNextPending(input.tenantId, input.now, 30000);
  assert.ok(leased);
  const result = await repository.markRejected(input.tenantId, leased.id, "private_provider_rejected", input.now, leased.dispatchGeneration!);
  assert.equal(result?.status, "REJECTED");
  assert.equal(result?.rejectionMessage, "O provedor recusou a nota. Confira os dados fiscais com o contador.");
});
