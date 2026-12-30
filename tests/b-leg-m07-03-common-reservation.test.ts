import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  confirmCteTransportRoute,
  resolveCteTransportRouteForUse,
  type CTeTransportRouteRepository,
  type StoredCteTransportRoute,
} from "../src/modules/fiscal/cte-transport-route.js";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import type { ScopedNfseIssue } from "../src/modules/fiscal/fiscal-nfse-issue.js";
import { getMemoryFiscalLinkStore, getMemoryFiscalRepositoryForTests } from "../src/modules/fiscal/fiscal.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

const origin = { city: "Origem", uf: "SP", ibge: "3550308" };
const destination = { city: "Destino", uf: "RJ", ibge: "3304557" };

async function fixture() {
  const tenantId = randomUUID();
  const processId = randomUUID();
  const userId = randomUUID();
  const actor = { tenantId, userId, roles: ["manager"], permissions: ["fiscal_documents:issue"] };
  const now = new Date();
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, name: "Pátio", address: "Rua 1", timezone: "America/Sao_Paulo", cityIbgeCode: origin.ibge,
  });
  const fiscal = getMemoryFiscalRepositoryForTests();
  const common = { tenantId, createdBy: userId, approvedBy: userId, approvedAt: now, status: "ACTIVE" as const };
  const classification = await fiscal.createServiceClassification({
    ...common, serviceCode: "06.04", description: "Remoção", isCte: true, isWithheld: false,
    allBranches: true, effectiveFrom: "2020-01-01",
  });
  Object.assign(classification, { status: "ACTIVE" });
  const key = { kind: "ADDITIONAL" as const, serviceCatalogId: null };
  await getMemoryFiscalLinkStore().run(actor, (session) => session.saveLink(yard.id, key, classification.id));

  const routes: StoredCteTransportRoute[] = [];
  const reads: string[] = [];
  const transport: CTeTransportRouteRepository = {
    async lockProcess() { reads.push("lock"); },
    async findLatest(scope) {
      reads.push("read");
      return routes.findLast((row) => row.tenantId === scope.tenantId && row.processId === scope.processId) ?? null;
    },
    async insert(route) { routes.push(route); },
  };
  const confirm = (end: typeof origin) => confirmCteTransportRoute(transport, {
    tenantId, processId, confirmedByUserId: userId, confirmedAt: now, origin, destination: end,
  });
  const chargeId = randomUUID();
  const repository = new InMemoryFiscalDocumentRepository({
    async loadProcess() { return { status: "RELEASED", yardId: yard.id, removalDocumentNumber: null }; },
    async loadYard() { return yard; },
    async loadCharge() {
      return {
        id: chargeId, kind: key.kind, description: "Remoção", totalAmount: "150.00", currency: "BRL",
        refDate: null, settledAt: now, fiscalOrigin: { ...key, billingMode: null, tariffId: null },
      };
    },
  }, transport);
  const partyId = randomUUID();
  const input: ScopedNfseIssue = {
    actor, processId, chargeId,
    attempt: { clientActionId: randomUUID(), recipientRole: "OWNER", reissue: false },
    async assertYard(id) { assert.equal(id, yard.id); },
    async findRecipient() {
      return {
        id: randomUUID(), tenantId, processId, partyId, role: "OWNER", source: "test", effectiveAt: now, createdAt: now,
        snapshot: {
          displayName: "Tomador", documentType: "CPF", documentKey: "39053344705", documents: [],
          contacts: [{
            kind: "ADDRESS", source: "test", street: "Rua 1", number: "1", neighborhood: "Centro",
            city: origin.city, state: origin.uf, postalCode: "01310000", ibgeCode: origin.ibge,
          }],
          recordedAt: now.toISOString(),
        },
      };
    },
    async resolveSettings() {
      return {
        taxRule: {
          ...common, id: randomUUID(), createdAt: now, scopeType: "YARD", yardId: yard.id,
          taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1",
        },
        issuerSetting: {
          ...common, id: randomUUID(), createdAt: now, scopeType: "TENANT", issuerDocument: "12345678000190",
          dpsSeries: "00001", issuerMunicipalityCode: origin.ibge, credentialSecretRef: "secret://fiscal/teste",
        },
      };
    },
  };
  return { repository, transport, input, reads, confirm, classification };
}

test("T-X7-RES-1: a decisão compartilhada aceita a versão vigente e rejeita a anterior", async () => {
  const { transport, confirm } = await fixture();
  const first = await confirm(destination);
  const latest = await confirm({ ...origin, city: "Outra grafia" });
  assert.equal(first.documentType, "CTE");
  assert.equal(latest.documentType, "NFSE");
  assert.equal(latest.route.confirmationVersion, "2");
  assert.deepEqual(await resolveCteTransportRouteForUse(transport, latest.route), latest);
  await assert.rejects(resolveCteTransportRouteForUse(transport, first.route), {
    statusCode: 422, reason: "cte_route_confirmation_mismatch",
  });
});

test("T-X7-RES-2: recusa sem reserva, preserva a primeira DPS do serviço comum e repete a nota original", async () => {
  const { repository, input, reads, confirm, classification } = await fixture();
  const refuse = async (reason: string) => {
    reads.length = 0;
    await assert.rejects(repository.executeIssue(input, false), { statusCode: 422, reason });
    assert.deepEqual(reads, ["read"]);
    await assert.rejects(repository.executeIssue(input, true), { statusCode: 422, reason });
    assert.equal(await repository.findByCharge(input.actor.tenantId, input.processId, input.chargeId), undefined);
  };

  await refuse("cte_route_confirmation_required");
  await confirm(destination);
  await refuse("cte_document_not_supported");
  await confirm(origin);
  await refuse("fiscal_charge_service_required");

  Object.assign(classification, {
    isCte: false, serviceMunicipalityCode: origin.ibge, municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/lei/1",
  });
  reads.length = 0;
  const issued = await repository.executeIssue(input, true);
  assert.equal(issued?.replayed, false);
  assert.equal(issued?.document.dpsNumber, "1");
  assert.deepEqual(reads, []);

  Object.assign(classification, { isCte: true });
  await confirm(destination);
  reads.length = 0;
  for (const write of [false, true]) {
    assert.deepEqual(await repository.executeIssue(input, write), { replayed: true, document: issued?.document });
  }
  assert.deepEqual(reads, []);
});

test("T-NAC-01 reserva: exige adesão municipal antes de consumir a primeira DPS", async () => {
  const { repository, input, classification } = await fixture();
  Object.assign(classification, {
    isCte: false, nationalServiceCode: "060401", serviceMunicipalityCode: origin.ibge,
    municipalServiceCode: "14.01", municipalSourceRef: "https://municipio.example/lei/1",
  });
  const unavailable = { statusCode: 422, reason: "national_issuer_unavailable_for_municipality" };
  await assert.rejects(repository.executeIssue({ ...input, nationalMunicipality: null }, true), unavailable);

  let adhesion: "not_adhered" | "confirmed" = "not_adhered";
  let lookups = 0;
  const scoped: ScopedNfseIssue = {
    ...input,
    nationalMunicipality: {
      requiredParameterNames: ["issRate"],
      port: {
        async lookup(service) {
          lookups++;
          assert.deepEqual(service, { municipalityCode: origin.ibge, nationalTaxCode: "060401" });
          return {
            municipalityCode: origin.ibge,
            adhesion,
            service: { nationalTaxCode: "060401", parameters: { issRate: "5.00" } },
          };
        },
      },
    },
  };
  await assert.rejects(repository.executeIssue(scoped, true), unavailable);
  assert.equal(await repository.findByCharge(input.actor.tenantId, input.processId, input.chargeId), undefined);

  adhesion = "confirmed";
  const reserved = await repository.executeIssue(scoped, true);
  assert.equal(reserved?.document.dpsNumber, "1");

  adhesion = "not_adhered";
  assert.deepEqual(await repository.executeIssue(scoped, true), { replayed: true, document: reserved?.document });
  assert.equal(lookups, 2);
});
