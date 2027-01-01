import { recipientForStart } from "./helpers/release-recipient-start.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { toChargeStatementDto } from "../src/modules/charging/charge.dto.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { resolveTransition } from "../src/modules/impound/impound.transitions.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import type { DailyCap } from "../src/modules/jurisdiction/jurisdiction.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
// B-LEG-M03-04a: o ato de quitação passou a exigir corpo completo (conta + meio + valor + client_action_id).
// Helper de reparo: quita INTEGRALMENTE o devido do processo com conta caixa criada na hora (memória).
async function quitFull<A>(
  charge: {
    getSettleableDueCents(tenantId: string, processId: string, now?: Date): Promise<{ dueCents: number } | undefined>;
    settle(actor: A, processId: string, body: Record<string, unknown>): Promise<unknown>;
  },
  tenantId: string,
  processId: string,
  who: A,
): Promise<unknown> {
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

const MS_PER_DAY = 86_400_000;

type Ctx = { tenantId: string; processId: string; profileId: string; dailyServiceCatalogId: string };

function actor(tenantId: string): ReleaseActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"],
  };
}

async function reset(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  return randomUUID();
}

async function makeActiveProcess(tenantId: string, t0: Date, cap: DailyCap = "SIX_MONTHS"): Promise<Ctx> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId: tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap,
    dailyServiceCatalogId,
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  return { tenantId, processId: process.id, profileId, dailyServiceCatalogId };
}

async function addRemoval(tenantId: string, processId: string, amount = "150.00"): Promise<void> {
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: amount,
    totalAmount: amount,
    currency: "BRL",
    occurredAt: new Date(),
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { reason?: string }).reason === reason, `expected reason ${reason}`);
}

async function seedMemoryTariff(tenantId: string, serviceCatalogId: string, unitPrice: number): Promise<void> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID().slice(0, 6)}`,
    currency: "BRL",
    version: 1,
    status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId,
    priceTableId: priceTable.id,
    serviceCatalogId,
    name: "Diária",
    billingMode: "DAILY", unitPrice,
    currency: "BRL",
    origin: "test",
    status: "active",
  });
}

async function exemptProcess(reason = "Isenção administrativa documentada", author = randomUUID(), ageMs = 3_600_000) {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, new Date(Date.now() - ageMs));
  const receipt = await getMemoryChargeRepositoryForTests().registerEntryComposition({
    tenantId, processId: ctx.processId, actorUserId: author, clientActionId: randomUUID(),
    requestHash: "a".repeat(64), exemptionReason: reason, charges: [],
  });
  return { ...ctx, receipt: receipt.receipt };
}

async function ready(tenantId: string, processId: string, approve = true) {
  const release = createMemoryReleaseService();
  const who = actor(tenantId);
  await release.start(who, processId, { ...recipientForStart, recipient_name: "Pessoa retirante" });
  if (approve) await release.approve(who, processId, { authority_reference: "AUT-ISENTO", ...(await attachReleaseDocument(who, processId)) });
  return { release, who };
}

test("T-01: isento registrado sai com zero, guia e evento preservam motivo e autor", async () => {
  const { tenantId, processId, receipt } = await exemptProcess();
  const { release, who } = await ready(tenantId, processId);
  const result = await release.consume(who, processId);
  assert.equal(result.release.status, "COMPLETED");
  assert.equal(result.release.settledTotal, "0.00");
  const charges = getMemoryChargeRepositoryForTests();
  assert.deepEqual(await charges.listCharges({ tenantId, processId }), []);
  const events = await getMemoryImpoundRepositoryForTests().listEvents(tenantId, processId);
  const event = events.find(e => e.type === "RELEASE");
  const exemption = { reason: receipt.exemptionReason, actorUserId: receipt.actorUserId, registeredAt: receipt.createdAt.toISOString(), clientActionId: receipt.clientActionId };
  assert.deepEqual((event?.payload as any).exemption, { actorUserId: receipt.actorUserId, registeredAt: receipt.createdAt.toISOString(), clientActionId: receipt.clientActionId });
  assert.ok(!JSON.stringify(event?.payload).includes(receipt.exemptionReason!));
  const statement = await createMemoryChargeService().getStatement(who, processId);
  assert.deepEqual((statement as any).exemption, exemption);
  const dto = toChargeStatementDto(statement, new Map([[receipt.actorUserId, "Operador do pátio"]]));
  assert.deepEqual((dto as any).exemption, { reason: receipt.exemptionReason, authorName: "Operador do pátio", registeredAt: receipt.createdAt.toISOString() });
  assert.equal(statement.total, "0.00");
  assert.equal(statement.paidTotal, "0.00");
  assert.equal(statement.balance, "0.00");
  assert.deepEqual(await createMemoryChargeService().listSettlementReceipts(who, processId), []);
});

test("T-02: não isento sem lançamento continua recusado", async () => {
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId, new Date(Date.now() - 3_600_000));
  const { release, who } = await ready(tenantId, processId);
  await expectReason(release.consume(who, processId), "release_no_charges_posted");
});

for (const [label, reason, author] of [["motivo", "   ", randomUUID()], ["autor", "Isenção documentada", ""]]) {
  test(`T-03: isenção sem ${label} não autoriza saída`, async () => {
    const { tenantId, processId } = await exemptProcess(reason, author);
    const { release, who } = await ready(tenantId, processId);
    await expectReason(release.consume(who, processId), "release_no_charges_posted");
  });
}

for (const kind of ["REMOVAL", "ADDITIONAL", "DAILY"] as const) {
  test(`T-04: isenção não dispensa dívida ${kind} nem muda estado na recusa`, async () => {
    const { tenantId, processId, dailyServiceCatalogId } = await exemptProcess(undefined, undefined, kind === "DAILY" ? 90_000_000 : 3_600_000);
    if (kind === "DAILY") await seedMemoryTariff(tenantId, dailyServiceCatalogId, 30);
    const { release, who } = await ready(tenantId, processId);
    if (kind !== "DAILY") await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId, kind,
      quantity: "1.00", unitAmount: "30.00", totalAmount: "30.00", currency: "BRL", occurredAt: new Date(),
    });
    const impound = getMemoryImpoundRepositoryForTests();
    const before = await impound.listEvents(tenantId, processId);
    await expectReason(release.consume(who, processId), "release_debts_unsettled");
    assert.equal((await impound.findProcessById(tenantId, processId))?.status, "RELEASE_IN_PROGRESS");
    assert.deepEqual(await impound.listEvents(tenantId, processId), before);
  });
}

test("T-05: isento continua exigindo autorização e documentos", async () => {
  const { tenantId, processId } = await exemptProcess();
  const { release, who } = await ready(tenantId, processId, false);
  await expectReason(release.consume(who, processId), "release_authority_missing");
});


test("T-06: isento continua exigindo documento obrigatório", async () => {
  const { tenantId, processId, profileId } = await exemptProcess();
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, [
    { code: "IDENTITY_DOCUMENT", label: "Documento de identificação", required: true },
  ]);
  const { release, who } = await ready(tenantId, processId);
  await expectReason(release.consume(who, processId), "release_requirement_unmet");
});


test("T-07: ajuste positivo em aberto impede saída de isento", async () => {
  const { tenantId, processId } = await exemptProcess();
  const charge = createMemoryChargeService();
  const who = actor(tenantId);
  await addRemoval(tenantId, processId);
  await quitFull(charge, tenantId, processId, who);
  const { release } = await ready(tenantId, processId);
  const repository = getMemoryChargeRepositoryForTests();
  const view = await getMemoryReleaseRepositoryForTests().getActiveReleaseView(tenantId, processId);
  await repository.reconcileRemovalExit({ tenantId, processId, releaseId: view!.release.id, occurredAt: new Date(), actorId: who.userId },
    async () => ({ amount: "160.00", currency: "BRL", tariffId: randomUUID() }));
  await expectReason(release.consume(who, processId), "release_debts_unsettled");
});


test("T-08: guia simulada não declara isenção zero quando a data futura deve diária", async () => {
  const { tenantId, processId, dailyServiceCatalogId } = await exemptProcess();
  await seedMemoryTariff(tenantId, dailyServiceCatalogId, 30);
  const now = new Date();
  const futureDate = new Date(now.getTime() + 3 * MS_PER_DAY).toISOString().slice(0, 10);
  const statement = await createMemoryChargeService().getStatement(actor(tenantId), processId, now, futureDate);
  assert.ok((statement.projection?.lines.length ?? 0) > 0);
  assert.equal(statement.exemption, undefined);
});
