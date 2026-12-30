// B-LEG-M03-03b — T-16 do plano v3 (§9) e A-16: a memória de cálculo traz o PAGO e o SALDO prontos do servidor (R-8).
//   - `paidTotal` = Σ do líquido (linha + ajustes que a apontam) das linhas exigíveis quitadas;
//   - `balance` = o MESMO número de `getPublicSummary().totalDueCents` (um só valor de débito em toda superfície);
//   - por tipo: `subtotals[].paid` e `subtotals[].balance`; a linha de subtotal do ADJUSTMENT traz 0/0 (o ajuste já
//     entrou no líquido da linha que ele aponta e não conta duas vezes).
// M-36 (o saldo sem somar os ajustes) deixa o saldo em 40,00 em vez de 30,00 e este arquivo vermelho.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";

function actor(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
}

// B-LEG-M03-04a: o ato de quitação no balcão passou a exigir corpo completo (conta + meio + valor + client_action_id).
// Helper: quita INTEGRALMENTE o devido do processo com uma conta caixa criada na hora (memória).
async function quitFull(service: ReturnType<typeof createMemoryChargeService>, tenantId: string, processId: string) {
  const due = await service.getSettleableDueCents(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: `Caixa do balcão ${randomUUID()}`,
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id); // GRV-PI CA-05: só arranjo
  return service.settle(actor(tenantId), processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}

async function openProcess(tenantId: string): Promise<string> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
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
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  return process.id;
}

// Cenário: REMOVAL 150 e ADDITIONAL 21 QUITADAS; depois um ajuste −20 na REMOVAL quitada, um ADDITIONAL 40 em aberto
// e um ajuste −10 nele. Pago = 130 + 21 = 151; saldo = 40 − 10 = 30; total do ledger = 150 + 21 + 40 − 20 − 10 = 181.
async function scenario() {
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  const removal = await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId: who.tenantId,
    processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: "150.00",
    totalAmount: "150.00",
    currency: "BRL",
    actorId: who.userId,
    occurredAt: new Date(),
  });
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "2", unit_amount: "10.50" });
  const settled = await quitFull(service, tenantId, processId);
  assert.equal(settled.receipt.settledCount, 2);
  await service.createManual(who, processId, { kind: "ADJUSTMENT", quantity: "1", unit_amount: "20.00", total_amount: "-20.00", adjustment_of_charge_id: removal.id });
  const open = await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  await service.createManual(who, processId, { kind: "ADJUSTMENT", quantity: "1", unit_amount: "10.00", total_amount: "-10.00", adjustment_of_charge_id: open.id });
  return { tenantId, processId, service, who };
}

test("T-16/A-16 (R-8): pago, saldo e total com linhas pagas, abertas e ajustadas", async () => {
  const { processId, service, who } = await scenario();
  const statement = await service.getStatement(who, processId);
  assert.equal(statement.total, "181.00");
  assert.equal(statement.paidTotal, "151.00", "o ajuste da linha quitada entra no pago dela");
  assert.equal(statement.balance, "30.00", "o ajuste da linha aberta entra no saldo");
});

test("T-M02-14-01: lançamento manual e memória sem vistoria de recepção", async () => {
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const intake = await getMemoryImpoundRepositoryForTests().getIntakeState(tenantId, processId);
  assert.equal(intake?.inspection, undefined, "a recepção começa sem vistoria");

  const service = createMemoryChargeService();
  const who = actor(tenantId);
  const created = await service.createManual(who, processId, {
    kind: "ADDITIONAL",
    quantity: "1",
    unit_amount: "150.00",
  });
  assert.deepEqual([created.kind, created.quantity, created.unitAmount, created.totalAmount], ["ADDITIONAL", "1.00", "150.00", "150.00"]);

  const statement = await service.getStatement(who, processId);
  assert.equal(statement.total, "150.00");
  assert.equal(statement.balance, "150.00");
  assert.equal(statement.lines.length, 1);
  assert.equal(statement.lines[0]?.id, created.id);
  assert.equal((await getMemoryImpoundRepositoryForTests().getIntakeState(tenantId, processId))?.inspection, undefined);
});

test("T-16/A-16 (R-8): o saldo da memória é o MESMO número do resumo público, ao centavo", async () => {
  const { tenantId, processId, service, who } = await scenario();
  const statement = await service.getStatement(who, processId);
  const summary = await service.getPublicSummary(tenantId, processId);
  assert.equal(summary.totalDueCents, 3000);
  assert.equal(statement.balance, (summary.totalDueCents / 100).toFixed(2));
});

test("T-16 (R-8): por tipo — pago e saldo de cada subtotal; o ADJUSTMENT não conta duas vezes", async () => {
  const { processId, service, who } = await scenario();
  const statement = await service.getStatement(who, processId);
  const byKind = Object.fromEntries(statement.subtotals.map((entry) => [entry.kind, [entry.total, entry.paid, entry.balance]]));
  assert.deepEqual(byKind, {
    REMOVAL: ["150.00", "130.00", "0.00"],
    ADDITIONAL: ["61.00", "21.00", "30.00"],
    ADJUSTMENT: ["-30.00", "0.00", "0.00"],
  });
  const paidSum = statement.subtotals.reduce((acc, entry) => acc + Math.round(Number(entry.paid) * 100), 0);
  const balanceSum = statement.subtotals.reduce((acc, entry) => acc + Math.round(Number(entry.balance) * 100), 0);
  assert.equal(paidSum, 15_100, "a soma dos pagos por tipo é o pago total");
  assert.equal(balanceSum, 3_000, "a soma dos saldos por tipo é o saldo");
});

test("T-16 (R-8): tudo quitado → saldo 0,00; nada lançado → 0,00 nos três campos", async () => {
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  const empty = await service.getStatement(who, processId);
  assert.deepEqual([empty.total, empty.paidTotal, empty.balance, empty.subtotals.length], ["0.00", "0.00", "0.00", 0]);
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "33.33" });
  await quitFull(service, tenantId, processId);
  const paid = await service.getStatement(who, processId);
  assert.deepEqual([paid.total, paid.paidTotal, paid.balance], ["33.33", "33.33", "0.00"]);
});
