// B-LEG-M03-07 A-02 — cotação pública de hoje e de amanhã pelo motor de diárias da cobrança (o mesmo de getStatement),
// sem gravar. O dia de amanhã sai da simulação do servidor; sem ela, a rota recusa em vez de repetir o valor de hoje.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";

import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";
import { InMemoryPortalAccessLogRepository, signOwnerSession } from "../src/modules/portal-shared/index.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";

const DAY = 86_400_000;
const NOW = new Date("2026-12-28T15:00:00Z"); // 28/12, 12h em São Paulo
const ENTERED = new Date(+NOW - 2 * DAY - 3_600_000);

async function world(options: { frozen?: boolean; tariff?: boolean } = {}) {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetTariffRuntimeForTests();
  resetPriceTableRuntimeForTests();
  const [tenantId, yardId, profileId, dailyServiceCatalogId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const impound = getMemoryImpoundRepositoryForTests();
  const { id: processId } = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: ENTERED, actorId: undefined,
  });
  const move = (from: "IN_REMOVAL" | "RECEPTION", to: "RECEPTION" | "RELEASED", at: Date) => impound.applyTransition({
    tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: to === "RELEASED",
    event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at, actorId: undefined },
  });
  await move("IN_REMOVAL", "RECEPTION", ENTERED);
  const ledger = getMemoryChargeRepositoryForTests();
  ledger.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  ledger.setTimezoneForTests(tenantId, processId, "America/Sao_Paulo");
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  const tariff = await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", unitPrice: 50,
    currency: "BRL", origin: "test", billingMode: "DAILY", status: "active",
  });
  const charges = createMemoryChargeService();
  await charges.accrueProcess(tenantId, processId, NOW);
  if (options.frozen) await move("RECEPTION", "RELEASED", NOW);
  if (options.tariff === false) await getMemoryTariffRepositoryForTests().update({ tenantId, tariffId: tariff.id, isActive: false });

  const quotedAt: Date[] = [];
  const repository = new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    // O estado da liberação é o da porta de pagamento; o congelamento vem do processo real acima.
    processState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId }),
    settleableDue: (tenant, id, projection) => charges.getSettleableDueCents(tenant, id, projection?.now, projection?.asOf),
    findPublicPayer: async () => ({ id: randomUUID(), name: "Pagador de teste", document: "11144477735" }),
  });
  const payments = new ImpoundPaymentService(repository, {
    resolve: async () => ({ ok: true, provider: "stripe", methods: ["pix"],
      account: { scope: "organization", connectionId: randomUUID(), ownerTenantId: tenantId } }),
  }, { isEnabled: async () => true }, () => NOW, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }, { get: async () => ({}) }, {
    resolve: async (input) => {
      quotedAt.push(input.at);
      return { ok: true, value: {
        yardId, serviceDueCents: input.serviceDueCents, platformMarginPercentage: "2.5", yardAmountCents: input.serviceDueCents,
        managerAmountCents: 0, yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "PLATFORM_MARGIN",
        tariff: { id: randomUUID(), provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0,
          fixedFeeCents: 100, percentageRateMicros: 0, calculationRule: "gross_up_minimum_net_v1", effectiveFrom: ENTERED, createdBy: null, createdAt: ENTERED },
        chargeBusinessAt: input.at,
      } };
    },
  });
  const secret = "sessao-sintetica-de-teste";
  const token = await signOwnerSession({ processId }, { secret });
  const quote = async (asOf: string, portalTenant = tenantId) => {
    const app = express();
    app.use("/portal/v1/owner", createOwnerPortalRouter(async () => { throw new Error("Serviço não financeiro chamado"); }, {
      tenantId: portalTenant, sessionSecret: secret, logSecret: "auditoria-sintetica-de-teste", supportsPublicPix: true, now: () => +NOW,
      resolvePayments: async () => payments, resolveCharges: async () => charges, resolveAudit: async () => new InMemoryPortalAccessLogRepository(),
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/portal/v1/owner/payment-projection?asOf=${asOf}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: response.status, body: await response.json() };
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
  const written = async () => [
    (await ledger.listCharges({ tenantId, processId })).length, (await impound.listEvents(tenantId, processId)).length,
    repository.allIntentsForTests().length, repository.outboxForTests().length,
  ];
  return { tenantId, processId, charges, quote, written, quotedAt };
}

test("M03-07 A-02: amanhã soma a diária que o motor projeta, nos itens, no saldo e na taxa, e não grava", async () => {
  const w = await world();
  const before = await w.written();
  const today = await w.quote("2026-12-28");
  assert.equal(today.status, 200);
  assert.deepEqual(today.body.data.items, [{ label: "Diárias de estada", quantity: 2, subtotalLabel: "R$ 100,00" }]);
  assert.equal(today.body.data.methods.pix.totalPayableLabel, "R$ 101,00");

  const tomorrow = await w.quote("2026-12-29");
  assert.equal(tomorrow.status, 200);
  assert.deepEqual(tomorrow.body.data, {
    asOf: "2026-12-29",
    items: [{ label: "Diárias de estada", quantity: 3, subtotalLabel: "R$ 150,00" }],
    yardAmountLabel: "R$ 150,00",
    methods: {
      pix: { method: "pix", yardAmountLabel: "R$ 150,00", platformFeeLabel: "R$ 0,00", providerFeeLabel: "R$ 1,00", totalPayableLabel: "R$ 151,00" },
      credit_card: null,
    },
  });
  // Mesma conta do extrato interno, que é quem cobra.
  const statement = await w.charges.getStatement({ tenantId: w.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:project"] },
    w.processId, NOW, "2026-12-29");
  assert.equal(statement.projection?.balance, "150.00");
  // As taxas vigentes são as do dia cotado.
  assert.deepEqual(w.quotedAt, [NOW, new Date(+NOW + DAY)]);
  assert.deepEqual(await w.written(), before);
});

test("M03-07 A-02: conta congelada pela liberação tem amanhã o mesmo valor de hoje", async () => {
  const w = await world({ frozen: true });
  const [today, tomorrow] = [await w.quote("2026-12-28"), await w.quote("2026-12-29")];
  assert.equal(today.body.data.yardAmountLabel, "R$ 100,00");
  assert.deepEqual(tomorrow.body.data, { ...today.body.data, asOf: "2026-12-29" });
});

test("M03-07 A-02: sem diária vigente para projetar, amanhã recusa e hoje segue cotado", async () => {
  const w = await world({ tariff: false });
  assert.equal((await w.quote("2026-12-28")).status, 200);
  assert.equal((await w.quote("2026-12-29")).status, 422);
  // O resumo por item também se declara em conferência: a rota não depende só da porta de pagamento para recusar.
  assert.equal((await w.charges.getPublicItemizedSummary(w.tenantId, w.processId, NOW, "2026-12-29")).underReview, true);
});

test("M03-07 A-02: ontem e depois de amanhã recusam, e outra organização não é encontrada", async () => {
  const w = await world();
  assert.equal((await w.quote("2026-12-27")).status, 422);
  assert.equal((await w.quote("2026-12-30")).status, 422);
  assert.equal((await w.quote("2026-12-29", randomUUID())).status, 404);
  assert.equal(await w.charges.getSettleableDueCents(randomUUID(), w.processId, NOW, "2026-12-29"), undefined);
});
