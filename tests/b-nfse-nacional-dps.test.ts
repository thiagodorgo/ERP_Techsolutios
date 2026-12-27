import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { Request } from "express";

import { FiscalDocumentController } from "../src/modules/fiscal/fiscal-document.controller.js";
import { InMemoryFiscalDocumentRepository, type ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { toFiscalDocumentReadDto, toFiscalDocumentListDto } from "../src/modules/fiscal/fiscal.dto.js";
import { getMemoryFiscalLinkStore, getMemoryFiscalRepositoryForTests } from "../src/modules/fiscal/fiscal.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { parseIssuerSetting } from "../src/modules/fiscal/fiscal.validators.js";

const now = new Date("2026-12-27T12:00:00Z");

function fixture(yardId = "yard", kind: "REMOVAL" | "ADDITIONAL" = "REMOVAL") {
  const repo = new InMemoryFiscalDocumentRepository({
    loadProcess: async () => ({ status: "RELEASED", yardId, removalDocumentNumber: null }),
    loadYard: async () => ({ cityIbgeCode: "3550308" }),
    loadCharge: async (_tenant, _process, id) => ({
      id, kind, totalAmount: "10.01", currency: "BRL", description: null, refDate: null, settledAt: now,
      fiscalOrigin: { kind, serviceCatalogId: null, tariffId: null, billingMode: null },
    }),
  });
  function input(action: string, tenantId = "A", issuerId = "issuer", series: string | null = "23"): ReserveFiscalDocumentInput {
    return {
      tenantId, actorId: "actor", processId: "process", chargeId: action, clientActionId: action, now,
      recipient: {
        role: "OWNER", partyId: "party", displayName: "Tomador sintético", documentType: "CPF", documentKey: "39053344705",
        street: "Rua Teste", number: "1", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01001000", ibgeCode: "3550308",
      },
      classification: {
        id: "service", tenantId, serviceCode: "06.04", description: "Remoção",
        isWithheld: false, isCte: false, status: "ACTIVE", createdBy: "actor", createdAt: now,
      },
      taxRule: {
        id: "rule", tenantId, yardId, scopeType: "YARD", taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5",
        regime: "1", status: "ACTIVE", approvedBy: "actor", approvedAt: now, createdBy: "actor", createdAt: now,
      },
      issuerSetting: {
        id: issuerId, tenantId, scopeType: "TENANT", status: "ACTIVE", credentialSecretRef: "secret://fiscal/teste",
        issuerDocument: issuerId === "issuer" ? "12345678000190" : "12345678000270", issuerMunicipalityCode: "3550308",
        dpsSeries: series ?? undefined, createdBy: "actor", createdAt: now,
      },
    };
  }
  return { repo, input };
}

test("T-NAC-02 numeração consecutiva e replay concorrente conservam a primeira DPS", async () => {
  const { repo, input } = fixture();
  const [left, right] = await Promise.all([repo.reserve(input("one")), repo.reserve(input("one"))]);
  assert.deepEqual([left.replayed, right.replayed].sort(), [false, true]);
  assert.equal(right.document.id, left.document.id);
  assert.equal(right.document.dpsId, left.document.dpsId);
  assert.equal(left.document.dpsId, "DPS355030821234567800019000023000000000000001");
  assert.equal(left.document.dpsNumber, "1");
  assert.equal(left.document.providerCode, "NATIONAL");
  assert.equal(left.document.providerContractVersion, "1.02");
  assert.equal(left.document.serviceSnapshot.amountCents, "1001");
  assert.equal((await repo.reserve(input("two"))).document.dpsNumber, "2");
});

test("T-NAC-07 organização, emissor e série têm contadores próprios", async () => {
  const { repo, input } = fixture();
  await repo.reserve(input("one"));
  assert.equal((await repo.reserve(input("two", "B"))).document.dpsNumber, "1");
  assert.equal((await repo.reserve(input("three", "A", "other"))).document.dpsNumber, "1");
  assert.equal((await repo.reserve(input("four", "A", "issuer", "24"))).document.dpsNumber, "1");
  const sameIssuer = input("five", "A", "issuer", "00023");
  assert.equal((await repo.reserve({
    ...sameIssuer, issuerSetting: { ...sameIssuer.issuerSetting, id: "issuer-new-version" },
  })).document.dpsNumber, "2");
  const newMunicipality = input("six");
  assert.equal((await repo.reserve({
    ...newMunicipality, issuerSetting: { ...newMunicipality.issuerSetting, issuerMunicipalityCode: "3304557" },
  })).document.dpsNumber, "1");
});

test("T-NAC-02 ausência de série e falha de identificação não gravam documento nem consomem número", async () => {
  const { repo, input } = fixture();
  await assert.rejects(repo.reserve(input("one", "A", "issuer", null)), { reason: "dps_series_required" });
  const reservation = input("one");
  await assert.rejects(repo.reserve({
    ...reservation, issuerSetting: { ...reservation.issuerSetting, issuerMunicipalityCode: "0" },
  }), { reason: "invalid_dps" });
  assert.equal(await repo.findByCharge("A", "process", "one"), undefined);
  assert.equal((await repo.reserve(reservation)).document.dpsNumber, "1");
  assert.equal((await repo.reserve(input("one", "A", "issuer", null))).replayed, true);
});

test("T-NAC-02 emissão usa a série do emissor configurado no servidor", async () => {
  const tenantId = randomUUID();
  const actor = { tenantId, userId: "actor", roles: ["finance"], permissions: ["fiscal_documents:issue"] };
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, name: "Pátio fiscal", address: "Rua Teste, 1", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308",
  });
  const { repo, input } = fixture(yard.id, "ADDITIONAL");
  const { taxRule, issuerSetting, recipient } = input("series-source", tenantId);
  const fiscal = getMemoryFiscalRepositoryForTests();
  const classification = await fiscal.createServiceClassification({
    tenantId, createdBy: actor.userId, serviceCode: "06.04", description: "Encargo",
    isCte: false, isWithheld: false, allBranches: true, effectiveFrom: "2020-01-01",
  });
  fiscal.changeMunicipalClassification(actor, classification.id, {
    serviceMunicipalityCode: "3550308", municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/diario/14.01",
  });
  fiscal.changeMunicipalClassification(actor, classification.id, { approvedAt: new Date() });
  await getMemoryFiscalLinkStore().run(actor, (session) =>
    session.saveLink(yard.id, { kind: "ADDITIONAL", serviceCatalogId: null }, classification.id));
  let currentIssuer = issuerSetting;
  const service = new FiscalDocumentService(
    repo,
    {
      list: async () => ({ serviceClassifications: [classification], taxRules: [taxRule], issuerSettings: [currentIssuer] }),
      resolveIssuerSetting: async () => currentIssuer,
    } as never,
    {
      findActiveByRole: async () => [{
        role: "OWNER", partyId: recipient.partyId, snapshot: {
          ...recipient, contacts: [{ ...recipient, kind: "ADDRESS" }],
        },
      }],
    } as never,
    { assertAccess: async () => undefined } as never,
  );
  const target = { processId: "process", chargeId: "series-source" };
  const { document } = await service.issue(actor, target, {
    recipientRole: "OWNER", client_action_id: "series-source", dpsSeries: "99999", dps_number: 100,
  });
  assert.equal(document.dpsSeries, "00023");
  assert.equal(document.dpsNumber, "1");

  currentIssuer = { ...issuerSetting, id: "issuer-new-version", dpsSeries: "00042" };
  const replay = await service.issue(actor, target, { recipientRole: "OWNER", client_action_id: "series-source" });
  assert.equal(replay.replayed, true);
  assert.equal(replay.document.dpsId, document.dpsId);
  await assert.rejects(service.issue(actor, { ...target, chargeId: "different-charge" }, {
    recipientRole: "OWNER", client_action_id: "series-source",
  }), { reason: "idempotency_conflict" });
});

test("T-NAC-02 configuração fiscal normaliza a série e rejeita valor inválido", () => {
  const body = {
    scopeType: "TENANT", issuerDocument: "12345678000190", effectiveFrom: "2026-01-01",
    issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/teste",
  };
  assert.equal(parseIssuerSetting({ ...body, dps_series: "23" }).dpsSeries, "00023");
  assert.throws(() => parseIssuerSetting({ ...body, dps_series: "ZZ" }));
});

test("CA-02 emissão, leitura, lista e auditoria omitem XML e digest", async (t) => {
  const { repo, input } = fixture();
  const result = await repo.reserve(input("privacy"));
  const privateDocument = { ...result.document, providerXml: "<DPS>privado</DPS>", providerXmlSha256: "private-digest" };
  const controller = new FiscalDocumentController(async () => ({
    issue: async () => ({ ...result, document: privateDocument }),
  }) as unknown as FiscalDocumentService);
  const audit = t.mock.method(controller as unknown as {
    audit: (request: Request, action: string, id: string, metadata: unknown) => Promise<void>;
  }, "audit", async () => {});
  const request = {
    tenantContext: { tenantId: "A", userId: "actor" },
    params: { processId: "process", chargeId: "privacy" },
  } as unknown as Request;

  const issued = await controller.issue(request);
  const read = toFiscalDocumentReadDto(privateDocument);
  const listed = toFiscalDocumentListDto({ ...privateDocument, canOpen: true });
  assert.equal(issued.data.id, privateDocument.id);
  assert.equal(audit.mock.callCount(), 1);
  assert.deepEqual(audit.mock.calls[0]?.arguments.slice(1), [
    "fiscal.document.issue_requested", privateDocument.id, { status: "DRAFT", replayed: false },
  ]);
  assert.doesNotMatch(JSON.stringify([issued, read, listed]), /xml|privado|private-digest/i);
});

test("T-NAC-02 reinicialização da memória reinicia também a sequência", async () => {
  const { repo, input } = fixture();
  await repo.reserve(input("one"));
  repo.reset();
  assert.equal((await repo.reserve(input("two"))).document.dpsNumber, "1");
});
