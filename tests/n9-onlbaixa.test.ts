import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { deriveBusinessDate, parseBusinessDate } from "../src/config/business-time.js";
import { createMemorySettlementUnitRunner, getMemoryManualSettlementStoreForTests } from "../src/modules/charging/charge.repository.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests, prepareSettlementInUnit } from "../src/modules/charging/charge.service.js";
import { ChargeError, type SettlementUnitRunner } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { createMemoryFinancialPeriodCloseStore, InMemoryFinancialPeriodCloseStore } from "../src/modules/financial-period-closes/financial-period-close.repository.js";
import { getMemoryFinancialTitleRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { createMemoryFinancialPeriodCloseService } from "../src/modules/financial-period-closes/financial-period-close.service.js";
import { createDefaultFinancialUnitOfWork } from "../src/modules/financial-uow/financial-uow.js";
import { assertFiscalRitoBeforeReversal } from "../src/modules/fiscal/fiscal-reversal.guard.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import {
  applyOnlinePayment, recordOnlineSettlementInUnit, reserveOnlineSettlementInUnit, resolveLockedOnlinePostingDates, type OnlinePaymentInput,
} from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { allocateOnlineIngress } from "../src/modules/impound-payments/impound-payment.online-money.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";


for (const operation of ["close", "reopen"] as const) {
  test(`CA-2: ${operation} aguarda a escrita financeira`, async () => {
    const unit = await createDefaultFinancialUnitOfWork();
    const store = createMemoryFinancialPeriodCloseStore();
    const order: string[] = [];
    const stop = new Error("end evaluation");
    const tenant = "period-" + operation;
    let pending!: Promise<void>;
    await unit.run(tenant, async () => {
      pending = store[operation](tenant, "2026-02", () => {
        order.push(operation);
        throw stop;
      }).then(() => assert.fail(), error => assert.equal(error, stop));
      await new Promise(resolve => setImmediate(resolve));
      order.push("write");
    });
    await pending;
    assert.deepEqual(order, ["write", operation]);
  });
}

test("T-2: meses pulados em ordem, sem repetir a trava", async () => {
  const locks: string[] = [];
  const dates = await resolveLockedOnlinePostingDates({
    async assertPeriodOpenShared(month, blocked) {
      locks.push(month);
      if (month < "2026-03") throw blocked(month);
    },
  }, ["2026-02-20", "2026-01-31"]);
  assert.deepEqual(locks, ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(dates.map(date => date.kind === "open" && date.postingDate), ["2026-03-01", "2026-03-01"]);
});

test("T-2: esgotamento e retomada no último mês", async () => {
  const floor = ["9999-12-01"];
  assert.deepEqual(await resolveLockedOnlinePostingDates({
    async assertPeriodOpenShared(month, blocked) { throw blocked(month); },
  }, floor), [{ kind: "no_open_day" }]);
  assert.deepEqual(await resolveLockedOnlinePostingDates({
    async assertPeriodOpenShared() {},
  }, floor), [{ kind: "open", postingDate: floor[0], competencia: "9999-12" }]);
});

test("T-2: falha de infraestrutura sobe", async () => {
  const failure = new Error("database unavailable");
  await assert.rejects(resolveLockedOnlinePostingDates({
    async assertPeriodOpenShared() { throw failure; },
  }, ["2026-01-31"]), error => error === failure);
});

test("B1: entrada sem bruto positivo permanece pendente sem abrir unidade", async () => {
  const module = await import("../src/modules/impound-payments/impound-payment.online-apply.js");
  const result = await module.applyOnlinePayment({
    async run() { throw new Error("invalid amount reached the unit"); },
  }, { grossCents: 0 } as Parameters<typeof module.applyOnlinePayment>[1]);
  assert.equal(result.outcome, "pending_reconciliation");
});
const paidAt = new Date("2027-02-01T01:40:00.000Z");
const registeredAt = new Date("2027-02-02T12:00:00.000Z");

async function world(tenantId: string = randomUUID(), dueCents = 1000) {
  const impound = getMemoryImpoundRepositoryForTests();
  const actor = { userId: randomUUID(), tenantId, roles: ["tenant_admin" as const], permissions: [] };
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, actorId: actor.userId, serviceOrderId: randomUUID(), profileId: randomUUID(), completedAt: paidAt,
    originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria",
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  for (const label of ["Conta A", "Conta B"]) {
    await accounts.create({ tenantId, name: label + " " + process.id, kind: "bank", currency: "BRL", openingBalance: 0, status: "active" });
  }
  const { items: [other, account] } = await accounts.list({ tenantId, search: process.id, limit: 2, offset: 0, includeInactive: false });
  assert.ok(other && account);
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({
    tenantId, name: "Pátio " + process.id, address: "Rua", branchId: randomUUID(), timezone: "America/Sao_Paulo",
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "V1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: paidAt });
  const yardId = yard.id;
  const charges = getMemoryChargeRepositoryForTests();
  const addCharge = (cents: number) => charges.createManualCharge({
    tenantId, actorId: actor.userId, processId: process.id, kind: "ADDITIONAL", quantity: "1.00",
    totalAmount: (cents / 100).toFixed(2), unitAmount: (cents / 100).toFixed(2), currency: "BRL", occurredAt: paidAt,
  });
  const line = await addCharge(dueCents);
  const intents = new InMemoryImpoundPaymentRepository({
    async processState() { return { processStatus: "ACTIVE_CUSTODY" }; },
    async settleableDue() { return { dueCents, overAccruedUnreconciled: false, currency: "BRL" }; },
  });
  const connection = { scope: "organization", connectionId: randomUUID() } as const;
  const intent = await intents.withProcessLock(tenantId, process.id, async scope => {
    const created = await scope.insertIntent({
      tenantId, processId: process.id, amountCents: 1100, currency: "BRL", methods: ["pix"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection, actorId: actor.userId, occurredAt: paidAt,
      expiresAt: registeredAt,
    });
    await scope.insertRef({ intentId: created.id, tenantId, provider: "stripe", account: connection, watch: "open" });
    const ledger = {
      id: randomUUID(), tenantId, yardId, intentId: created.id, operation: "charge:pix", provider: "stripe",
      externalReference: "pcl_" + created.id, currency: "BRL", amountCents: 1100, serviceDueCents: 1000,
    } as ImpoundPaymentLedgerSnapshot;
    await scope.enqueue({ tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id, ledgers: [ledger] });
    return created;
  });
  assert.ok(intent);
  const runner = createMemorySettlementUnitRunner(charges, impound,
    async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, getMemoryYardRepositoryForTests(),
    undefined, undefined, intents);
  const chargeId = "ch_" + randomUUID();
  const input: OnlinePaymentInput = {
    intentId: intent.id, tenantId, provider: "stripe", chargeId, reference: "patio:" + intent.id,
    providerIntentId: "pi_" + randomUUID(), account: connection, grossCents: 1100,
    method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };
  const entries = (month: string) => getMemoryFinancialEntryRepositoryForTests().findByCompetencia(tenantId, month);
  const read = () => runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const acts = () => runner.listSettlementsByProcess(tenantId, process.id);
  const setAccountCurrency = (currency: string) => accounts.update({ tenantId, financialAccountId: account.id, currency });
  return { tenantId, actor, process, impound, yardId, other, account, intent, intents, charges, addCharge, line, runner, input, entries, read, acts, setAccountCurrency };
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

for (const field of ["ownerName", "vehiclePlate", "vehicleModel", "vehicleColor"] as const) {
  test(`M03-07 CA-RECIBO: pagamento online não emite recibo sem ${field}`, async () => {
    const w = await world();
    const complete = await w.impound.findProcessById(w.tenantId, w.process.id);
    assert.ok(complete);
    // Registro antigo incompleto: a captura existe, mas não autoriza emitir o documento.
    w.impound.seedProcessForTests({ ...complete, [field]: " " });
    const chargesBefore = await w.charges.listCharges({ tenantId: w.tenantId, processId: w.process.id });
    const result = await applyOnlinePayment(w.runner, w.input);
    assert.ok(result.outcome === "applied" && result.kind === "held", JSON.stringify(result));
    assert.equal((await w.acts()).length, 0);
    assert.deepEqual(await w.charges.listCharges({ tenantId: w.tenantId, processId: w.process.id }), chargesBefore);
    assert.equal((await w.read())?.intent.appliedCents, 0);
    assert.equal((await w.read())?.intent.heldReason, "settlement_blocked");
    assert.equal((await w.entries("2027-01")).length, 1, "a captura recebida deve ser preservada uma vez");
    const replay = await applyOnlinePayment(w.runner, w.input);
    assert.equal(replay.outcome, "applied");
    assert.equal((await w.acts()).length, 0);
    assert.equal((await w.entries("2027-01")).length, 1);
  });
}

test("M03-07 CA-RECIBO: recibo online congela proprietário e veículo e replay preserva o retrato", async () => {
  const w = await world();
  const result = await applyOnlinePayment(w.runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
  assert.equal(result.receipt.ownerName, w.process.ownerName);
  assert.deepEqual([result.receipt.vehicle.plate, result.receipt.vehicle.model, result.receipt.vehicle.color],
    [w.process.vehiclePlate, w.process.vehicleModel, w.process.vehicleColor]);
  const before = await w.acts();
  const complete = await w.impound.findProcessById(w.tenantId, w.process.id);
  assert.ok(complete);
  w.impound.seedProcessForTests({ ...complete, ownerName: "Outro proprietário" });
  const replay = await applyOnlinePayment(w.runner, w.input);
  assert.ok(replay.outcome === "applied" && replay.kind === "replay");
  assert.deepEqual(await w.acts(), before);
});

function beforeAct(
  runner: SettlementUnitRunner,
  hook: (unit: Parameters<Parameters<SettlementUnitRunner["run"]>[1]>[0]) => void | Promise<void>,
): Pick<SettlementUnitRunner, "run"> {
  return {
    run(tenantId, work) {
      return runner.run(tenantId, unit => work({
        ...unit,
        onlinePayments: {
          ...unit.onlinePayments,
          async saveReceipt(receipt, isNew) {
            if (isNew) await hook(unit);
            return unit.onlinePayments.saveReceipt(receipt, isNew);
          },
        },
      }));
    },
  };
}

test("B1: conta do pátio recebe serviço, título quita só dívida e linha quitada fica fora (BO1, BO2, BO17)", async () => {
  const w = await world(randomUUID(), 600);
  const paidLine = await w.addCharge(200);
  await w.charges.settleProcess({
    tenantId: w.tenantId, processId: w.process.id, occurredAt: paidAt, actorId: w.actor.userId,
    estornos: [], onlyChargeIds: [paidLine.id],
  });
  const result = await applyOnlinePayment(w.runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
  assert.equal(result.receipt.amount, "6.00");
  assert.deepEqual(result.receipt.chargeIds, [w.line.id]);
  assert.deepEqual(result.receipt.lines.map(line => line.chargeId), [w.line.id]);
  assert.equal(result.receipt.accountId, w.account.id);
  assert.equal(result.receipt.paidAt, paidAt.toISOString());
  assert.equal(result.receipt.postingDate, "2027-01-31");
  assert.deepEqual((await w.entries("2027-01")).map(entry => [entry.accountId, entry.amount]), [[w.account.id, 10]]);
  const title = await getMemoryFinancialTitleRepositoryForTests().findById(w.tenantId, result.receipt.titleId);
  assert.equal(title?.paidAmount, 6);
  assert.equal((await w.read())?.intent.heldCents, 400);
});

for (const scenario of ["primeiro aviso", "avisos fora de ordem", "excedente após o ato", "janeiro fechado"] as const) {
  test(`ON-1: a captura que completa fixa a data — ${scenario}`, async () => {
    const w = await world();
    const excess = { providerFactKey: "cap_excess", grossCents: 50, occurredAt: registeredAt };
    const all = { ...w.input, grossCents: 1150, captures: [excess, ...w.input.captures] };
    if (scenario === "avisos fora de ordem") {
      const partial = await applyOnlinePayment(w.runner, { ...all, grossCents: 50, captures: [excess] });
      assert.equal(partial.outcome, "pending_reconciliation");
    }
    if (scenario === "janeiro fechado") {
      await createMemoryFinancialPeriodCloseService().close(w.actor, "2027-01", {});
    }
    const initial = scenario === "excedente após o ato" ? w.input : all;
    const result = await applyOnlinePayment(w.runner, initial);
    assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
    const postingDate = scenario === "janeiro fechado" ? "2027-02-01" : "2027-01-31";
    const titles = getMemoryFinancialTitleRepositoryForTests();
    const title = structuredClone(await titles.findById(w.tenantId, result.receipt.titleId));
    const readAct = () => w.runner.findSettlementById(w.tenantId, result.receipt.settlementId);
    const act = structuredClone(await readAct());
    assert.equal(result.receipt.paidAt, paidAt.toISOString());
    assert.equal(result.receipt.postingDate, postingDate);
    assert.equal(act?.paidAt.toISOString(), paidAt.toISOString());
    assert.equal(act?.postingDate, postingDate);
    assert.deepEqual(act?.receipt, result.receipt);
    assert.ok(title);
    assert.equal(title.competencia, postingDate.slice(0, 7));
    assert.equal(deriveBusinessDate(title.issueDate), postingDate);

    if (scenario === "excedente após o ato") {
      const added = await applyOnlinePayment(w.runner, { ...all, captures: [excess] });
      assert.ok(added.outcome === "applied" && added.kind === "held", JSON.stringify(added));
    }
    const replay = await applyOnlinePayment(w.runner, all);
    assert.ok(replay.outcome === "applied" && replay.kind === "replay", JSON.stringify(replay));
    assert.equal((await w.acts()).length, 1);
    assert.deepEqual(await readAct(), act);
    assert.deepEqual(await titles.findById(w.tenantId, result.receipt.titleId), title);
    const state = await w.read();
    assert.equal(state?.intent.heldCents, 50);
    const retained = state?.events.find(event => event.providerFactKey === excess.providerFactKey);
    assert.equal(retained?.occurredAt.toISOString(), registeredAt.toISOString());
    assert.ok(retained?.state === "posted");
    assert.equal(retained.serviceCents, 50);
    assert.equal(retained.postingDate, "2027-02-02");
  });
}

test("B2/B4: avisos simultâneos, segundo ch_ e preservação do pi_ original (BO18 e BO44)", async () => {
  const w = await world();
  const outcomes = await Promise.all([applyOnlinePayment(w.runner, w.input), applyOnlinePayment(w.runner, { ...w.input })]);
  assert.deepEqual(outcomes.map(result => result.outcome === "applied" && result.kind).sort(), ["replay", "settled"]);
  const chargeId = "ch_" + randomUUID();
  const second = { ...w.input, chargeId, providerIntentId: "pi_" + randomUUID(),
    captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }] };
  const result = await applyOnlinePayment(w.runner, second);
  assert.ok(result.outcome === "applied" && result.kind === "held");
  const state = await w.read();
  assert.equal(state?.intent.externalChargeId, w.input.providerIntentId);
  assert.equal(w.intents.readOnlineReference(w.tenantId, w.input.intentId)?.externalChargeId, w.input.providerIntentId);
  assert.equal(state?.intent.paidCents, 2000);
  assert.equal(state?.receipts.find(row => row.chargeId === second.chargeId)?.isDuplicate, true);
  assert.equal(state?.receipts.find(row => row.chargeId === w.input.chargeId)?.nextActNumber, 2);
  assert.equal((await w.entries("2027-01")).length, 2);
  assert.equal((await w.acts()).length, 1);
  const foreign = await world();
  assert.equal((await applyOnlinePayment(foreign.runner, { ...w.input, tenantId: foreign.tenantId })).outcome, "rejected");
  assert.equal((await foreign.entries("2027-01")).length, 0);
});

test("B4/B6: 1099 → 1100 → 1150 efetiva o serviço uma vez e retém a sobra", async () => {
  const w = await world();
  const first = { providerFactKey: "cap_first", grossCents: 1099, occurredAt: paidAt };
  const last = { providerFactKey: "cap_last", grossCents: 1, occurredAt: new Date("2027-02-01T04:00:00Z") };
  const excess = { providerFactKey: "cap_excess", grossCents: 50, occurredAt: new Date("2027-02-03T10:00:00Z") };
  const short = await applyOnlinePayment(w.runner, { ...w.input, grossCents: 1099, captures: [first] });
  assert.equal(short.outcome, "pending_reconciliation");
  assert.equal((await w.read())?.intent.heldCents, 1099);
  assert.equal((await w.entries("2027-01")).length, 0);
  const completed = await applyOnlinePayment(w.runner, { ...w.input, captures: [last] });
  assert.ok(completed.outcome === "applied" && completed.kind === "settled", JSON.stringify(completed));
  assert.equal(completed.receipt.paidAt, last.occurredAt.toISOString());
  assert.equal(completed.receipt.postingDate, "2027-02-01");
  assert.deepEqual((await w.entries("2027-01")).map(entry => entry.amount), [10]);
  await applyOnlinePayment(w.runner, { ...w.input, grossCents: 1150, captures: [excess] });
  assert.deepEqual((await w.entries("2027-02")).map(entry => entry.amount), [0.5]);
  assert.equal((await w.read())?.intent.heldCents, 50);
  assert.equal((await w.acts()).length, 1);
});

test("B5/B6: conta indisponível preserva observação e retomada fixa a conta do pátio", async () => {
  const w = await world();
  await w.setAccountCurrency("USD");
  const first = await applyOnlinePayment(w.runner, w.input);
  assert.equal(first.outcome, "pending_reconciliation");
  assert.equal((await w.read())?.events[0]?.state, "observed");
  assert.equal((await w.read())?.intent.heldReason, "yard_account_unavailable");
  assert.equal((await w.entries("2027-01")).length, 0);
  await w.setAccountCurrency("BRL");
  const next = await applyOnlinePayment(w.runner, w.input);
  assert.ok(next.outcome === "applied" && next.kind === "settled", JSON.stringify(next));
  assert.equal((await w.read())?.receipts[0]?.originAccountId, w.account.id);
  assert.equal((await w.entries("2027-01")).length, 1);
});

test("B3: o corte do leilão desfaz o ato mas a segunda unidade guarda o ingresso (BO16)", async () => {
  const w = await world();
  const process = await w.impound.findProcessById(w.tenantId, w.process.id);
  assert.ok(process);
  w.impound.seedProcessForTests({ ...process, status: "LOTTED" });
  await w.runner.run(w.tenantId, async unit => {
    const locked = await unit.findProcessForUpdate(w.tenantId, w.process.id);
    assert.ok(locked);
    await unit.lockProcessYard(locked);
    await assert.rejects(
      prepareSettlementInUnit(unit, locked, {
        tenantId: w.tenantId, processId: w.process.id, occurredAt: paidAt, registeredAt, amountCents: 1000,
      }),
      (error: unknown) => error instanceof ChargeError && error.reason === "settle_after_auction_list",
    );
  });
  const result = await applyOnlinePayment(w.runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "held", JSON.stringify(result));
  assert.equal((await w.read())?.intent.heldReason, "settlement_blocked");
  assert.equal((await w.entries("2027-01")).length, 1);
  assert.equal((await w.acts()).length, 0);
});

test("B3: baixa no balcão seguida do aviso retém o serviço sem criar outro título", async () => {
  const w = await world();
  const settled = await createMemoryChargeService().settle(w.actor, w.process.id, {
    client_action_id: randomUUID(), amount: "10.00", account_id: w.account.id, payment_method: "pix",
  }, paidAt);
  assert.equal(settled.kind, "settlement");
  const result = await applyOnlinePayment(w.runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "held");
  assert.equal((await w.read())?.intent.heldReason, "paid_after_manual_settlement");
  assert.equal((await w.entries("2027-01")).length, 2);
  assert.equal((await w.acts()).length, 1);
});

test("B6: erro de recibo reverte ingresso e dívida, recusa tipada efetiva ingresso uma vez", async () => {
  const w = await world();
  const failure = new Error("receipt store offline");
  const failing: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit, settlements: { ...unit.settlements, async insert() { throw failure; } },
    })),
  };
  await assert.rejects(applyOnlinePayment(failing, w.input), error => error === failure);
  assert.equal((await w.read())?.receipts.length, 0);
  assert.equal((await w.entries("2027-01")).length, 0);
  assert.equal((await w.acts()).length, 0);
  assert.equal((await w.charges.listCharges({ tenantId: w.tenantId, processId: w.process.id }))[0]?.settledAt, undefined);

  const refusal = new ChargeError(422, "CHARGE_CONFLICT", "test_receipt_refused", "Receipt was refused.");
  const refusing: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit, settlements: { ...unit.settlements, async insert() { throw refusal; } },
    })),
  };
  assert.equal((await applyOnlinePayment(refusing, w.input)).outcome, "applied");
  assert.equal((await w.read())?.intent.heldReason, "settlement_blocked");
  assert.equal((await w.entries("2027-01")).length, 1);
  assert.equal((await w.acts()).length, 0);
});

test("BO5: duas reservas gravadas na mesma unidade e uma reserva abortada", async () => {
  const w = await world(randomUUID(), 700);
  const second = await w.addCharge(300);
  const distractor = await w.addCharge(100);
  const held = await applyOnlinePayment(w.runner, w.input);
  assert.ok(held.outcome === "applied" && held.kind === "held");
  const receiptId = held.receiptId;
  const scope = { tenantId: w.tenantId, processId: w.process.id, paymentIntentId: w.intent.id, receiptId };
  const aborted = new Error("reserva sem ato");
  await assert.rejects(w.runner.run(w.tenantId, async unit => {
    await unit.findProcessForUpdate(w.tenantId, w.process.id);
    await unit.onlinePayments.read(w.input, true);
    await unit.onlineMoney.lockReceipt(scope);
    assert.equal((await reserveOnlineSettlementInUnit(unit, receiptId)).actNumber, 1);
    throw aborted;
  }), error => error === aborted);
  await w.runner.run(w.tenantId, async unit => {
    const process = await unit.findProcessForUpdate(w.tenantId, w.process.id);
    assert.ok(process);
    await unit.lockProcessYard(process);
    await unit.onlinePayments.read(w.input, true);
    await unit.onlineMoney.lockReceipt(scope);
    const account = await unit.onlineMoney.lockAccount(w.tenantId, w.account.id);
    assert.ok(account);
    // A prova reserva e grava duas seleções disjuntas sobre o mesmo lastro de serviço.
    // A primeira linha é composta por duas parcelas, com 700 e 300 centavos de ingresso.
    const original = w.line;
    const issued = new Date(paidAt);
    const fixture = await w.charges.listCharges({ tenantId: w.tenantId, processId: w.process.id });
    assert.equal(fixture.length, 3);
    assert.ok(fixture.some(line => line.id === distractor.id));
    for (const [line, cents] of [[second, 300], [original, 700]] as const) {
      const prepared = await prepareSettlementInUnit(unit, process, {
        ...scope, occurredAt: issued, registeredAt, chargeIds: [line.id], amountCents: cents, paymentMethod: "pix",
      });
      assert.equal(prepared.selection.kind, "settlement");
      const reservation = await reserveOnlineSettlementInUnit(unit, receiptId);
      const allocations = allocateOnlineIngress(await unit.onlineMoney.listAvailable(scope), cents);
      await recordOnlineSettlementInUnit(unit, {
        ...scope, ...reservation, ...prepared, process, selection: prepared.selection, registeredAt, account, allocations,
        competencia: "2027-01", postingDate: "2027-01-31", actorUserId: w.actor.userId, occurredAt: issued, paymentMethod: "pix",
        origin: "online", amount: (cents / 100).toFixed(2), amountCents: cents, titleDescription: "Quitação on-line",
      });
    }
  });
  const store = getMemoryManualSettlementStoreForTests();
  for (const n of [1, 2]) {
    const stored = await store.findByAction(w.tenantId, w.actor.userId, `online:${receiptId}:${n}`);
    assert.equal(stored?.receiptId, receiptId);
    assert.equal(stored.actNumber, n);
  }
  assert.equal((await w.read())?.receipts[0]?.nextActNumber, 3);
});

async function periodApi(work: (api: {
  tenantId: string;
  change: (method: "close" | "reopen", month: string) => Promise<void>;
}) => Promise<void>) {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const [{ resetFinancialTitleRuntimeForTests }, { resetFinancialEntryRuntimeForTests }, { resetFinancialAccountRuntimeForTests }] = await Promise.all([
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/financial-entries/financial-entry.service.js"),
    import("../src/modules/financial-accounts/financial-account.service.js"),
  ]);
  resetFinancialTitleRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Financeiro " + randomUUID(), modules: ["dashboard", "finance"] });
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    await work({
      tenantId: tenant.id,
      async change(method, month) {
        const response = await fetch(baseUrl + "/api/v1/financial-periods/" + month + "/" + method, {
          method: "POST", headers: {
            "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": "tenant_admin",
          },
          body: JSON.stringify(method === "reopen" ? { reason: "Conferência do período" } : {}),
        });
        assert.equal(response.status, 200, await response.text());
      },
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    resetFinancialTitleRuntimeForTests();
    resetFinancialEntryRuntimeForTests();
    resetFinancialAccountRuntimeForTests();
  }
}

test("T-2A/baixa primeiro: POST fecha fevereiro após ler um ingresso de 10", async t => {
  await periodApi(async api => {
    const w = await world(api.tenantId);
    const store = new InMemoryFinancialPeriodCloseStore();
    await api.change("close", "2027-01");
    const january = await store.find(api.tenantId, "2027-01");
    const writing = deferred();
    const releaseWrite = deferred();
    const closeReached = deferred();
    const order: string[] = [];
    const proto = InMemoryFinancialPeriodCloseStore.prototype;
    const originalClose = proto.close;
    const originalLoad = proto.loadCompetencia;
    t.mock.method(proto, "close", async function (this: InMemoryFinancialPeriodCloseStore, ...args: Parameters<typeof originalClose>) {
      if (args[1] === "2027-02") closeReached.release();
      return originalClose.apply(this, args);
    });
    t.mock.method(proto, "loadCompetencia", async function (this: InMemoryFinancialPeriodCloseStore, ...args: Parameters<typeof originalLoad>) {
      if (args[1] === "2027-02") order.push("snapshot");
      return originalLoad.apply(this, args);
    });
    const runner = beforeAct(w.runner, async () => {
      writing.release();
      await releaseWrite.promise;
      order.push("baixa");
    });
    const payment = applyOnlinePayment(runner, w.input);
    let close: Promise<void> | undefined;
    try {
      await Promise.race([writing.promise, payment.then(result => { throw new Error(JSON.stringify(result)); })]);
      close = api.change("close", "2027-02");
      await Promise.race([closeReached.promise, close]);
    } finally {
      releaseWrite.release();
    }
    const result = await payment;
    await close;
    assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
    assert.equal(result.receipt.paidAt, paidAt.toISOString());
    assert.equal(result.receipt.postingDate, "2027-02-01");
    const feb = await store.find(api.tenantId, "2027-02");
    assert.deepEqual({
      order, count: feb?.snapshot?.latest.material.entries.in.count, amount: feb?.snapshot?.latest.material.entries.in.sumAmount,
    }, { order: ["baixa", "snapshot"], count: 1, amount: 10 });
    assert.deepEqual(await store.find(api.tenantId, "2027-01"), january);
    const entries = await w.entries("2027-02");
    assert.deepEqual(entries.map(entry => [deriveBusinessDate(entry.occurredAt), entry.amount]), [["2027-02-01", 10]]);
    const repeated = { ...w.input, externalEventId: "evt_repetido" };
    let periodReads = 0;
    const replay = await applyOnlinePayment({
      run: (tenantId, work) => w.runner.run(tenantId, unit => work({
        ...unit,
        onlinePayments: { ...unit.onlinePayments, async isPeriodOpen(month) {
          periodReads++;
          return unit.onlinePayments.isPeriodOpen(month);
        } },
      })),
    }, repeated);
    assert.equal(periodReads, 0, "replay reutiliza a data do fato sem consultar calendário");
    assert.deepEqual(replay, { outcome: "applied", kind: "replay", receiptId: result.receiptId });
    assert.equal((await w.entries("2027-02")).length, 1);
    assert.equal((await w.acts()).length, 1);
  });
});

test("T-2A/fechamento primeiro: POST invalida fevereiro entre pré-leitura e unidade (BO42, BO43)", async () => {
  await periodApi(async api => {
    const w = await world(api.tenantId);
    const store = new InMemoryFinancialPeriodCloseStore();
    await api.change("close", "2027-01");
    let calls = 0;
    let february: Awaited<ReturnType<typeof store.find>>;
    const runner: Pick<SettlementUnitRunner, "run"> = {
      async run(tenant, work) {
        const invocation = ++calls;
        const result = await w.runner.run(tenant, work);
        if (invocation === 1) {
          await api.change("close", "2027-02");
          february = await store.find(tenant, "2027-02");
        }
        return result;
      },
    };
    const result = await applyOnlinePayment(runner, w.input);
    assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
    assert.ok(calls >= 4);
    assert.equal(result.receipt.paidAt, paidAt.toISOString());
    assert.equal(result.receipt.postingDate, "2027-03-01");
    assert.equal((await w.entries("2027-02")).length, 0);
    assert.deepEqual((await w.entries("2027-03")).map(row => row.amount), [10]);
    assert.deepEqual(await store.find(api.tenantId, "2027-02"), february!);
    assert.equal(february?.snapshot?.latest.material.entries.in.count, 0);
  });
});

test("T-2A/reabertura: POST aguarda a baixa de março e o pagamento seguinte usa fevereiro (BO50)", async t => {
  await periodApi(async api => {
    const w = await world(api.tenantId);
    const store = new InMemoryFinancialPeriodCloseStore();
    await api.change("close", "2027-01");
    await api.change("close", "2027-02");
    const reached = deferred();
    const releaseWrite = deferred();
    const beforeWrite = deferred();
    const order: string[] = [];
    const proto = InMemoryFinancialPeriodCloseStore.prototype;
    const original = proto.reopen;
    t.mock.method(proto, "reopen", async function (this: InMemoryFinancialPeriodCloseStore, ...args: Parameters<typeof original>) {
      reached.release();
      return original.call(this, args[0], args[1], value => {
        order.push("reabertura");
        return args[2](value);
      });
    });
    const payment = applyOnlinePayment(beforeAct(w.runner, async () => {
      beforeWrite.release();
      await releaseWrite.promise;
      order.push("baixa");
    }), w.input);
    let reopen: Promise<void> | undefined;
    let statusBeforeWriting: string | undefined;
    try {
      await Promise.race([beforeWrite.promise, payment.then(result => { throw new Error(JSON.stringify(result)); })]);
      reopen = api.change("reopen", "2027-02");
      await Promise.race([reached.promise, reopen]);
      statusBeforeWriting = (await store.find(api.tenantId, "2027-02"))?.status;
    } finally {
      releaseWrite.release();
    }
    const result = await payment;
    await reopen;
    assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
    assert.equal(result.receipt.postingDate, "2027-03-01");
    assert.equal(result.receipt.paidAt, paidAt.toISOString());
    assert.equal((await store.find(api.tenantId, "2027-02"))?.status, "reopened");
    assert.deepEqual({ order, statusBeforeWriting }, { order: ["baixa", "reabertura"], statusBeforeWriting: "closed" });
    assert.deepEqual((await w.entries("2027-03")).map(row => row.amount), [10]);

    const next = await world(api.tenantId);
    const applied = await applyOnlinePayment(next.runner, next.input);
    assert.ok(applied.outcome === "applied" && applied.kind === "settled", JSON.stringify(applied));
    assert.equal(applied.receipt.postingDate, "2027-02-01");
    assert.deepEqual((await next.entries("2027-02")).map(row => row.amount), [10]);
    assert.equal((await store.find(api.tenantId, "2027-02"))?.snapshot?.latest.material.entries.in.count, 0);
  });
});

test("B6: sem dia válido registra a observação; reabertura efetiva o mesmo fato (BO42)", async () => {
  const w = await world();
  const atLimit = parseBusinessDate("9999-12-31");
  const input = { ...w.input, captures: [{ ...w.input.captures[0], occurredAt: atLimit }] };
  const closedRunner: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit,
      fin: { ...unit.fin, async assertPeriodOpenShared(month, blocked) { throw blocked(month); } },
      onlinePayments: { ...unit.onlinePayments, async isPeriodOpen() { return false; } },
    })),
  };
  const blocked = await applyOnlinePayment(closedRunner, input);
  assert.equal(blocked.outcome, "pending_reconciliation");
  assert.equal((await w.read())?.receipts[0]?.pendingCode, "no_open_day");
  assert.equal((await w.entries("9999-12")).length, 0);
  const resumed = await applyOnlinePayment(w.runner, input);
  assert.ok(resumed.outcome === "applied" && resumed.kind === "settled", JSON.stringify(resumed));
  assert.equal(resumed.receipt.postingDate, "9999-12-31");
  assert.equal((await w.entries("9999-12")).length, 1);
});

test("B3: conferência do legado e congelamento retêm com ingresso efetivado", async () => {
  for (const guard of ["legado", "congelamento"] as const) {
    const w = await world();
    if (guard === "legado") {
      w.charges.setLegacyConferenceForTests(w.tenantId, w.process.id, { legacyMapped: true, latest: null });
    } else {
      const process = await w.impound.findProcessById(w.tenantId, w.process.id);
      assert.ok(process);
      w.impound.seedProcessForTests({ ...process, frozenAt: registeredAt });
    }
    const result = await applyOnlinePayment(w.runner, w.input);
    assert.ok(result.outcome === "applied" && result.kind === "held", JSON.stringify(result));
    assert.equal((await w.read())?.intent.heldReason, "settlement_blocked", guard);
    assert.equal((await w.entries("2027-01")).length, 1, guard);
    assert.equal((await w.acts()).length, 0, guard);
  }
});

test("BO43: a fonte muda entre a pré-leitura e FOR UPDATE com janeiro e fevereiro abertos", async () => {
  const w = await world();
  const changedAt = new Date("2027-02-02T12:00:00Z");
  let first = true;
  const runner: Pick<SettlementUnitRunner, "run"> = {
    async run(tenantId, work) {
      const result = await w.runner.run(tenantId, work);
      if (first) {
        first = false;
        await w.setAccountCurrency("USD");
        const observed = await applyOnlinePayment(w.runner, {
          ...w.input, captures: [{ ...w.input.captures[0], occurredAt: changedAt }],
        });
        assert.equal(observed.outcome, "pending_reconciliation");
        assert.equal((await w.entries("2027-02")).length, 0);
        await w.setAccountCurrency("BRL");
      }
      return result;
    },
  };
  const result = await applyOnlinePayment(runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
  assert.equal(result.receipt.paidAt, changedAt.toISOString());
  assert.equal(result.receipt.postingDate, "2027-02-02");
  assert.equal((await w.entries("2027-01")).length, 0);
  assert.equal((await w.entries("2027-02")).length, 1);
  assert.equal((await w.acts()).length, 1);
});

test("B3: seleção divergente sob trava mantém dívida e efetiva só o ingresso", async () => {
  const w = await world();
  let readings = 0;
  const runner: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => {
      const charges = new Proxy(unit.charges, {
        get(target, prop, receiver) {
          if (prop !== "listCharges") {
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (...args: Parameters<typeof target.listCharges>) => {
            const rows = await target.listCharges(...args);
            return ++readings === 2 ? rows.map(row => ({ ...row, settledAt: registeredAt })) : rows;
          };
        },
      });
      return work({ ...unit, charges });
    }),
  };
  const result = await applyOnlinePayment(runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "held", JSON.stringify(result));
  assert.equal((await w.read())?.intent.heldReason, "settlement_blocked");
  assert.equal((await w.acts()).length, 0);
  assert.equal((await w.entries("2027-01")).length, 1);
});

test("B3: balcão e aviso simultâneos gravam um único ato de quitação", async () => {
  const w = await world();
  const counter = createMemoryChargeService().settle(w.actor, w.process.id, {
    client_action_id: randomUUID(), amount: "10.00", account_id: w.account.id, payment_method: "pix",
  }, paidAt);
  const [manual, online] = await Promise.allSettled([counter, applyOnlinePayment(w.runner, w.input)]);
  assert.equal(online.status, "fulfilled");
  if (online.status !== "fulfilled") return;
  assert.equal(online.value.outcome, "applied");
  if (online.value.outcome !== "applied") return;
  if (online.value.kind === "settled") {
    assert.equal(manual.status, "rejected");
    assert.equal((await w.entries("2027-01")).length, 1);
  } else {
    assert.equal(manual.status, "fulfilled");
    assert.equal((await w.read())?.intent.heldReason, "paid_after_manual_settlement");
    assert.equal((await w.entries("2027-01")).length, 2);
  }
  assert.equal((await w.acts()).length, 1);
});

test("B3: rito fiscal obrigatório impede o estorno da diária e preserva o ingresso confirmado", async () => {
  const w = await world();
  const process = await w.impound.findProcessById(w.tenantId, w.process.id);
  assert.ok(process);
  const enteredAt = new Date("2027-01-31T12:00:00Z");
  w.impound.seedProcessForTests({ ...process, enteredAt });
  const accrued = await w.charges.accrueDailyCharge({
    tenantId: w.tenantId, processId: w.process.id, refDate: "2027-02-01",
    unitAmount: "2.00", currency: "BRL", periodSeq: 1, occurredAt: registeredAt,
  });
  assert.equal(accrued.created, true);
  w.impound.seedProcessForTests({ ...process, enteredAt, frozenAt: enteredAt });
  let fiscalChecks = 0;
  const runner: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit,
      async assertFiscalRitoBeforeReversal() {
        fiscalChecks++;
        assertFiscalRitoBeforeReversal(true);
      },
    })),
  };
  const result = await applyOnlinePayment(runner, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "held", JSON.stringify(result));
  assert.equal(fiscalChecks, 1);
  assert.equal((await w.read())?.intent.heldReason, "settlement_blocked");
  assert.equal((await w.entries("2027-01")).length, 1);
  assert.equal((await w.acts()).length, 0);
  const ledger = await w.charges.listCharges({ tenantId: w.tenantId, processId: w.process.id });
  assert.equal(ledger.filter(row => row.kind === "ADJUSTMENT").length, 0);
});

test("virada em andamento: o pagamento confirmado espera sem efeito e é aplicado depois da abertura", async () => {
  const w = await world();
  let frozen = true;
  const gated: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({ ...unit, observeManualCutover: async () => frozen })),
  };
  assert.deepEqual(await applyOnlinePayment(gated, w.input), { outcome: "pending_reconciliation" });
  assert.deepEqual([(await w.entries("2027-01")).length, (await w.acts()).length], [0, 0]);
  frozen = false;
  const result = await applyOnlinePayment(gated, w.input);
  assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
  assert.equal((await w.acts()).length, 1);
});
