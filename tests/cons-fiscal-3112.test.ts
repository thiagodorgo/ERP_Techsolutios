import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { invoiceBasisOf, invoiceLineOf, type InvoiceBasisLine } from "../src/modules/charging/charge.invoice-basis.js";
import { readNfseReleasePending } from "../src/modules/fiscal/nfse-release-pending.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// Consertos da Nota fiscal (Book 10): acréscimo pago gera nota; só conta "com nota" o serviço que tem nota.

const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 12, minute));
const PAID_AT = at(10);
const target: InvoiceBasisLine = {
  id: "alvo", kind: "DAILY", totalAmount: "150.00", currency: "BRL", settledAt: PAID_AT, createdAt: at(0), updatedAt: PAID_AT,
};
const adjustment = (id: string, totalAmount: string, minute: number, over: Partial<InvoiceBasisLine> = {}): InvoiceBasisLine => ({
  id, kind: "ADJUSTMENT", totalAmount, currency: "BRL", adjustmentOfChargeId: "alvo", createdAt: at(minute), updatedAt: at(minute), ...over,
});
const bases = (...lines: InvoiceBasisLine[]) => lines.filter((line) => line.id !== "alvo").map((line) => invoiceBasisOf(line, lines).basis);

test("D1 regra: acréscimo conta como pago junto com o encargo; nunca acima do que entrou", () => {
  assert.deepEqual(bases(target, adjustment("a", "30.00", 1)), ["paid"]);
  assert.deepEqual(bases(target, adjustment("a", "-30.00", 1)), ["none"], "desconto não gera nota");
  assert.deepEqual(bases(target, adjustment("a", "0.00", 1)), ["none"]);
  assert.deepEqual(bases(target, adjustment("a", "-30.00", 1), adjustment("b", "30.00", 2)), ["none", "none"], "estorno do desconto não é dinheiro a mais");
  assert.deepEqual(bases(target, adjustment("a", "30.00", 1), adjustment("b", "-10.00", 2)), ["none", "none"], "acréscimo parcialmente compensado");
  assert.deepEqual(bases(target, adjustment("a", "30.00", 1), adjustment("b", "20.00", 2), adjustment("c", "-20.00", 3)), ["paid", "none", "none"]);
  assert.deepEqual(bases(target, adjustment("a", "30.00", 11)), ["unpaid"], "lançado depois da quitação não foi pago");
  assert.deepEqual(bases({ ...target, settledAt: null }, adjustment("a", "30.00", 1)), ["unpaid"], "encargo em aberto ou estornado");
  assert.deepEqual(bases(target, adjustment("a", "30.00", 1, { currency: "USD" })), ["none"]);
  assert.deepEqual(bases(adjustment("a", "30.00", 1)), ["none"], "sem o encargo corrigido");
  assert.deepEqual(bases({ ...target, settledAt: null }, adjustment("a", "30.00", 1, { clientActionId: "saida" })), ["unpaid"], "reajuste da saída tem carimbo próprio");
  assert.deepEqual(bases({ ...target, settledAt: null }, adjustment("a", "30.00", 1, { clientActionId: "saida", settledAt: PAID_AT })), ["paid"]);
  assert.equal(invoiceBasisOf(adjustment("a", "30.00", 1), [target]).basis, "none", "livro sem a própria linha falha fechado");
});

test("F-01 regra: o desconto pago baixa a nota do encargo, nunca abaixo de zero, e as notas não passam do recebido", () => {
  const notes = (...lines: InvoiceBasisLine[]) => lines.map((line) => {
    const { settledAt, totalAmount, absorbed } = invoiceLineOf(line, lines);
    return [totalAmount, settledAt !== null, absorbed === true];
  });
  const discount = (value: string, minute = 2) => adjustment("d", value, minute);
  assert.deepEqual(notes(target, discount("-10.00")), [["140.00", true, false], ["-10.00", false, true]]);
  assert.deepEqual(notes(target, discount("-150.00"))[0], ["0.00", true, false], "desconto total");
  assert.deepEqual(notes(target, discount("-200.00"))[0], ["0.00", true, false], "desconto antigo acima do encargo");
  assert.deepEqual(notes(target, adjustment("a", "30.00", 1), discount("-10.00")), [["150.00", true, false], ["30.00", false, false], ["-10.00", false, false]], "acréscimo maior que o desconto");
  assert.deepEqual(notes(target, adjustment("a", "30.00", 1), discount("-50.00")), [["130.00", true, false], ["30.00", false, true], ["-50.00", false, true]], "desconto maior que o acréscimo");
  assert.deepEqual(notes(target, adjustment("a", "30.00", 1))[0], ["150.00", true, false], "o acréscimo tem nota própria");
  assert.deepEqual(notes(target, discount("-10.00", 11))[0], ["150.00", true, false], "lançado depois da quitação não baixa o que foi pago");
  assert.deepEqual(notes({ ...target, settledAt: null }, discount("-10.00", 11))[0], ["140.00", false, false], "em aberto: o líquido que a guia cobra");
  assert.deepEqual(notes(target, adjustment("d", "-10.00", 1, { currency: "USD" }))[0], ["150.00", true, false]);
  assert.deepEqual(notes(target, adjustment("d", "-10.00", 1, { adjustmentOfChargeId: "outro" }))[0], ["150.00", true, false]);
  assert.deepEqual(notes(target, adjustment("d", "-10.00", 1, { clientActionId: "saida", settledAt: PAID_AT }))[0], ["150.00", true, false], "reajuste da saída é linha própria");
});

test("F-01 banco: a leitura da emissão usa o encargo com os ajustes dele", async () => {
  const { PrismaFiscalDocumentRepository } = await import("../src/modules/fiscal/fiscal-document-prisma.repository.js");
  const row = (line: InvoiceBasisLine) => ({
    id: line.id, kind: line.kind, total_amount: { toFixed: () => line.totalAmount }, currency: line.currency, settled_at: line.settledAt ?? null,
    client_action_id: null, adjustment_of_charge_id: line.adjustmentOfChargeId ?? null, created_at: line.createdAt, updated_at: line.updatedAt,
    description: null, ref_date: null, service_catalog_id: null, tariff_id: null, billing_mode: null,
  });
  const wheres: object[] = [];
  const tx = { processCharge: {
    findFirst: async () => row(target),
    findMany: async ({ where }: { where: object }) => { wheres.push(where); return [row(target), row(adjustment("d", "-10.00", 1))]; },
  } };
  const repository = PrismaFiscalDocumentRepository.prototype as unknown as {
    readIssueCharge(tx: object, input: object): Promise<{ totalAmount: string; settledAt: Date | null }>;
  };
  const charge = await repository.readIssueCharge(tx, { actor: { tenantId: "t" }, processId: "p", chargeId: "alvo" });
  assert.deepEqual([charge.totalAmount, charge.settledAt], ["140.00", PAID_AT]);
  assert.deepEqual(wheres, [{ tenant_id: "t", process_id: "p", OR: [{ id: "alvo" }, { adjustment_of_charge_id: "alvo" }] }]);
});

test("D1 consulta do banco: o acréscimo entra na fila mesmo com o encargo já com nota", async () => {
  const row = (line: InvoiceBasisLine, documented = false) => ({
    id: line.id, kind: line.kind, total_amount: { toFixed: () => line.totalAmount }, currency: line.currency,
    settled_at: line.settledAt ?? null, client_action_id: null, adjustment_of_charge_id: line.adjustmentOfChargeId ?? null,
    created_at: line.createdAt, updated_at: line.updatedAt, fiscal_documents: documented ? [{ id: "nota" }] : [],
  });
  let selected: { charges: { where: object; select: object } } | undefined;
  const reader = { impoundProcess: { findMany: async (query: { select: NonNullable<typeof selected> }) => {
    selected = query.select;
    return [{
      id: "p", yard_id: "y", status: "RELEASED",
      releases: [{ id: "r", kind: "STANDARD", status: "COMPLETED", released_at: PAID_AT, authority_reversals: [] }],
      events: [{ payload: { releaseId: "r" } }],
      charges: [row(target, true), row(adjustment("pago", "30.00", 1)), row(adjustment("depois", "7.00", 11))],
    }];
  } } } as unknown as Parameters<typeof readNfseReleasePending>[0];
  const { pending } = await readNfseReleasePending(reader, { tenantId: "t", yardIds: ["y"] }, at(20));
  assert.deepEqual(pending.map(({ chargeId, amountCents }) => [chargeId, amountCents]), [["pago", 3000n]]);
  const open = { impoundProcess: { findMany: async () => [{
    id: "p", yard_id: "y", status: "RELEASED",
    releases: [{ id: "r", kind: "STANDARD", status: "COMPLETED", released_at: PAID_AT, authority_reversals: [] }],
    events: [{ payload: { releaseId: "r" } }], charges: [row(target), row(adjustment("d", "-10.00", 1))],
  }] } } as unknown as Parameters<typeof readNfseReleasePending>[0];
  assert.deepEqual((await readNfseReleasePending(open, { tenantId: "t", yardIds: ["y"] }, at(20))).pending.map((line) => line.amountCents), [14000n], "F-01: a fila mostra o valor da nota");
  assert.deepEqual(selected?.charges.where, { tenant_id: "t" }, "o encargo com nota continua no livro lido");
});

test("D1 e D5 pela porta: guia, ficha, fila e emissão concordam; quitação e recibo não mudam", async () => {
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
  const { currentNfseProcessLines } = await import("../src/modules/fiscal/nfse-read.repository.js");

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = core.createTenant({ name: "Fiscal", modules: ["patios"] });
  const userId = randomUUID();
  const actor: ChargeActorContext = {
    tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle", "charging:read"],
  };
  const impound = getMemoryImpoundRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const chargeService = createMemoryChargeService();
  const release = createMemoryReleaseService();
  const yard = await yards.createYard({ tenantId, branchId: randomUUID(), name: "Pátio fiscal", address: "Rua Um", timezone: "America/Sao_Paulo", cityIbgeCode: "3550308" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "S-1" });
  const fiscal = getMemoryFiscalRepositoryForTests();
  const classification = await fiscal.createServiceClassification({
    tenantId, createdBy: userId, serviceCode: "06.04", description: "Estadia", isWithheld: false, isCte: false, allBranches: true, effectiveFrom: "2020-01-01",
  });
  Object.assign(classification, {
    status: "ACTIVE", serviceMunicipalityCode: "3550308", municipalServiceCode: "14.01", municipalSourceRef: "https://municipio.example/lei-1",
  });
  await getMemoryFiscalLinkStore().run(actor, async (session) => {
    for (const kind of ["ADDITIONAL", "ADJUSTMENT"] as const) await session.saveLink(yard.id, { kind, serviceCatalogId: null }, classification.id);
  });
  Object.assign(await fiscal.createTaxRule({
    tenantId, createdBy: userId, scopeType: "YARD", yardId: yard.id, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1",
  }), { status: "ACTIVE", approvedBy: userId, approvedAt: new Date() });
  Object.assign(await fiscal.createIssuerSetting({
    tenantId, createdBy: userId, scopeType: "TENANT", issuerDocument: "12345678000190", dpsSeries: "00001",
    issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://test/fiscal",
  }), { status: "ACTIVE" });
  const never = async (): Promise<never> => { throw new Error("nada é enviado neste teste"); };
  setMemoryNfseIssuerForTests({ issue: never, lookup: never, fetchPdf: never });

  const profileId = randomUUID();
  const { id: processId } = await impound.openFromRemovalAtomic({
    ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata", tenantId,
    serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Vistoria", completedAt: new Date(), actorId: undefined,
  });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: new Date(), actorId: undefined },
    });
  }
  await impound.assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: new Date() });
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  const add = (kind: "ADDITIONAL" | "ADJUSTMENT", amount: string, adjustmentOfChargeId?: string) => charges.createManualCharge({
    tenantId, processId, kind, description: "Lançamento", quantity: "1.00", unitAmount: amount, totalAmount: amount, currency: "BRL",
    ...(adjustmentOfChargeId ? { adjustmentOfChargeId } : {}), occurredAt: new Date(),
  });
  const service = await add("ADDITIONAL", "150.00");
  const other = await add("ADDITIONAL", "50.00");
  const increase = await add("ADJUSTMENT", "30.00", service.id);
  const discount = await add("ADJUSTMENT", "-10.00", other.id);
  const waived = await add("ADDITIONAL", "20.00");
  await add("ADJUSTMENT", "-20.00", waived.id);

  const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: "Caixa", kind: "cash", currency: "BRL", openingBalance: 0, status: "active" });
  await setProcessYardAccount(tenantId, processId, account.id);
  await release.start(actor, processId, recipientForStart);
  await release.setRecipient(actor, processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  assert.equal((await chargeService.getSettleableDueCents(tenantId, processId))?.dueCents, 22_000, "150 + 30 + 50 − 10");
  const settled = await chargeService.settle(actor, processId, { account_id: account.id, payment_method: "cash", amount: "220.00", client_action_id: randomUUID() });
  assert.equal(settled.kind === "reconciliation" ? undefined : settled.receipt.settledTotal, "220.00");
  const receiptIds = settled.kind === "reconciliation" ? [] : [...settled.receipt.chargeIds].sort();
  assert.deepEqual(receiptIds, [service.id, other.id, waived.id].sort(), "o recibo segue com os encargos, sem os ajustes");
  const book = await charges.listCharges({ tenantId, processId });
  assert.equal(book.find(({ id }) => id === increase.id)?.settledAt, undefined, "o carimbo do ajuste continua vazio: é leitura, não gravação");
  await release.approve(actor, processId, { authority_reference: "OFICIO-1", ...(await attachReleaseDocument(actor, processId)) });
  await release.consume(actor, processId);
  await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId, processId, partyId: randomUUID(), role: "OWNER", source: "test",
    snapshot: {
      displayName: "Tomador sintético", documentType: "CPF", documentKey: "39053344705", documents: [], recordedAt: new Date().toISOString(),
      contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Sintética", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308" }],
    },
  });

  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}`;
  const call = async (path: string, body?: object) => {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
      headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "content-type": "application/json" },
    });
    const payload = await response.json();
    return { status: response.status, body: payload, data: payload.data ?? payload };
  };
  const sheet = async () => {
    const { data } = await call("/nfse");
    const line = (id: string) => data.lines.find(({ chargeId }: { chargeId: string }) => chargeId === id);
    return { data, line };
  };
  const issue = (chargeId: string, key: string = randomUUID()) => call(`/charges/${chargeId}/nfse`, { recipientRole: "OWNER", client_action_id: key });
  try {
    const statement = (await call("/charges/statement")).data;
    const basis = (id: string) => statement.lines.find((line: { id: string }) => line.id === id);
    assert.deepEqual([basis(increase.id).invoiceBasis, basis(increase.id).settledAt], ["paid", null]);
    assert.equal(basis(discount.id).invoiceBasis, "none");
    assert.equal("invoiceBasis" in basis(service.id), false);
    assert.deepEqual([statement.total, statement.paidTotal, statement.balance], ["220.00", "220.00", "0.00"]);

    assert.deepEqual([basis(other.id).totalAmount, basis(other.id).invoiceAmount], ["50.00", "40.00"]);
    assert.equal(basis(waived.id).invoiceAmount, "0.00");
    assert.equal("invoiceAmount" in basis(service.id), false);

    const before = await sheet();
    assert.deepEqual([before.line(other.id).amount, before.line(other.id).situation], ["40.00", "to_issue"]);
    assert.deepEqual([before.line(waived.id).amount, before.line(waived.id).notEligibleReason], ["0.00", "non_positive_amount"]);
    assert.deepEqual([before.line(increase.id).situation, before.line(increase.id).releasePending], ["to_issue", true]);
    assert.deepEqual([before.line(discount.id).situation, before.line(discount.id).notEligibleReason], ["none", "adjustment"]);
    assert.deepEqual([before.data.withNoteCount, before.data.withNoteTotal, before.data.settledTotal, before.data.reconciled], [0, "0.00", "220.00", true], "D5: nenhuma nota ainda");
    assert.equal(before.data.counts.to_issue, 3);

    assert.equal((await issue(service.id)).status, 202);
    const second = await sheet();
    assert.deepEqual([second.line(increase.id).situation, second.line(increase.id).releasePending], ["to_issue", true], "o encargo com nota não tira o acréscimo da fila");
    const issued = await issue(increase.id);
    assert.equal(issued.status, 202, JSON.stringify(issued.body));
    const refused = await issue(discount.id);
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    const documents = await getMemoryFiscalDocumentRepositoryForTests().listByProcessIds(tenantId, [processId]);
    assert.deepEqual(documents.map((document) => document.chargeId).sort(), [service.id, increase.id].sort());
    const after = await sheet();
    assert.deepEqual([after.data.withNoteCount, after.data.withNoteTotal, after.data.withoutNoteTotal, after.data.reconciled], [2, "180.00", "40.00", true]);

    const key = randomUUID();
    const discounted = await issue(other.id, key);
    assert.equal(discounted.status, 202, JSON.stringify(discounted.body));
    const note = (await getMemoryFiscalDocumentRepositoryForTests().listByProcessIds(tenantId, [processId])).find(({ chargeId }) => chargeId === other.id)!;
    const saved = await getMemoryFiscalDocumentRepositoryForTests().findById(tenantId, note.id);
    assert.deepEqual([saved?.totalAmount, saved?.serviceSnapshot.amountCents], ["40.00", "4000"], "F-01: a nota sai pelo que foi pago");
    const replay = await issue(other.id, key);
    assert.ok(replay.status < 300, `repetir o mesmo pedido devolve a mesma nota: ${JSON.stringify(replay.body)}`);
    const refusedWaived = await issue(waived.id);
    assert.equal(refusedWaived.status, 422, JSON.stringify(refusedWaived.body));
    const full = await sheet();
    assert.deepEqual([full.data.withNoteCount, full.data.withNoteTotal, full.data.withoutNoteTotal, full.data.settledTotal, full.data.reconciled], [3, "220.00", "0.00", "220.00", true], "a soma das notas é o recebido");

    // F-02: a nota emitida antes deste conserto, por 50, continua valendo 50 em toda leitura; cancelada, a próxima sai por 40.
    const notes = getMemoryFiscalDocumentRepositoryForTests();
    const confirmedCents = async () => {
      const source = await notes.readNfseSummary({ actor, scope: { organizationWide: true } as never, yardId: undefined, now: new Date() });
      return source.processes.flatMap((process) => currentNfseProcessLines(process, new Date()))
        .find(({ charge }) => charge.id === other.id)?.input.amountCents;
    };
    notes.applyActionAtomically(tenantId, note.id, () => true, (current) => ({
      ...current, status: "CONFIRMED", totalAmount: "50.00",
      serviceSnapshot: { ...current.serviceSnapshot, amountCents: "5000" },
    }));
    const old = await sheet();
    assert.deepEqual([old.line(other.id).amount, old.data.withNoteTotal, old.data.reconciled], ["50.00", "230.00", false], "F-02: a nota emitida não muda de valor");
    assert.equal(await confirmedCents(), 5000n);
    const oldReplay = await issue(other.id, key);
    assert.equal(oldReplay.status, 202, JSON.stringify(oldReplay.body));
    assert.deepEqual([oldReplay.body.data.id, oldReplay.body.data.totalAmount], [note.id, "50.00"]);
    assert.equal((await notes.listByProcessIds(tenantId, [processId])).length, 3, "repetir a antiga não reserva outra nota");
    notes.applyActionAtomically(tenantId, note.id, () => true, (current) => ({ ...current, status: "CANCELLED" }));
    const cancelled = await sheet();
    assert.deepEqual([cancelled.line(other.id).amount, cancelled.data.withNoteTotal, cancelled.data.withoutNoteTotal], ["40.00", "180.00", "40.00"]);
    assert.equal(await confirmedCents(), 4000n);
  } finally {
    server.close();
  }
});

test("D5 rejeitada, cancelada e a emitir não contam como serviço com nota", async () => {
  const { buildNfseReadTotals } = await import("../src/modules/fiscal/nfse-read.service.js");
  const line = { kind: "DAILY", amountCents: 100n, isCte: false, settled: true } as const;
  const totals = (document: Parameters<typeof buildNfseReadTotals>[2][number]["document"]) => {
    const { withNoteCount, withNoteTotal, withoutNoteTotal } = buildNfseReadTotals("1.00", at(20), [{ ...line, document }]);
    return [withNoteCount, withNoteTotal, withoutNoteTotal];
  };
  const none = [0, "0.00", "1.00"];
  const one = [1, "1.00", "0.00"];
  assert.deepEqual(totals(null), none);
  assert.deepEqual(totals({ status: "REJECTED", archivedAt: null }), none);
  assert.deepEqual(totals({ status: "REJECTED", archivedAt: at(1) }), none);
  assert.deepEqual(totals({ status: "CANCELLED" }), none);
  assert.deepEqual(totals({ status: "DRAFT", dispatchState: "PENDING" }), one);
  assert.deepEqual(totals({ status: "PROCESSING", issuedAt: at(1) }), one);
  assert.deepEqual(totals({ status: "UNKNOWN" }), one);
  assert.deepEqual(totals({ status: "CONFIRMED" }), one);
});
