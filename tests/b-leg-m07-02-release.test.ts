import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { projectNfseReleasePending, readNfseReleasePending } from "../src/modules/fiscal/nfse-release-pending.js";

const now = new Date("2026-12-28T08:00:00Z");
const eligible = { id: "charge", kind: "DAILY", amountCents: 101n, settled: true } as const;
const common = {
  processId: "common",
  yardId: "yard",
  status: "RELEASED",
  release: { id: "release", kind: "STANDARD", status: "COMPLETED", releasedAt: now },
  releaseEvent: { releaseId: "release" },
  charges: [eligible],
};

test("T-10A · revogação após saída retira a pendência histórica da restituição", async () => {
  const reader = {
    impoundProcess: {
      findMany: async () => [{
        id: common.processId, yard_id: common.yardId, status: common.status,
        releases: [{ ...common.release, released_at: now, authority_reversals: [{ id: "revocation" }] }],
        events: [{ payload: common.releaseEvent }],
        charges: [{ id: eligible.id, kind: eligible.kind, total_amount: { toFixed: () => "1.01" }, settled_at: now, fiscal_documents: [] }],
      }],
    },
  } as unknown as ReadClient;
  assert.deepEqual(await readNfseReleasePending(reader, { tenantId: "tenant", yardIds: ["yard"] }, now), {
    pending: [], inconclusive: [],
  });
});

test("T-10A · saída judicial antiga com status RELEASED não vira restituição comum", () => {
  const judicial = { ...common, processId: "judicial-legacy", release: null, releaseEvent: null };
  assert.deepEqual(projectNfseReleasePending([judicial], now), { pending: [], inconclusive: [] });
});

test("T-10A · só o ato comum consumado dá pendência por encargo; evento divergente fica inconclusivo", () => {
  const result = projectNfseReleasePending([
    common,
    { ...common, processId: "judicial-current", status: "RELEASED_BY_COURT" },
    { ...common, processId: "reversal", status: "ACTIVE_CUSTODY" },
    { ...common, processId: "repair", status: "RELEASED_FOR_REPAIR", release: { ...common.release, kind: "FOR_REPAIR" } },
    { ...common, processId: "incomplete", release: { ...common.release, releasedAt: null } },
    { ...common, processId: "without-event", releaseEvent: null },
    { ...common, processId: "wrong-id", releaseEvent: { releaseId: "old" } },
    { ...common, processId: "missing-id", releaseEvent: {} },
    {
      ...common,
      processId: "ineligible",
      charges: [
        { ...eligible, kind: "ADJUSTMENT", settled: false },
        { ...eligible, amountCents: 0n },
        { ...eligible, settled: false },
      ],
    },
  ], now);
  assert.deepEqual(result.pending, [{
    processId: "common", yardId: "yard", releaseId: "release", releasedAt: now,
    chargeId: "charge", amountCents: 101n, situation: "to_issue",
  }]);
  assert.deepEqual(result.inconclusive, ["wrong-id", "missing-id"].map((processId) => ({
    processId, yardId: "yard", releaseId: "release",
  })));
});

type ReadClient = Parameters<typeof readNfseReleasePending>[0];

test("T-10A · a fila do resumo só conta encargo sem documento comprovado pelo ato de restituição", async () => {
  const { buildNfseSummary } = await import("../src/modules/fiscal/nfse-read.service.js");
  const releasedAt = new Date("2026-12-27T12:00:00Z");
  const source = (pending: readonly { processId: string; chargeId: string }[]) => ({
    yards: [{ yardId: "yard", yardName: "Pátio" }],
    processes: [{
      processId: "process", yardId: "yard", releasedAt,
      charges: [{
        charge: { id: "charge", kind: "ADDITIONAL", totalAmount: "10.00", settledAt: releasedAt, currency: "BRL", description: null, refDate: null },
        isCte: false,
      }],
      documents: [],
    }],
    lockedYards: 0,
    pending,
  });
  // Ato não comprovado (fila vazia): o encargo sem documento fica FORA da fila "A emitir".
  assert.deepEqual(buildNfseSummary(source([]), now).kpis.toIssue, { processes: 0, notes: 0 });
  // Ato comprovado pelo leitor canônico: o encargo entra uma vez.
  assert.deepEqual(
    buildNfseSummary(source([{ processId: "process", chargeId: "charge" }]), now).kpis.toIssue,
    { processes: 1, notes: 1 },
  );
});

test("T-10A · consume pela rota; a falha de leitura e a repetição preservam o ato e os encargos", async () => {
  await withFiscalRelease(async ({ consume, readPending, releaseEvents, chargeIds, summary }) => {
    assert.deepEqual((await readPending()).pending, []);
    assert.deepEqual((await summary()).body.data.kpis.toIssue, { processes: 0, notes: 0 });
    const consumed = await consume();
    assert.equal(consumed.status, 200, JSON.stringify(consumed.body));

    // A fila "A emitir" exposta na rota de leitura vem do leitor canônico: uma linha por encargo elegível.
    const exposed = await summary();
    assert.equal(exposed.status, 200, JSON.stringify(exposed.body));
    assert.deepEqual(exposed.body.data.kpis.toIssue, { processes: 1, notes: chargeIds.length });
    assert.deepEqual((await summary()).body.data.kpis.toIssue, exposed.body.data.kpis.toIssue);

    const first = await readPending();
    assert.deepEqual(first.pending.map((line) => line.chargeId).sort(), [...chargeIds].sort());
    assert.equal(new Set(first.pending.map((line) => line.releaseId)).size, 1);
    await assert.rejects(readPending(new Error("falha de leitura simulada")), /falha de leitura simulada/);

    const repeat = await consume();
    assert.equal(repeat.status, 404, JSON.stringify(repeat.body));
    assert.deepEqual(await readPending(), first);
    assert.equal((await releaseEvents()).length, 1);
  });
});

test("T-10B · leitura e dois ciclos fiscais preservam série e documentos até POST autorizado", async () => {
  await withFiscalRelease(async ({ consume, post, readPending, chargeIds, balance, fiscalCycle, getEligibility, findDocument }) => {
    assert.equal((await consume()).status, 200);
    assert.equal((await getEligibility(chargeIds[0]!)).status, 200);
    const before = balance();
    assert.deepEqual(before, { documents: 0, events: 0, series: [], issueCalls: 0, lookups: 0 });
    assert.equal((await readPending()).pending.length, chargeIds.length);
    assert.deepEqual(balance(), before, "a primeira leitura não reserva antes do POST");
    await fiscalCycle();
    assert.equal((await consume()).status, 404);
    assert.equal((await readPending()).pending.length, chargeIds.length);
    await fiscalCycle();
    assert.deepEqual(balance(), before, "nenhuma reserva/expedição antes do POST autorizado");

    const path = `/charges/${chargeIds[0]}/nfse`;
    const body = { recipientRole: "OWNER", client_action_id: randomUUID() };
    const issued = await post(path, body);
    assert.equal(issued.status, 202, JSON.stringify(issued.body));
    assert.equal(issued.body.data.status, "DRAFT");
    const replay = await post(path, body);
    assert.equal(replay.status, 202, JSON.stringify(replay.body));
    assert.equal(replay.body.data.id, issued.body.data.id);
    assert.equal(balance().documents, 1);
    assert.deepEqual(balance().series, [1n]);
    assert.equal(balance().issueCalls, 0);
    assert.deepEqual((await readPending()).pending.map((line) => line.chargeId), chargeIds.slice(1));
    await fiscalCycle();
    await fiscalCycle();
    assert.equal(balance().documents, 1);
    assert.equal((await findDocument(chargeIds[0]!))?.status, "REJECTED");
    assert.deepEqual(balance().series, [1n]);
    assert.equal(balance().issueCalls, 1);
  });
});

test("T-10C · POST fiscal aplica as duas permissões e o pátio antes de reservar", async () => {
  await withFiscalRelease(async ({ consume, post, chargeIds, balance, fiscalCycle }, { canIssue, outsideYard }) => {
    assert.equal((await consume()).status, 200);
    const path = `/charges/${chargeIds[0]}/nfse`;
    const before = balance();
    const body = () => ({ recipientRole: "OWNER", client_action_id: randomUUID() });

    for (const permissions of [
      ["fiscal_documents:read"],
      ["fiscal_documents:issue"],
      ["screen:patios:processo:nfse"],
    ]) {
      const denied = await post(path, body(), permissions);
      assert.equal(denied.status, 403, JSON.stringify(denied.body));
      assert.equal(denied.body.error.reason, "permission_required");
      assert.deepEqual(balance(), before);
    }
    const denied = await post(path, body(), canIssue, outsideYard);
    assert.equal(denied.status, 404, JSON.stringify(denied.body));
    assert.equal(denied.body.error.reason, "process_not_found");
    await fiscalCycle();
    assert.deepEqual(balance(), before);

    const accepted = await post(path, body(), canIssue);
    assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
    await fiscalCycle();
    assert.equal(balance().documents, 1);
    assert.deepEqual(balance().series, [1n]);
    assert.equal(balance().issueCalls, 1);
  });
});

import { recipientForStart } from "./helpers/release-recipient-start.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { resolveActorAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { NfseIssuerPort } from "../src/modules/fiscal/nfse-issuer.port.js";

const canIssue = ["fiscal_documents:issue", "screen:patios:processo:nfse"];
const canRelease = ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"] as const;

async function makeFixture() {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { default: express }, impoundModule, yardModule, chargeModule, releaseModule, fiscalModule, documentsModule,
    partyModule, accountsModule, scopeModule, { createReleaseRouter }, { createFiscalRouter },
    { tenantContextMiddleware }, { createNationalNfseDispatchJobHandler },
  ] = await Promise.all([
    import("express"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/release/release.service.js"),
    import("../src/modules/fiscal/fiscal.service.js"),
    import("../src/modules/fiscal/fiscal-document.service.js"),
    import("../src/modules/parties/process-party.service.js"),
    import("../src/modules/financial-accounts/financial-account.service.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"),
    import("../src/modules/release/release.routes.js"),
    import("../src/modules/fiscal/fiscal.routes.js"),
    import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
    import("../src/modules/fiscal/national-nfse-dispatch.job.js"),
  ]);
  const reset = () => {
    impoundModule.resetImpoundRuntimeForTests();
    chargeModule.resetChargeRuntimeForTests();
    releaseModule.resetReleaseRuntimeForTests();
    partyModule.resetProcessPartyRuntimeForTests();
    fiscalModule.resetFiscalRuntimeForTests();
    documentsModule.resetFiscalDocumentRuntimeForTests();
    scopeModule.resetUserAccessScopeRuntimeForTests();
  };
  reset();

  const tenantId = randomUUID();
  const userId = randomUUID();
  const outsideYard = randomUUID();
  const actor = { tenantId, userId, roles: ["manager"] as const, permissions: canRelease };
  const impound = impoundModule.getMemoryImpoundRepositoryForTests();
  const yards = yardModule.getMemoryYardRepositoryForTests();
  const charges = chargeModule.getMemoryChargeRepositoryForTests();
  const chargeService = chargeModule.createMemoryChargeService();
  const releaseRepo = releaseModule.getMemoryReleaseRepositoryForTests();
  const releaseService = releaseModule.createMemoryReleaseService();
  const fiscalRepo = fiscalModule.getMemoryFiscalRepositoryForTests();
  const fiscal = fiscalModule.createMemoryFiscalService();
  const partyRoles = partyModule.getMemoryProcessPartyRoleRepositoryForTests();
  const documents = documentsModule.getMemoryFiscalDocumentRepositoryForTests();
  const scopes = scopeModule.getMemoryUserAccessScopeStoreForTests();

  const profileId = randomUUID();
  const openedProcess = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria", completedAt: new Date(), actorId: undefined,
  });
  const processId = openedProcess.id;
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: new Date(), actorId: undefined },
    });
  }
  const branchId = randomUUID();
  const yard = await yards.createYard({ tenantId, branchId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308" });
  const otherYard = await yards.createYard({ tenantId, branchId, name: "Pátio Sul", address: "Rua Y, 1", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "S-1" });
  await impound.assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: new Date() });
  for (const [id, yardId] of [[userId, yard.id], [outsideYard, otherYard.id]]) {
    await scopes.replace({ tenantId, userId: id!, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yardId! }] });
  }
  charges.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  releaseRepo.setProfileRequirementsForTests(tenantId, profileId, []);

  const chargeIds: string[] = [];
  for (const amount of ["150.00", "50.00"]) {
    const charge = await charges.createManualCharge({
      tenantId, processId, kind: "ADDITIONAL", description: "Serviço de pátio",
      quantity: "1.00", unitAmount: amount, totalAmount: amount, currency: "BRL", occurredAt: new Date(),
    });
    chargeIds.push(charge.id);
  }
  await releaseService.start(actor, processId, recipientForStart);
  await releaseService.setRecipient(actor, processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  const account = await accountsModule.getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: `Caixa ${randomUUID()}`, kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  await chargeService.settle(actor, processId, {
    account_id: account.id, payment_method: "cash", amount: "200.00", client_action_id: randomUUID(),
  });
  await releaseService.approve(actor, processId, {
    authority_reference: "OFICIO-2026-0001", ...(await attachReleaseDocument(actor, processId)),
  });

  const classification = await fiscalRepo.createServiceClassification({
    tenantId, createdBy: userId, serviceCode: "06.04", description: "Estadia e remoção de veículos",
    isWithheld: false, isCte: false, allBranches: true, effectiveFrom: "2020-01-01",
  });
  Object.assign(classification, {
    status: "ACTIVE", serviceMunicipalityCode: "3550308", municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
  });
  const taxRule = await fiscalRepo.createTaxRule({
    tenantId, createdBy: userId, scopeType: "YARD", yardId: yard.id, taxLevel: "MUNICIPAL",
    taxCode: "ISS", ratePercent: "5", regime: "1",
  });
  Object.assign(taxRule, { status: "ACTIVE", approvedBy: userId, approvedAt: new Date() });
  const issuerSetting = await fiscalRepo.createIssuerSetting({
    tenantId, createdBy: userId, scopeType: "TENANT", issuerDocument: "12345678000190", dpsSeries: "00001",
    issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/teste-local",
  });
  Object.assign(issuerSetting, { status: "ACTIVE" });
  await fiscalModule.getMemoryFiscalLinkStore().run(actor, (session) =>
    session.saveLink(yard.id, { kind: "ADDITIONAL", serviceCatalogId: null }, classification.id));
  await partyRoles.create({
    tenantId, processId, partyId: randomUUID(), role: "OWNER", source: "test",
    snapshot: {
      displayName: "Tomador sintético", documentType: "CPF", documentKey: "39053344705", documents: [],
      contacts: [{
        kind: "ADDRESS", source: "test", street: "Rua das Flores", number: "120", neighborhood: "Centro",
        city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
      }],
      recordedAt: new Date().toISOString(),
    },
  });

  let issueCalls = 0;
  let lookups = 0;
  const issuer: NfseIssuerPort = {
    issue: async () => {
      issueCalls++;
      const reserved = await documents.findByCharge(tenantId, processId, chargeIds[0]!);
      assert.ok(reserved?.dpsId);
      return {
        kind: "rejected", code: "TESTE_EMISSOR_NACIONAL",
      };
    },
    lookupNationalDps: async () => { lookups++; return { found: false }; },
    lookup: async () => { lookups++; return { found: false }; },
    fetchPdf: async () => { throw new Error("ensaio sem PDF"); },
  };
  const yardScope = new documentsModule.FiscalPersonalYardScope(scopes);
  const documentService = new documentsModule.FiscalDocumentService(documents, fiscal, partyRoles, {
    resolveAccessScope: (fiscalActor) => resolveActorAccessScope(scopes, fiscalActor),
    assertAccess: async (fiscalActor, yardId) => {
      if (!await yardScope.canActInYard(fiscalActor, yardId)) throw new Error("pátio fora do alcance");
    },
  }, issuer);

  const fiscalCycle = createNationalNfseDispatchJobHandler({
    channelEnabled: () => true,
    listActiveOrganizations: async () => [tenantId],
    dispatchNextPendingNationalNfse: (id) => documentService.dispatchNextPending(id),
    resolveStalledNationalNfseDispatch: (id) => documentService.resolveStalledDispatch(id),
    scheduleNextCycle: () => {},
  });
  const releaseEvents = async () =>
    (await impound.listEvents(tenantId, processId)).filter((event) => event.type === "RELEASE");
  const readPending = (failure?: Error) => {
    // Adaptador de leitura do ensaio HTTP em memória. A consulta Prisma roda no arquivo -db.
    const findMany = async () => {
      if (failure) throw failure;
      const current = await impound.findProcessById(tenantId, processId);
      assert.ok(current);
      const release = await releaseRepo.findLatestReleaseByProcess(tenantId, processId);
      const pendingCharges = [];
      for (const charge of await charges.listCharges({ tenantId, processId })) {
        if (await documents.findByCharge(tenantId, processId, charge.id)) continue;
        if (await documents.findLatestTerminalByCharge(tenantId, processId, charge.id)) continue;
        pendingCharges.push({
          id: charge.id, kind: charge.kind, total_amount: { toFixed: () => charge.totalAmount },
          settled_at: charge.settledAt ?? null, fiscal_documents: [],
        });
      }
      return [{
        id: processId, yard_id: current.yardId, status: current.status,
        releases: release ? [{ ...release, released_at: release.releasedAt, authority_reversals: [] }] : [],
        events: (await releaseEvents()).slice(-1), charges: pendingCharges,
      }];
    };
    const reader = { impoundProcess: { findMany } } as unknown as ReadClient;
    return readNfseReleasePending(reader, { tenantId, yardIds: [yard.id] }, new Date());
  };
  const persisted = documents as unknown as {
    readonly rows: readonly unknown[];
    readonly events: readonly unknown[];
    readonly sequences: ReadonlyMap<string, bigint>;
  };
  const balance = () => ({
    documents: persisted.rows.length, events: persisted.events.length,
    series: [...persisted.sequences.values()], issueCalls, lookups,
  });

  const app = express();
  app.use(express.json());
  app.use(tenantContextMiddleware);
  app.use("/api/v1", createReleaseRouter(async () => releaseService));
  app.use("/api/v1", createFiscalRouter(async () => fiscal, async () => documentService));
  const findDocument = async (chargeId: string) =>
    await documents.findByCharge(tenantId, processId, chargeId) ??
    await documents.findLatestTerminalByCharge(tenantId, processId, chargeId);
  return { app, reset, tenantId, userId, outsideYard, processId, chargeIds, readPending, releaseEvents, balance, fiscalCycle, findDocument };
}

async function withFiscalRelease(
  run: (http: ReturnType<typeof releaseHttp> & Awaited<ReturnType<typeof makeFixture>>,
    actors: { canIssue: readonly string[]; outsideYard: string }) => Promise<void>,
) {
  const fixture = await makeFixture();
  const server = fixture.app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await run({ ...fixture, ...releaseHttp(baseUrl, fixture) }, { canIssue, outsideYard: fixture.outsideYard });
  } finally {
    try {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    } finally {
      fixture.reset();
    }
  }
}

function releaseHttp(baseUrl: string, fixture: Pick<Awaited<ReturnType<typeof makeFixture>>, "tenantId" | "processId" | "userId">) {
  const request = async (method: string, path: string, permissions: readonly string[], actorId: string, body?: object) => {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${fixture.processId}${path}`, {
      method,
      headers: {
        "content-type": "application/json", "x-tenant-id": fixture.tenantId, "x-user-id": actorId,
        "x-role": "manager", "x-permissions": permissions.join(","),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: await response.json() };
  };
  let releaseVersion: string | undefined;
  return {
    consume: async () => {
      if (releaseVersion === undefined) {
        const current = await request("GET", "/release", canRelease, fixture.userId);
        assert.equal(current.status, 200, JSON.stringify(current.body));
        releaseVersion = current.body.data.version;
        assert.ok(releaseVersion);
      }
      return request("POST", "/release/consume", canRelease, fixture.userId, { expected_version: releaseVersion });
    },
    post: (path: string, body = {}, permissions: readonly string[] = canIssue, actorId: string = fixture.userId) =>
      request("POST", path, permissions, actorId, body),
    summary: async () => {
      const response = await fetch(`${baseUrl}/api/v1/impound-nfse/summary`, {
        headers: {
          "x-tenant-id": fixture.tenantId, "x-user-id": fixture.userId,
          "x-role": "manager", "x-permissions": "fiscal_documents:read",
        },
        signal: AbortSignal.timeout(15_000),
      });
      const body = await response.json() as { data: { kpis: { toIssue: { processes: number; notes: number } } } };
      return { status: response.status, body };
    },
    getEligibility: (chargeId: string) => request("GET", `/charges/${chargeId}/nfse/eligibility`, canIssue, fixture.userId),
  };
}
