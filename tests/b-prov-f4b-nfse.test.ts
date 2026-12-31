import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import type { ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { InMemoryProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";
import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import { AllowMemoryFiscalYardAuthorizer, FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import {
  dispatchNextPendingNfse,
  resolveStalledNfseDispatch,
  readProviderStamp,
  type NfseDispatchDependencies,
} from "../src/modules/fiscal/nfse-dispatch.jobs.js";
import { ClosedNfseIssuer, type NfseIssueRequest, type NfseProviderStamp } from "../src/modules/fiscal/nfse-issuer.port.js";

const now = new Date("2026-12-27T12:00:00.000Z");
const tenantId = "org-test";
const documentId = "00000000-0000-4000-8000-000000000001";
const recipient = {
  role: "OWNER",
  partyId: "party-test",
  displayName: "Tomador de teste",
  documentType: "CPF",
  documentKey: "00000000000",
  street: "Rua de teste",
  number: "1",
  neighborhood: "Centro",
  city: "São Paulo",
  state: "SP",
  postalCode: "01000000",
  ibgeCode: "3550308",
} as const;
const service = {
  serviceCode: "REMOCAO",
  municipalServiceCode: "1601",
  description: "Remoção",
  amountCents: "10000",
  issCents: "200",
  ratePercent: "2",
  regime: "NORMAL",
  taxCode: "1601",
  provisionMunicipalityCode: "3550308",
  issuerMunicipalityCode: "3550308",
  businessDate: "2026-12-27",
  competence: "2026-12",
};

function setup(stamp: NfseProviderStamp | undefined, issuer?: ClosedNfseIssuer, historical = false) {
  const repository = new InMemoryFiscalDocumentRepository();
  const document: FiscalDocument = {
    id: documentId,
    tenantId,
    processId: "process-test",
    chargeId: "charge-test",
    yardId: "yard-test",
    documentType: "NFSE",
    status: "DRAFT",
    totalAmount: "100.00",
    currency: "BRL",
    recipientRole: "OWNER",
    recipientSnapshot: recipient,
    classificationId: "classification-test",
    taxRuleId: "rule-test",
    ...(historical ? {} : { providerConnectionId: "frozen-invoice-connection", provider: "focus_nfe" }),
    issuerSettingId: "issuer-test",
    serviceSnapshot: service,
    actorId: "actor-test",
    clientActionId: "action-test",
    payloadDigest: "digest-test",
    dispatchState: "PENDING",
    createdAt: now,
    updatedAt: now,
  };
  repository.seedDocumentForTests(document);
  const issued: NfseIssueRequest[] = [];
  const consulted: Array<NfseProviderStamp | undefined> = [];
  const dependencies: NfseDispatchDependencies = {
    repository: Object.assign(repository, {
      readProviderStamp: async (leased: FiscalDocument) => {
        assert.equal(leased.providerConnectionId, document.providerConnectionId);
        return stamp;
      },
    }),
    issuer: issuer ?? {
      async issue(request) {
        issued.push(request);
        return { kind: "unknown" };
      },
      async lookup(_stableKey, persisted) {
        consulted.push(persisted);
        return { found: true, externalId: "test-reference" };
      },
      async fetchPdf() {
        return { bytes: new Uint8Array() };
      },
    },
    async buildRequest() {
      return {
        stableKey: `nfse-${document.id}`,
        issuer: { document: "00000000000000", municipalityCode: "3550308", credentialSecretRef: "test-reference" },
        recipient,
        service,
      };
    },
  };

  return {
    repository,
    dispatch: () => dispatchNextPendingNfse(tenantId, dependencies, { now }),
    recover: () => resolveStalledNfseDispatch(tenantId, dependencies, { now }),
    issued,
    consulted,
    read: () => repository.findById(tenantId, document.id),
  };
}

test("T-F4B-04/12 envio e consulta privados levam o vínculo persistido", async () => {
  const stamp = { connectionId: "frozen-invoice-connection", provider: "focus_nfe", environment: "sandbox" } as const;
  const scenario = setup(stamp);
  assert.equal((await scenario.dispatch()).outcome, "unknown");
  assert.equal((await scenario.recover()).outcome, "resolved-by-lookup");
  assert.deepEqual(scenario.issued.map(request => request.providerStamp), [stamp]);
  assert.deepEqual(scenario.consulted, [stamp]);
});

test("T-F4B-07 emissor fechado mantém a nota pendente sem referência externa", async () => {
  const stamp = { connectionId: "frozen-invoice-connection", provider: "focus_nfe", environment: "sandbox" } as const;
  const scenario = setup(stamp, new ClosedNfseIssuer());
  assert.equal((await scenario.dispatch()).outcome, "closed");
  const document = await scenario.read();
  assert.equal(document?.dispatchState, "PENDING");
  assert.equal(document?.status, "DRAFT");
  assert.equal(document?.externalId, undefined);
});

test("T-F4B-08 pedido ao emissor contém só a referência fiscal e o carimbo público", async () => {
  const stamp = { connectionId: "frozen-invoice-connection", provider: "focus_nfe", environment: "sandbox" } as const;
  const scenario = setup(stamp);
  assert.equal((await scenario.dispatch()).outcome, "unknown");
  assert.deepEqual(scenario.issued, [{
    stableKey: `nfse-${documentId}`,
    issuer: { document: "00000000000000", municipalityCode: "3550308", credentialSecretRef: "test-reference" },
    recipient,
    service,
    providerStamp: stamp,
  }]);
});

test("T-F4B-10 configuração inativa barra o despacho antes do envio", async (t) => {
  const stamp = { connectionId: "frozen-invoice-connection", provider: "focus_nfe", environment: "sandbox" } as const;
  const scenario = setup(stamp);
  const draft = await scenario.read();
  assert.ok(draft);
  const fiscalRepository = new InMemoryFiscalRepository();
  const setting = await fiscalRepository.createIssuerSetting({
    tenantId,
    scopeType: "TENANT",
    issuerDocument: "11222333000181",
    issuerMunicipalityCode: "3550308",
    credentialSecretRef: "test-reference",
    createdBy: draft.actorId,
  });
  const repository = Object.assign(new InMemoryFiscalDocumentRepository(), {
    readProviderStamp: async () => stamp,
  });
  repository.seedDocumentForTests({ ...draft, issuerSettingId: setting.id });
  const issuer = new ClosedNfseIssuer();
  const issue = t.mock.method(issuer, "issue");
  const documents = new FiscalDocumentService(
    repository,
    new FiscalService(fiscalRepository),
    new InMemoryProcessPartyRoleRepository(),
    new AllowMemoryFiscalYardAuthorizer(),
    issuer,
  );
  await assert.rejects(documents.dispatchNextPending(tenantId, { now }), { reason: "issuer_setting_not_active" });
  assert.equal(issue.mock.callCount(), 0);
  assert.equal((await repository.findById(tenantId, draft.id))?.dispatchState, "PENDING");
});

test("F4b vínculo gravado indisponível recusa antes de enviar a nota", async () => {
  const scenario = setup(undefined);
  // O despacho devolve "closed" e solta a reserva: a nota continua pendente e o worker segue a fila.
  assert.equal((await scenario.dispatch()).outcome, "closed");
  assert.equal((await scenario.read())?.dispatchState, "PENDING");
  assert.deepEqual(scenario.issued, []);
  assert.deepEqual(scenario.consulted, []);
});

const reserveInput: ReserveFiscalDocumentInput = {
  tenantId, processId: "process-test", chargeId: "charge-test", actorId: "actor-test", clientActionId: "action-reserve",
  now, recipient,
  classification: {
    id: "classification-test", tenantId, serviceCode: "REMOCAO", description: "Remoção",
    municipalServiceCode: "1601", isWithheld: false, isCte: false, status: "ACTIVE", createdBy: "actor-test", createdAt: now,
  },
  taxRule: {
    id: "rule-test", tenantId, scopeType: "YARD", yardId: "yard-test", taxLevel: "MUNICIPAL", taxCode: "ISS",
    ratePercent: "2", regime: "NORMAL", status: "ACTIVE", approvedBy: "actor-test", approvedAt: now, createdBy: "actor-test", createdAt: now,
  },
  issuerSetting: {
    id: "issuer-test", tenantId, scopeType: "TENANT", issuerDocument: "11222333000181",
    dpsSeries: "00001", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret-ref",
    status: "ACTIVE", createdBy: "actor-test", createdAt: now,
  },
};

const assignedConnection = { id: "invoice-yard", provider: "focusnfe", status: "active" };
const defaultConnection = { id: "invoice-default", provider: "plugnotas", status: "active" };

function reservationFixture() {
  let assigned: typeof assignedConnection | null = null;
  let groupDefault: typeof defaultConnection | null = null;
  let replacement: typeof assignedConnection | null = null;
  let privateChannelEnabled = true;
  let adapterAvailable = true;
  let dpsCount = 0;
  let assignmentReads = 0;
  const stored: Prisma.FiscalDocumentUncheckedCreateInput[] = [];
  const key = { version: 1, key: Buffer.alloc(32, 7) };
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("FROM impound_processes")) return [{ status: "RELEASED", yard_id: "yard-test", removal_document_number: null }];
      if (sql.includes("INSERT INTO fiscal_dps_sequences")) return [{ last_number: BigInt(++dpsCount) }];
      throw new Error("Consulta inesperada no dublê de reserva: " + sql);
    },
    yard: { findFirst: async () => ({ id: "yard-test", city_ibge_code: "3550308" }) },
    processCharge: {
      findFirst: async () => ({ id: "charge-test", kind: "REMOVAL", total_amount: 100, currency: "BRL", settled_at: now }),
      findMany: async () => [], // sem ajustes manuais
    },
    yardProviderAssignment: { findFirst: async ({ where }: { where: { tenant_id: string; kind: string; environment: string; yard_id: string } }) => {
      assert.deepEqual(where, { tenant_id: tenantId, kind: "invoice", environment: "sandbox", yard_id: "yard-test", ended_at: null });
      const selected = ++assignmentReads > 1 && replacement ? replacement : assigned;
      return selected ? { connection: selected } : null;
    } },
    providerConnection: { findFirst: async () => groupDefault },
    providerConnectionCredential: { findFirst: async ({ where }: { where: { connection_id: string } }) => {
      const { ciphertext, iv, authTag, keyVersion } = sealProviderCredential("valor-sintético-para-teste", key, {
        tenantId, connectionId: where.connection_id, kind: "api_token", rowId: "credential-test",
      });
      return { id: "credential-test", ciphertext, iv, auth_tag: authTag, key_version: keyVersion };
    } },
    fiscalDocument: {
      findFirst: async () => stored[0] ?? null,
      findMany: async () => [],
      create: async ({ data }: { data: Prisma.FiscalDocumentUncheckedCreateInput }) => { stored.push(data); },
    },
  };
  const client = { $transaction: async (work: (tx: unknown) => unknown) => work(tx) } as unknown as PrismaClient;
  const repository = new PrismaFiscalDocumentRepository(client, {
    hasAdapter: () => adapterAvailable,
    isEnabled: () => privateChannelEnabled,
    keys: { current: () => key, previous: () => null },
  });
  return {
    reserve: () => repository.reserve(reserveInput),
    stored,
    allocated: () => dpsCount,
    assign: (connection: typeof assigned) => { assigned = connection; },
    defaultTo: (connection: typeof groupDefault) => { groupDefault = connection; },
    replaceDuringReservation: (connection: typeof replacement) => { replacement = connection; },
    disable: () => { privateChannelEnabled = false; },
    removeAdapter: () => { adapterAvailable = false; },
  };
}

test("T-F4B-02 reserva grava o provedor de nota do pátio, ou o padrão do grupo, com a origem", async () => {
  for (const source of ["yard", "organization_default"] as const) {
    const fixture = reservationFixture();
    fixture.defaultTo(defaultConnection);
    if (source === "yard") fixture.assign(assignedConnection);
    const expected = source === "yard" ? assignedConnection : defaultConnection;
    const { document } = await fixture.reserve();
    assert.deepEqual([document.providerConnectionId, document.provider, document.providerSource], [expected.id, expected.provider, source]);
    assert.deepEqual(fixture.stored.map(row => [row.provider_connection_id, row.provider, row.provider_source]), [[expected.id, expected.provider, source]]);
    assert.equal(fixture.allocated(), 0);
  }
});

test("T-F4B-03 sem conexão de nota, reserva nacional mantém a DPS e não grava vínculo", async () => {
  const fixture = reservationFixture();
  const { document } = await fixture.reserve();
  assert.equal(document.providerCode, "NATIONAL");
  assert.ok(document.dpsId);
  assert.equal(document.providerConnectionId, undefined);
  assert.equal(fixture.stored[0]?.provider_connection_id ?? null, null);
  assert.equal(fixture.stored[0]?.dps_id, document.dpsId);
  assert.equal(fixture.allocated(), 1);
});

test("F4b atribuição inativa, sem adaptador ou canal privado fechado recusa sem reservar DPS ou documento", async () => {
  for (const issue of ["inactive", "unavailable", "disabled"] as const) {
    const fixture = reservationFixture();
    fixture.assign(issue === "inactive" ? { ...assignedConnection, status: "retired" } : assignedConnection);
    fixture.defaultTo(defaultConnection);
    if (issue === "unavailable") fixture.removeAdapter();
    if (issue === "disabled") fixture.disable();
    await assert.rejects(fixture.reserve(), {
      statusCode: 422,
      reason: { inactive: "yard_provider_not_active", unavailable: "adapter_unavailable", disabled: "private_channel_disabled" }[issue],
    });
    assert.equal(fixture.allocated(), 0);
    assert.deepEqual(fixture.stored, []);
  }
});

test("T-F4B-09 repetição conserva a conexão gravada após troca e fechamento do canal", async () => {
  const fixture = reservationFixture();
  fixture.assign(assignedConnection);
  const first = await fixture.reserve();
  fixture.assign(defaultConnection);
  fixture.disable();
  const repeated = await fixture.reserve();
  assert.deepEqual([repeated.replayed, repeated.document.id, repeated.document.providerConnectionId, repeated.document.providerSource],
    [true, first.document.id, assignedConnection.id, "yard"]);
  assert.equal(fixture.stored.length, 1);
});

test("T-F4B-11 a troca da atribuição entre seleção e gravação deixa a nota sem reserva", async () => {
  const fixture = reservationFixture();
  fixture.assign(assignedConnection);
  fixture.replaceDuringReservation(defaultConnection);
  await assert.rejects(fixture.reserve(), { statusCode: 409, reason: "provider_changed" });
  assert.deepEqual(fixture.stored, []);
  assert.equal(fixture.allocated(), 0);
});

test("F4b nota histórica sem evidência fica retida sem envio nem consulta", async () => {
  const scenario = setup(undefined, undefined, true);
  assert.equal((await scenario.dispatch()).outcome, "closed");
  assert.equal((await scenario.read())?.dispatchState, "UNKNOWN");
  assert.equal((await scenario.recover()).outcome, "closed");
  assert.deepEqual(scenario.issued, []);
  assert.deepEqual(scenario.consulted, []);
});

test("F4b código nacional ou DPS válida identificam nota nacional sem procurar vínculo privado", async () => {
  const scenario = setup(undefined);
  const privateDocument = await scenario.read();
  assert.ok(privateDocument);
  const document = await setup(undefined, undefined, true).read();
  assert.ok(document);
  const dpsId = "DPS355030821234567800019000001000000000000001";
  let reads = 0;
  const repository = { readProviderStamp: async () => { reads++; return undefined; } };
  assert.equal(await readProviderStamp(repository, { ...document, providerCode: "NATIONAL" }), undefined);
  assert.equal(await readProviderStamp(repository, { ...document, dpsId }), undefined);
  await assert.rejects(readProviderStamp(repository, { ...privateDocument, dpsId }), { code: "nfse_dispatch_closed" });
  assert.equal(reads, 0);
});
