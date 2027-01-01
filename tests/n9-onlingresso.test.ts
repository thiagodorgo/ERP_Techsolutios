import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getMemoryAuctionEventRepositoryForTests, getMemoryAuctionRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { parseBusinessDate } from "../src/config/business-time.js";
import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { postSettlementMoneyInUnit } from "../src/modules/charging/charge.settlement-core.js";
import type { SettlementUnitContext } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryFinancialPeriodCloseRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import {
  readOnlineIngressAvailability, registerOnlineIngressInUnit, resolveOnlinePostingDate,
} from "../src/modules/impound-payments/impound-payment.online-money.js";

const real = new Date("2027-02-01T01:40:00Z");
const postingDate = "2027-02-01";
const resolved = { kind: "open", postingDate, competencia: "2027-02" } as const;

async function fixture() {
  const tenantId = randomUUID();
  const actorUserId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietaria", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintetico", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Aguardando vistoria", completedAt: real, actorId: actorUserId,
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  const createAccount = (name: string) => accounts.create({
    tenantId, name, kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  const a = await createAccount("Conta A");
  const b = await createAccount("Conta B");
  await setProcessYardAccount(tenantId, process.id, a.id);
  const charges = getMemoryChargeRepositoryForTests();
  const line = await charges.createManualCharge({
    tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "6.00",
    totalAmount: "6.00", currency: "BRL", occurredAt: real, actorId: actorUserId,
  });
  const runner = createMemorySettlementUnitRunner(
    charges, impound, async () => ({ examined: false, accrued: 0, errors: 0 }),
    undefined, undefined, undefined, getMemoryAuctionRepositoryForTests(),
  );
  const scope = { tenantId, processId: process.id, paymentIntentId: randomUUID(), receiptId: randomUUID() };
  const fact = { kind: "capture", providerFactKey: "capture-1", grossCents: 1000, occurredAt: real } as const;
  const ingress = { ...scope, fact, serviceCents: 1000, yardAccountId: a.id, actorUserId,
    currency: "BRL", paymentMethod: "pix", resolved } as const;
  const periods = getMemoryFinancialPeriodCloseRepositoryForTests();
  periods.setPeriodStatus(tenantId, "2027-01", "closed");
  const register = () => runner.run(tenantId, (unit) => registerOnlineIngressInUnit(unit, ingress));

  async function settle(unit: SettlementUnitContext, sources: readonly { moneyEventId: string; serviceCents: number }[],
    occurredAt = real, actDate = postingDate) {
    const locked = await unit.findProcessForUpdate(tenantId, process.id);
    const accrual = await unit.charges.loadAccrualContext(tenantId, process.id);
    assert.ok(locked && accrual);
    const { result } = await postSettlementMoneyInUnit(unit, {
      ...scope, process: locked, accrual,
      selection: {
        kind: "settlement", coversAll: true, currency: "BRL", totalDueCents: 600,
        lines: [{ charge: line, amountCents: 600 }], stampChargeIds: [line.id],
      },
      registeredAt: new Date(actDate + "T20:00:00Z"), suspendedFrom: undefined, stoppedAt: undefined, estornos: [],
      account: { ...a, isActive: true }, competencia: actDate.slice(0, 7), actorUserId,
      occurredAt, paymentMethod: "pix", clientActionId: "online:" + scope.receiptId + ":1",
      requestFingerprint: "a".repeat(64), amount: "6.00", amountCents: 600,
      titleDescription: "Quitação on-line", origin: "online", actNumber: 1,
      postingDate: actDate, allocations: sources,
    });
    return result;
  }
  return { tenantId, impound, charges, line, a, b, accounts, runner, scope, ingress, periods, register, settle };
}

test("CA-1 · 31/01 real, caixa em 01/02, quitação de 600 e saldo disponível de 400", async () => {
  const f = await fixture();
  const posted = await f.register();
  assert.equal(posted.event.state, "posted");
  const entry = await getMemoryFinancialEntryRepositoryForTests().findById(f.tenantId, posted.event.entryId);
  assert.ok(entry);
  assert.equal(entry.occurredAt.toISOString(), parseBusinessDate(postingDate).toISOString());
  assert.equal(entry.competencia, "2027-02");
  assert.equal(entry.titleId, undefined);
  const act = await f.runner.run(f.tenantId, (unit) => f.settle(unit, [{ moneyEventId: posted.event.id, serviceCents: 600 }]));
  assert.equal(act.receipt.version, 2);
  assert.equal(act.receipt.entryId, entry.id);
  await f.runner.run(f.tenantId, async (unit) => {
    const title = await unit.fin.titles.findById(f.tenantId, act.receipt.titleId);
    assert.ok(title);
    assert.deepEqual([title.paidAmount, title.status, title.competencia], [6, "paid", "2027-02"]);
    assert.equal(title.issueDate.toISOString(), parseBusinessDate(postingDate).toISOString());
    assert.equal(await unit.fin.entries.hasYardSettlement(f.tenantId, entry.id), true);
  });
  assert.equal(act.receipt.paidAt, real.toISOString());
  assert.equal(act.receipt.postingDate, postingDate);
  const stored = await f.runner.findSettlementById(f.tenantId, act.receipt.settlementId);
  assert.deepEqual(stored?.allocations, [{
    moneyEventId: posted.event.id, serviceCents: 600, entryId: entry.id, occurredAt: real.toISOString(), postingDate,
  }]);
  const available = await f.runner.run(f.tenantId, (unit) => readOnlineIngressAvailability(unit.onlineMoney, f.scope));
  assert.deepEqual(available.map(({ availableCents }) => availableCents), [400]);
  const entries = getMemoryFinancialEntryRepositoryForTests();
  assert.deepEqual(await entries.sumByAccount(f.tenantId, f.a.id), { inflow: 10, outflow: 0 });
  f.periods.setPeriodStatus(f.tenantId, "2027-02", "closed");
  await setProcessYardAccount(f.tenantId, f.scope.processId, f.b.id);
  const replay = await f.runner.run(f.tenantId, (unit) => registerOnlineIngressInUnit(unit, {
    ...f.ingress, yardAccountId: f.b.id, resolved: { kind: "no_open_day" },
  }));
  assert.deepEqual(replay.event, posted.event);
  assert.deepEqual(await entries.sumByAccount(f.tenantId, f.b.id), { inflow: 0, outflow: 0 });
});

test("§7 · resolução atravessa meses fechados e prova o esgotamento do calendário", async () => {
  const consulted: string[] = [];
  const result = await resolveOnlinePostingDate(real, async (period) => {
    consulted.push(period);
    return period === "2027-03";
  });
  assert.deepEqual(result, { kind: "open", postingDate: "2027-03-01", competencia: "2027-03" });
  assert.deepEqual(consulted, ["2027-01", "2027-02", "2027-03"]);
  assert.deepEqual(await resolveOnlinePostingDate("9999-12-31", async () => false), { kind: "no_open_day" });
});

test("CA-1 · observação recuperável, conta histórica e parcelas de mais de um ingresso", async () => {
  const f = await fixture();
  const observed = await f.runner.run(f.tenantId, (unit) => registerOnlineIngressInUnit(unit, {
    ...f.ingress, yardAccountId: null, serviceCents: 400,
  }));
  assert.equal(observed.pendingCode, "account_unavailable");
  assert.equal(observed.event.state, "observed");
  const entries = getMemoryFinancialEntryRepositoryForTests();
  assert.deepEqual(await entries.sumByAccount(f.tenantId, f.a.id), { inflow: 0, outflow: 0 });
  const noDay = await f.runner.run(f.tenantId, (unit) => registerOnlineIngressInUnit(unit, {
    ...f.ingress, resolved: { kind: "no_open_day" }, serviceCents: 400,
  }));
  assert.equal(noDay.pendingCode, "no_open_day");
  assert.deepEqual(noDay.event, observed.event);
  const first = await f.runner.run(f.tenantId, (unit) => registerOnlineIngressInUnit(unit, {
    ...f.ingress, fact: { ...f.ingress.fact, occurredAt: new Date("2027-02-01T08:00:00Z") }, serviceCents: 400,
  }));
  assert.equal(first.event.state, "posted");
  assert.equal(first.event.id, observed.event.id);
  assert.equal(first.event.occurredAt.toISOString(), real.toISOString());

  await setProcessYardAccount(f.tenantId, f.scope.processId, f.b.id);
  await f.accounts.softDelete(f.tenantId, f.a.id, f.ingress.actorUserId);
  const secondTime = new Date("2027-02-07T11:20:00Z");
  const second = await f.runner.run(f.tenantId, (unit) => registerOnlineIngressInUnit(unit, {
    ...f.ingress, yardAccountId: f.b.id, serviceCents: 600,
    fact: { ...f.ingress.fact, providerFactKey: "capture-2", grossCents: 600, occurredAt: secondTime },
    resolved: { ...resolved, postingDate: "2027-02-07" },
  }));
  assert.equal(second.event.state, "posted");
  assert.equal(second.event.accountId, f.a.id);

  const parts = [{ moneyEventId: first.event.id, serviceCents: 400 }, { moneyEventId: second.event.id, serviceCents: 200 }];
  await assert.rejects(
    f.runner.run(f.tenantId, (unit) => f.settle(unit, [...parts].reverse(), secondTime, "2027-02-07")),
    { reason: "online_ingress_mismatch" },
  );
  f.periods.setPeriodStatus(f.tenantId, "2027-02", "closed");
  await assert.rejects(
    f.runner.run(f.tenantId, (unit) => f.settle(unit, parts, secondTime, "2027-02-07")),
    { reason: "period_closed" },
  );
  const { receipt } = await f.runner.run(f.tenantId, (unit) => f.settle(unit, parts, secondTime, "2027-03-01"));
  assert.equal(receipt.version, 2);
  assert.equal(receipt.postingDate, "2027-03-01");
  assert.equal(receipt.paidAt, secondTime.toISOString());
  assert.deepEqual(receipt.allocations?.map((source) => [source.entryId, source.serviceCents, source.occurredAt, source.postingDate]), [
    [first.event.entryId, 400, real.toISOString(), "2027-02-01"],
    [second.event.entryId, 200, secondTime.toISOString(), "2027-02-07"],
  ]);
  assert.deepEqual(await entries.sumByAccount(f.tenantId, f.a.id), { inflow: 10, outflow: 0 });
  assert.deepEqual(await entries.sumByAccount(f.tenantId, f.b.id), { inflow: 0, outflow: 0 });
});

test("CA-1 · falha do recibo desfaz ingresso, conta fixada, título, carimbos e trilha", async () => {
  const f = await fixture();
  const auctions = getMemoryAuctionEventRepositoryForTests();
  const { event: auction } = await auctions.create(f.tenantId, randomUUID(), f.ingress.actorUserId, {
    branchId: null, name: "Leilão de teste", auctionOn: new Date(Date.now() + 86_400_000),
    edictOn: null, classification: null, legacyClassificationLabel: null,
  });
  await auctions.addLot(f.tenantId, auction.id, f.scope.processId, f.ingress.actorUserId, "CONSERVED", null);
  assert.equal(await auctions.hasActiveLot(f.tenantId, f.scope.processId), true);
  const failure = new Error("Falha na gravação do recibo");
  const events = await f.impound.listEvents(f.tenantId, f.scope.processId);
  let titleId: string | undefined;
  let actId: string | undefined;
  await assert.rejects(f.runner.run(f.tenantId, async (unit) => {
    const { event } = await registerOnlineIngressInUnit(unit, f.ingress);
    return f.settle({
      ...unit, settlements: {
        ...unit.settlements,
        async insert(input) {
          await unit.settlements.insert(input);
          assert.equal(await auctions.hasActiveLot(f.tenantId, f.scope.processId), false);
          titleId = input.titleId;
          actId = input.id;
          throw failure;
        },
      },
    }, [{ moneyEventId: event.id, serviceCents: 600 }]);
  }), (error) => error === failure);
  assert.ok(titleId && actId);
  assert.equal(await f.runner.findSettlementById(f.tenantId, actId), undefined);
  await f.runner.run(f.tenantId, async (unit) => {
    assert.equal(await unit.fin.titles.findById(f.tenantId, titleId!), undefined);
    assert.equal(await unit.onlineMoney.lockReceipt(f.scope), undefined);
  });
  assert.deepEqual(await f.impound.listEvents(f.tenantId, f.scope.processId), events);
  assert.equal(await auctions.hasActiveLot(f.tenantId, f.scope.processId), true);
  assert.equal((await f.charges.listCharges({ tenantId: f.tenantId, processId: f.scope.processId }))[0]?.settledAt, undefined);
  assert.deepEqual(await getMemoryFinancialEntryRepositoryForTests().sumByAccount(f.tenantId, f.a.id), { inflow: 0, outflow: 0 });
  const retry = await f.runner.run(f.tenantId, (unit) => registerOnlineIngressInUnit(unit, { ...f.ingress, yardAccountId: f.b.id }));
  assert.equal(retry.event.accountId, f.b.id);
});
