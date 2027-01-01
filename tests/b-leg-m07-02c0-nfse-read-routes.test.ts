import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

test("T-21–26 · GET da ficha fiscal concilia a guia e usa a fonte fiscal", async (t) => {
  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const { createMemoryChargeService, getMemoryChargeRepositoryForTests } = await import("../src/modules/charging/charge.service.js");
  const { createMemoryReleaseService, getMemoryReleaseRepositoryForTests } = await import("../src/modules/release/release.service.js");
  const { getMemoryFinancialAccountRepositoryForTests } = await import("../src/modules/financial-accounts/financial-account.service.js");
  const { getMemoryFiscalLinkStore, getMemoryFiscalRepositoryForTests } = await import("../src/modules/fiscal/fiscal.service.js");
  const { getMemoryFiscalDocumentRepositoryForTests, setMemoryNfseIssuerForTests } = await import("../src/modules/fiscal/fiscal-document.service.js");
  const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../src/modules/parties/process-party.service.js");

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Fiscal", modules: ["patios"] });
  const { id: tenantId } = tenant;
  const userId = randomUUID();
  const actor: ChargeActorContext = {
    tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"],
  };
  const impound = getMemoryImpoundRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const release = createMemoryReleaseService();
  const branchId = randomUUID();
  const yard = await yards.createYard({ tenantId, branchId, name: "Pátio fiscal", address: "Rua Um", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const fiscal = getMemoryFiscalRepositoryForTests();
  const classification = await fiscal.createServiceClassification({
    tenantId, createdBy: userId, serviceCode: "06.04", description: "Estadia", isWithheld: false,
    isCte: false, allBranches: true, effectiveFrom: "2020-01-01",
  });
  Object.assign(classification, {
    status: "ACTIVE", serviceMunicipalityCode: "3550308", municipalServiceCode: "14.01",
    municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
  });
  const cte = await fiscal.createServiceClassification({
    tenantId, createdBy: userId, serviceCode: "08.01", description: "Transporte", isWithheld: false,
    isCte: true, allBranches: true, effectiveFrom: "2020-01-01",
  });
  await getMemoryFiscalLinkStore().run(actor, async (session) => {
    await session.saveLink(yard.id, { kind: "ADDITIONAL", serviceCatalogId: null }, classification.id);
    await session.saveLink(yard.id, { kind: "REMOVAL", serviceCatalogId: null }, cte.id);
  });

  async function seed(withNote: string, withoutNote: string, complete: boolean) {
    const profileId = randomUUID();
    const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
      tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade",
      unidentifiedReason: "Vistoria", completedAt: new Date(), actorId: undefined,
    });
    for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
      await impound.applyTransition({
        tenantId, processId: process.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
        event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: new Date(), actorId: undefined },
      });
    }
    const spot = await yards.createSpot({ tenantId, areaId: area.id, code: randomUUID() });
    await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: new Date() });
    charges.setProfileForTests(tenantId, profileId, {
      scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
    });
    getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
    const [service, transport] = await Promise.all([
      charges.createManualCharge({
        tenantId, processId: process.id, kind: "ADDITIONAL", description: "Estadia",
        quantity: "1.00", unitAmount: withNote, totalAmount: withNote, currency: "BRL", occurredAt: new Date(),
      }),
      charges.createManualCharge({
        tenantId, processId: process.id, kind: "REMOVAL", description: "Transporte",
        quantity: "1.00", unitAmount: withoutNote, totalAmount: withoutNote, currency: "BRL", occurredAt: new Date(),
      }),
    ]);
    if (complete) {
      const account = await getMemoryFinancialAccountRepositoryForTests().create({
        tenantId, name: "Caixa fiscal " + process.id, kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
      });
      await setProcessYardAccount(tenantId, process.id, account.id);
      await release.start(actor, process.id, recipientForStart);
      await release.setRecipient(actor, process.id, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
      const chargeService = createMemoryChargeService();
      const due = await chargeService.getSettleableDueCents(tenantId, process.id);
      assert.ok(due);
      await chargeService.settle(actor, process.id, {
        account_id: account.id, payment_method: "cash", amount: (due.dueCents / 100).toFixed(2), client_action_id: randomUUID(),
      });
      await release.approve(actor, process.id, { authority_reference: "OFICIO-1", ...(await attachReleaseDocument(actor, process.id)) });
      await release.consume(actor, process.id);
    }
    return { processId: process.id, service, transport };
  }

  const example = await seed("848.02", "86.42", true);
  const exact = await seed("50.10", "49.90", true);
  const unpaid = await seed("1.00", "2.00", false);
  const parties = getMemoryProcessPartyRoleRepositoryForTests();
  const snapshot = {
    displayName: "Tomador Sintético", documentType: "CPF" as const, documentKey: "39053344705",
    documents: [], contacts: [{ kind: "ADDRESS" as const, source: "test", street: "Rua Sintética",
      neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308" }],
    recordedAt: new Date().toISOString(),
  };
  for (const [role, data] of [
    ["OWNER", snapshot],
    ["ATTORNEY", { ...snapshot, contacts: [{ ...snapshot.contacts[0]!, postalCode: "", ibgeCode: "" }] }],
    ["DRIVER", { ...snapshot, documentType: "FOREIGN" as const }],
  ] as const) {
    await parties.create({ tenantId, processId: example.processId, partyId: randomUUID(), role, source: "test", snapshot: data });
  }

  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes`;
  async function request(processId: string, role = "auditor", organization = tenantId, chargeId?: string, recipientRole = "OWNER") {
    const path = chargeId ? `/charges/${chargeId}/nfse` : "/nfse";
    const response = await fetch(`${baseUrl}/${processId}${path}`, {
      method: chargeId ? "POST" : "GET",
      headers: { "x-tenant-id": organization, "x-user-id": userId, "x-role": role, "content-type": "application/json" },
      body: chargeId ? JSON.stringify({ recipientRole, client_action_id: randomUUID() }) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    return { status: response.status, body: await response.json() };
  }
  try {
    const result = await request(example.processId);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { data } = result.body;
    assert.deepEqual([data.withNoteTotal, data.withoutNoteTotal, data.settledTotal, data.reconciled], ["0.00", "934.44", "934.44", true], "T-21 exemplo de reconciliação");
    assert.deepEqual(data.emission, { enabled: false, reason: "provider_not_configured" });
    const serviceLine = data.lines.find((line: { chargeId: string }) => line.chargeId === example.service.id);
    assert.equal(serviceLine.situation, "to_issue");
    assert.equal(serviceLine.fiscalServiceLabel, "Estadia");
    assert.equal(serviceLine.document, null);
    assert.equal(serviceLine.releasePending, true, "a fila da ficha usa a restituição comprovada");
    const transportLine = data.lines.find((line: { chargeId: string }) => line.chargeId === example.transport.id);
    assert.equal(transportLine.notEligibleReason, "cte");
    assert.equal(transportLine.releasePending, false);
    assert.deepEqual(data.recipients, [
      { role: "OWNER", present: true, foreign: false, missing: [] },
      { role: "ATTORNEY", present: true, foreign: false, missing: ["postalCode", "ibgeCode"] },
      { role: "DRIVER", present: true, foreign: true, missing: [] },
    ]);
    assert.doesNotMatch(JSON.stringify(data), /Tomador Sintético|Rua Sintética|39053344705|01310000|externalId|failure_code|tenant_id/);
    assert.deepEqual(Object.keys(data).sort(), ["asOf", "counts", "emission", "lines", "recipients", "reconciled", "settledTotal", "withNoteCount", "withNoteTotal", "withoutNoteTotal"].sort());

    const whole = (await request(exact.processId)).body.data;
    assert.deepEqual([whole.withNoteTotal, whole.withoutNoteTotal, whole.settledTotal, whole.reconciled], ["0.00", "100.00", "100.00", true]);
    await t.test("uma revogação após saída exclui o encargo da fila na ficha", async () => {
      assert.equal(whole.lines.find((line: { chargeId: string }) => line.chargeId === exact.service.id).releasePending, true);
      async function pendingReads() {
        const headers = { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" };
        const summaryUrl = new URL("../impound-nfse/summary", baseUrl + "/");
        const listUrl = baseUrl + "?queue=released&nfse_situation=to_issue";
        const [summary, list] = await Promise.all([
          fetch(summaryUrl, { headers, signal: AbortSignal.timeout(15000) }),
          fetch(listUrl, { headers, signal: AbortSignal.timeout(15000) }),
        ]);
        assert.equal(summary.status, 200);
        assert.equal(list.status, 200);
        return {
          kpis: (await summary.json()).data.kpis.toIssue as { notes: number; processes: number },
          ids: (await list.json()).items.map(({ id }: { id: string }) => id) as string[],
        };
      }
      const before = await pendingReads();
      assert.ok(before.ids.includes(exact.processId), "a restituição entra na lista antes da revogação");
      const releases = getMemoryReleaseRepositoryForTests();
      const consumed = await releases.findLatestReleaseByProcess(tenantId, exact.processId);
      assert.ok(consumed?.releasedAt);
      // O dublê do reingresso usa a data de saída já gravada no ato de restituição.
      impound.seedReleaseForTests(exact.processId, consumed.releasedAt);
      releases.seedAuthorityDecisionForTests(tenantId, consumed.id, randomUUID());
      const revocation = await release.revert(
        { ...actor, userId: randomUUID(), permissions: [...actor.permissions, "release:revert", "impound:create"] },
        exact.processId,
        { reason: "Revogação de exemplo", reference: "Ofício de exemplo", client_action_id: randomUUID() },
      );
      assert.ok(revocation.returnProcessId);
      assert.equal((await impound.findProcessById(tenantId, exact.processId))?.status, "RELEASED");
      const reread = await request(exact.processId);
      assert.equal(reread.status, 200);
      const line = reread.body.data.lines.find((item: { chargeId: string }) => item.chargeId === exact.service.id);
      assert.equal(line.releasePending, false);
      const after = await pendingReads();
      assert.deepEqual(after.kpis, { notes: before.kpis.notes - 1, processes: before.kpis.processes - 1 });
      assert.deepEqual(after.ids, before.ids.filter((id) => id !== exact.processId));
    });
    const open = (await request(unpaid.processId)).body.data;
    assert.deepEqual([open.settledTotal, open.reconciled, open.withNoteTotal, open.withoutNoteTotal], [null, false, "0.00", "3.00"]);
    assert.equal(open.lines.find((line: { chargeId: string }) => line.chargeId === unpaid.service.id).notEligibleReason, "not_settled");
    assert.ok(open.recipients.every((recipient: { present: boolean }) => recipient.present === false));
    assert.equal((await request(example.processId, "viewer")).status, 403);

    const documents = getMemoryFiscalDocumentRepositoryForTests();
    assert.deepEqual(await documents.listByProcessIds(tenantId, [example.processId]), []);
    const unexpected = async (): Promise<never> => { throw new Error("Leitura chamou o emissor"); };
    setMemoryNfseIssuerForTests({ issue: unexpected, lookup: unexpected, fetchPdf: unexpected });
    assert.deepEqual((await request(unpaid.processId)).body.data.emission, { enabled: false, reason: "process_not_released" });
    async function comparePostReason(expected: string) {
      const read = await request(example.processId);
      const post = await request(example.processId, "manager", tenantId, example.service.id);
      assert.equal(post.status, 422, JSON.stringify(post.body));
      assert.equal(post.body.error.reason, expected);
      assert.deepEqual(read.body.data.emission, { enabled: false, reason: post.body.error.reason });
    }
    await comparePostReason("approved_rule_required");
    const taxRule = await fiscal.createTaxRule({
      tenantId, createdBy: userId, scopeType: "YARD", yardId: yard.id, taxLevel: "MUNICIPAL",
      taxCode: "ISS", ratePercent: "5", regime: "1",
    });
    Object.assign(taxRule, { status: "ACTIVE", approvedBy: userId, approvedAt: new Date() });
    const issuer = await fiscal.createIssuerSetting({
      tenantId, createdBy: userId, scopeType: "TENANT", issuerDocument: "12345678000190", dpsSeries: "00001",
      issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://test/fiscal",
    });
    await comparePostReason("issuer_setting_not_active");
    Object.assign(issuer, { status: "ACTIVE" });
    const incomplete = await request(example.processId, "manager", tenantId, example.service.id, "ATTORNEY");
    assert.equal(incomplete.body.error.reason, "recipient_fields_missing");
    assert.match(incomplete.body.error.message, /postalCode, ibgeCode/);
    assert.deepEqual((await request(example.processId)).body.data.emission, { enabled: true, reason: null });
    assert.deepEqual(await documents.listByProcessIds(tenantId, [example.processId]), []);

    const issued = await request(example.processId, "manager", tenantId, example.service.id);
    assert.equal(issued.status, 202, JSON.stringify(issued.body));
    const document = await documents.findById(tenantId, issued.body.data.id);
    assert.ok(document);
    documents.reset();
    documents.seedDocumentForTests({
      ...document, status: "REJECTED", failureCode: "PROVIDER_RAW_SENTINEL", externalId: "EXTERNAL_SENTINEL",
      rejectionMessage: `CPF 39053344705, CEP 01310-000, teste@example.invalid. ${"Detalhe ".repeat(35)}`,
    });
    const projected = (await request(example.processId)).body.data.lines.find((line: { chargeId: string }) => line.chargeId === example.service.id);
    assert.equal(projected.situation, "rejected");
    assert.equal(projected.releasePending, false, "documento explícito conserva seu próprio estado");
    assert.deepEqual(Object.keys(projected.document).sort(), [
      "id", "recipientRole", "number", "competence", "readyAt", "sentAt", "confirmedAt",
      "daysInProcessing", "rejectionReason", "cancellationRequestedAt",
    ].sort());
    assert.match(projected.document.competence, /^\d{2}\/\d{4}$/);
    assert.doesNotMatch(JSON.stringify(projected), /PROVIDER_RAW_SENTINEL|EXTERNAL_SENTINEL/);
    assert.equal(projected.document.rejectionReason.length, 200);
    assert.doesNotMatch(projected.document.rejectionReason, /39053344705|01310-000|teste@example.invalid/);

    Object.assign(classification, { status: "DRAFT" });
    await comparePostReason("fiscal_classification_missing");
    await getMemoryFiscalLinkStore().run(actor, (session) =>
      session.saveLink(yard.id, { kind: "ADDITIONAL", serviceCatalogId: null }, null),
    );
    await comparePostReason("fiscal_charge_service_required");

    await t.test("T-27 · resumo conta notas e processos no mês de São Paulo e inclui pátio vazio", async (summaryTest) => {
      const empty = await yards.createYard({ tenantId, branchId, name: "Pátio vazio", address: "Rua Dois", timezone: "America/Sao_Paulo" });
      const boundary = new Date("2099-12-01T01:30:00Z");
      const now = new Date("2099-12-01T03:30:00Z");
      documents.reset();
      documents.seedDocumentForTests({ ...document, status: "CONFIRMED", createdAt: boundary, confirmedAt: boundary });
      documents.seedDocumentForTests({
        ...document, id: randomUUID(), processId: exact.processId, chargeId: exact.service.id, totalAmount: "50.10",
        status: "CONFIRMED", createdAt: now, issuedAt: now, confirmedAt: now,
      });
      summaryTest.mock.timers.enable({ apis: ["Date"], now });

      async function summary(yardId?: string, role = "auditor") {
        const url = new URL("../impound-nfse/summary", `${baseUrl}/`);
        if (yardId) url.searchParams.set("yard_id", yardId);
        const response = await fetch(url, {
          headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role },
          signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json() };
      }

      const result = await summary();
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const { data } = result.body;
      assert.deepEqual(data.kpis.confirmedThisMonth, { processes: 1, notes: 1, amount: "50.10" }, "30/11 às 22:30 em São Paulo não entra em dezembro");
      assert.deepEqual(data.kpis.toIssue, { processes: 0, notes: 0 });
      assert.deepEqual(data.kpis.stuckByYard, [
        { yardId: yard.id, yardName: yard.name, notes: 0 },
        { yardId: empty.id, yardName: empty.name, notes: 0 },
      ]);
      assert.equal(data.kpis.lockedYards, 0);
      assert.equal(data.trends.processingToday, 0, "Confirmação direta não entrou em PROCESSING");
      assert.equal(data.trends.confirmedVsPreviousMonthPct, null);
      assert.deepEqual(data.monthSituation, [{ situation: "confirmed", notes: 1 }]);
      const filtered = await summary(empty.id);
      assert.equal(filtered.status, 200);
      assert.deepEqual(filtered.body.data.kpis.stuckByYard, [{ yardId: empty.id, yardName: empty.name, notes: 0 }]);
      assert.equal(filtered.body.data.monthConfirmedPct, null);
      assert.equal(filtered.body.data.releasesWithNoteSharePct, null);
      assert.equal((await summary(undefined, "viewer")).status, 403);
      assert.equal((await summary(randomUUID())).status, 404);
    });

    async function list(query = "", role = "auditor") {
      const response = await fetch(`${baseUrl}?${query}`, {
        headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role },
        signal: AbortSignal.timeout(15000),
      });
      return { status: response.status, body: await response.json() };
    }

    await t.test("T-28 · totais da lista e dos indicadores coincidem antes da paginação", async (listTest) => {
      const fresh = await seed("10.00", "2.00", true);
      const anotherFresh = await seed("10.00", "2.00", true);
      const rejected = await seed("10.00", "2.00", true);
      const unknown = await seed("10.00", "2.00", true);
      const pending = await seed("10.00", "2.00", true);
      const anotherPending = await seed("10.00", "2.00", true);
      const now = new Date("2099-12-06T12:00:00Z");
      const threshold = new Date(now.getTime() - 48 * 60 * 60 * 1000);
      const freshTime = new Date(threshold.getTime() + 1);
      documents.reset();
      for (const [fixture, status, at] of [
        [example, "PROCESSING", threshold], [fresh, "PROCESSING", freshTime], [anotherFresh, "PROCESSING", freshTime],
        [exact, "CONFIRMED", now], [rejected, "REJECTED", now], [unknown, "UNKNOWN", now],
      ] as const) {
        documents.seedDocumentForTests({
          ...document, id: randomUUID(), processId: fixture.processId, chargeId: fixture.service.id, totalAmount: fixture.service.totalAmount,
          status, createdAt: at, issuedAt: at, confirmedAt: status === "CONFIRMED" ? at : null,
          ...(status === "REJECTED" ? { rejectionMessage: "Falha para teste@example.invalid" } : {}),
        });
      }
      listTest.mock.timers.enable({ apis: ["Date"], now });
      const summary = await fetch(new URL("../impound-nfse/summary", `${baseUrl}/`), {
        headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "auditor" },
        signal: AbortSignal.timeout(15000),
      });
      assert.equal(summary.status, 200);
      const { data: { kpis } } = await summary.json();
      for (const [filter, indicator, expectedIds] of [
        ["to_issue", "toIssue", [pending.processId, anotherPending.processId]],
        ["processing", "processing", [fresh.processId, anotherFresh.processId]],
        ["stuck", "stuck", [example.processId]],
        ["rejected", "rejected", [rejected.processId]],
        ["unknown", "unknown", [unknown.processId]],
        ["confirmed_this_month", "confirmedThisMonth", [exact.processId]],
      ] as const) {
        const result = await list(`queue=released&nfse_situation=${filter}&yard_id=${yard.id}`);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.pagination.total, kpis[indicator].processes, filter);
        assert.deepEqual(new Set(result.body.items.map(({ id }: { id: string }) => id)), new Set(expectedIds), filter);
        if (filter === "stuck") assert.equal(result.body.items[0].nfse.stuckDays, 2);
        if (filter === "rejected") assert.equal(result.body.items[0].nfse.rejectionReason, "Falha para [redigido]");
      }
      const page = await list("queue=released&nfse_situation=to_issue&limit=1&offset=1");
      assert.deepEqual(page.body.pagination, { total: 2, limit: 1, offset: 1 });
      assert.equal(page.body.items.length, 1);
      assert.equal(page.body.items[0].nfse.worst, "to_issue");
      assert.equal(page.body.items[0].nfse.lines.find(({ situation }: { situation: string }) => situation === "to_issue").number, null);
      assert.equal((await list("queue=released&nfse_situation=to_issue&period_start=2099-12-01")).body.pagination.total, 0);
      assert.equal((await list("queue=released&nfse_situation=to_issue&search=inexistente")).body.pagination.total, 0);
      assert.equal((await list("nfse_situation=to_issue&status=ACTIVE_CUSTODY")).body.pagination.total, 0);
      assert.deepEqual(await documents.listByProcessIds(tenantId, [pending.processId, anotherPending.processId]), []);
    });

    await t.test("T-29 · lista mantém a allowlist fiscal e valida o filtro", async () => {
      const allowed = await list(`yard_id=${yard.id}`);
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      const row = allowed.body.items.find(({ id }: { id: string }) => id === example.processId);
      assert.deepEqual(Object.keys(row.nfse).sort(), [
        "confirmed", "lines", "noNoteReason", "rejectionReason", "stuckDays", "withNote", "withNoteAmount", "worst",
      ]);
      for (const line of row.nfse.lines) {
        assert.deepEqual(Object.keys(line).sort(), ["amount", "chargeId", "daysInProcessing", "description", "number", "situation"]);
      }
      assert.equal(allowed.body.items.find(({ id }: { id: string }) => id === unpaid.processId).nfse, null);
      const denied = await list(`yard_id=${yard.id}`, "viewer");
      assert.equal(denied.status, 200, JSON.stringify(denied.body));
      assert.ok(denied.body.items.length > 0);
      assert.ok(denied.body.items.every((row: object) => !Object.hasOwn(row, "nfse")));
      const forbidden = await list("nfse_situation=stuck", "viewer");
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.body.error.reason, "permission_required");
      const invalid = await list("nfse_situation=cancelled");
      assert.equal(invalid.status, 400);
      assert.equal(invalid.body.error.code, "IMPOUND_FILTER_INVALID");
      assert.equal(invalid.body.error.reason, "invalid_nfse_situation");
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
