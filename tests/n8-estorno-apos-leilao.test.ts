import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach, mock } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  getMemoryAuctionEventRepositoryForTests,
  getMemoryAuctionRepositoryForTests,
  resetAuctionRuntimeForTests,
} from "../src/modules/auction/auction.service.js";
import {
  createChargeServiceWithResolver,
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
  type ChargeService,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";


const at = (local: string): Date => new Date(`${local}:00-03:00`);
const PAY = at("2026-12-22T10:05");

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetAuctionRuntimeForTests();
}

function fixedService(): ChargeService {
  return createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: 50, currency: "BRL" }) as never);
}

// Processo aberto 90 minutos depois da entrada, com remoção (R$ 200) e diárias de R$ 50 (mesmo molde da balcão).
type Model = "ROLLING_24H" | "CALENDAR" | "DATE_BASED";

async function openWorld(entry: string, removal = true, model: Model = "ROLLING_24H") {
  resetAll();
  const tenantId = randomUUID();
  const who: ChargeActorContext = {
    tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"],
  };
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Placa adulterada", completedAt: at(entry), actorId: undefined,
  });
  const processId = process.id;
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at(entry), actorId: undefined },
    });
  }
  const charge = getMemoryChargeRepositoryForTests();
  charge.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model, cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id);
  if (removal) {
    await charge.createManualCharge({
      tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: at(entry),
    });
  }
  return { tenantId, processId, who, accountId: account.id, service: fixedService() };
}

async function freeze(w: Awaited<ReturnType<typeof openWorld>>, when: Date): Promise<void> {
  await w.service.accrueProcess(w.tenantId, w.processId, when);
  const impound = getMemoryImpoundRepositoryForTests();
  const current = (await impound.findProcessById(w.tenantId, w.processId))!;
  impound.seedProcessForTests({ ...current, status: "RELEASE_IN_PROGRESS", frozenAt: when });
}

async function addLot(tenantId: string, processId: string): Promise<void> {
  const eventRepo = getMemoryAuctionEventRepositoryForTests();
  const { event } = await eventRepo.create(tenantId, randomUUID(), randomUUID(), {
    branchId: null, name: "Leilão T", auctionOn: at("2027-01-20T10:00"),
    edictOn: null, classification: null, legacyClassificationLabel: null,
  });
  await eventRepo.addLot(tenantId, event.id, processId, randomUUID(), "CONSERVED", null);
}


afterEach(() => mock.timers.reset());

// Entrada 12/12 às 09h; suspensão 18/12 às 10h; retirada 22/12 às 10h;
// estorno 24/12 às 10h. Até a suspensão: 6 diárias (calendário: 7).
// Contagem manual de dezembro: CALENDAR inclui 12, 13, 14, 15, 16, 17, 18 e 22, 23, 24 (7 + 3).
// DATE_BASED conta 13, 14, 15, 16, 17, 18 e 22, 23, 24 (6 + 3).
// ROLLING_24H: 6 dias e 1 hora mais 2 dias dão 8 períodos completos.
// Remoção de 200 mais 50 por diária. Em partes, só a remoção foi estornada e somam-se as diárias após a retirada.
for (const [model, initial, dailyCount, fullDue, partialDue] of [
  ["ROLLING_24H", 50000, 8, 60000, 30000],
  ["CALENDAR", 55000, 10, 70000, 35000],
  ["DATE_BASED", 50000, 9, 65000, 35000],
] as const) for (const mode of ["total", "partes", "paga-antes"] as const) {
  test(`estorno após saída ${model} ${mode}`, async () => {
    mock.timers.enable({ apis: ["Date"], now: at("2026-12-12T09:00") });
    const w = await openWorld("2026-12-12T09:00", true, model);
    const impound = getMemoryImpoundRepositoryForTests();
    const charge = getMemoryChargeRepositoryForTests();
    await addLot(w.tenantId, w.processId);
    const prep = at("2026-12-18T10:00"), registered = at("2026-12-22T10:00"), reversed = at("2026-12-24T10:00");
    mock.timers.setTime(prep.getTime());
    await w.service.accrueProcess(w.tenantId, w.processId, prep);
    impound.seedProcessForTests({ ...(await impound.findProcessById(w.tenantId, w.processId))!, status: "AUCTION_PREP" });
    await impound.openDailySuspension(w.tenantId, w.processId, prep, "AUCTION");
    mock.timers.setTime(registered.getTime());
    assert.equal((await w.service.getSettleableDueCents(w.tenantId, w.processId, registered))!.dueCents, initial);
    const pay = (amount: string, extra: Record<string, unknown> = {}) => w.service.settle(w.who, w.processId, {
      client_action_id: randomUUID(), amount, account_id: w.accountId, payment_method: "pix", ...extra,
    }, registered);
    let first: string | undefined;
    if (mode === "partes") {
      const removal = (await charge.listCharges({ tenantId: w.tenantId, processId: w.processId })).find((line) => line.kind === "REMOVAL")!;
      const part = await pay("200.00", { charge_ids: [removal.id], occurred_at: "2026-12-22" });
      assert.equal(part.kind, "settlement");
      if (part.kind !== "settlement") throw new Error("recibo esperado");
      first = part.receipt.settlementId;
      assert.equal(await getMemoryAuctionEventRepositoryForTests().hasActiveLot(w.tenantId, w.processId), true);
    }
    const remaining = mode === "partes" ? initial - 20000 : initial;
    const act = await pay((remaining / 100).toFixed(2), { occurred_at: mode === "paga-antes" ? "2026-12-20" : "2026-12-22" });
    assert.equal(act.kind, "settlement");
    if (act.kind !== "settlement") throw new Error("recibo esperado");
    assert.equal(await getMemoryAuctionEventRepositoryForTests().hasActiveLot(w.tenantId, w.processId), false);
    assert.equal((await impound.findProcessById(w.tenantId, w.processId))!.status, "ACTIVE_CUSTODY");
    assert.deepEqual(await impound.listDailySuspensions(w.tenantId, w.processId), [{ from: prep, to: registered }]);
    mock.timers.setTime(reversed.getTime());
    assert.equal((await w.service.accrueProcess(w.tenantId, w.processId, reversed)).accrued, 0);
    await w.service.reverseSettlement(w.who, w.processId, first ?? act.receipt.settlementId, { client_action_id: randomUUID(), reason: "Quitação lançada errada" });
    await w.service.accrueProcess(w.tenantId, w.processId, reversed);
    const lines = await charge.listCharges({ tenantId: w.tenantId, processId: w.processId });
    assert.equal(lines.filter((line) => line.kind === "DAILY").length, dailyCount);
    assert.equal((await w.service.getSettleableDueCents(w.tenantId, w.processId, reversed))!.dueCents, mode === "partes" ? partialDue : fullDue);
  });
}
