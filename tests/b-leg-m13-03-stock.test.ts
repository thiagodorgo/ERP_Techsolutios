// B-LEG-M13-03 F1 — Estoque em custódia com dias e saldo devedor (SERVIDOR). Testes em memória do plano §7
// com a Emenda C747 (F2 days pelo motor; F3 recorte estoque|fora_do_estoque; M5b). P-C747-01 = A
// (D-DONO-0712-LOTE-18H): o estoque com saldo segue a RBAC_MATRIX — tenant_admin/manager/finance/auditor;
// operator/inventory e demais 403. Só dado fictício.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

import { createApp } from "../src/app.js";
import { buildAccrualParams, summarizeAccrual, type AccrualSuspension } from "../src/modules/charging/charge.accrual.js";
import {
  parseStockCapDays,
  STOCK_CAP_DAYS_SETTING_KEY,
  STOCK_DAILY_CAP_DAYS_DEFAULT,
} from "../src/modules/charging/charge.stock.js";
import type { ProcessCharge } from "../src/modules/charging/charge.types.js";
import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import type { DailyCap, DailyModel } from "../src/modules/jurisdiction/jurisdiction.types.js";
import {
  getMemoryReportRepositoryForTests,
  ReportService,
  resetReportRuntimeForTests,
} from "../src/modules/reports/report.service.js";
import type { ReportActor, StockProcessSeed } from "../src/modules/reports/report.types.js";
import { parseStockReportFilters } from "../src/modules/reports/report.validators.js";

const TENANT_A = "0d130300-0000-4000-8000-0000000000a1";
const TENANT_B = "0d130300-0000-4000-8000-0000000000b1";
const USER_A = "0d130300-0000-4000-8000-0000000000u1";
const BRANCH_A = "0d130300-0000-4000-8000-0000000000f1";
const BRANCH_B = "0d130300-0000-4000-8000-0000000000f2";
const YARD_A = "0d130300-0000-4000-8000-0000000000y1";
const VT_A = "0d130300-0000-4000-8000-0000000000d1"; // hex válido: o validador UUID rejeita "v"
const VT_B = "0d130300-0000-4000-8000-0000000000d2";
const DAYS = 86_400_000;
// Instante FIXO dos testes de serviço: 03/11/2026 15:00Z (12:00 em America/Sao_Paulo; 10:00 em New York,
// depois da virada de DST de 01/11/2026).
const NOW = new Date("2026-11-03T15:00:00.000Z");

const actorA: ReportActor = {
  tenantId: TENANT_A,
  userId: USER_A,
  roles: ["manager"],
  permissions: ["reports:read", "reports:money:read"],
  explicitPermissions: true,
};

const filtersEstoque = { recorte: "estoque" } as const;
const filtersFora = { recorte: "fora_do_estoque" } as const;

// B-LEG-M03-04a (#787, na main): o ato de quitação no balcão passou a exigir corpo completo (conta + meio +
// valor + client_action_id). Mesmo helper de tests/charging-statement-balance.test.ts: quita INTEGRALMENTE o
// devido do processo com uma conta caixa criada na hora (memória).
async function quitFull(
  service: ReturnType<typeof createMemoryChargeService>,
  tenantId: string,
  processId: string,
  who: ChargeActorContext,
) {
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
  return service.settle(who, processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}
const page50 = { limit: 50, offset: 0 };

function stockProcess(processId: string, over: Partial<StockProcessSeed> = {}): StockProcessSeed {
  return {
    processId,
    status: "ACTIVE_CUSTODY",
    restricted: false,
    plate: `FIC${processId.slice(-4).toUpperCase()}`,
    brand: "Marca fictícia",
    model: "Modelo fictício",
    vehicleTypeId: null,
    vehicleTypeName: null,
    yardId: YARD_A,
    yardName: "Pátio fictício",
    branchId: BRANCH_A,
    branchName: "Filial fictícia",
    enteredAt: new Date(NOW.getTime() - 2 * DAYS),
    frozenAt: null,
    timezone: "America/Sao_Paulo",
    dailyModel: "CALENDAR" as DailyModel,
    dailyCap: "SIX_MONTHS" as DailyCap,
    dailyDateMidnightRule: false,
    dailyDateOvernightRule: false,
    dailyFreeAllowance: null,
    dailyItemCap: null,
    suspensions: [] as readonly AccrualSuspension[],
    ...over,
  };
}

function chargeLine(processId: string, id: string, over: Partial<ProcessCharge> = {}): ProcessCharge {
  return {
    id,
    tenantId: TENANT_A,
    processId,
    kind: "DAILY",
    quantity: "1.00",
    unitAmount: "10.00",
    totalAmount: "10.00",
    currency: "BRL",
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function dailies(processId: string, prefix: string, count: number, unit = "10.00"): ProcessCharge[] {
  return Array.from({ length: count }, (_, index) =>
    chargeLine(processId, `${prefix}-d${index + 1}`, {
      periodSeq: index + 1,
      unitAmount: unit,
      totalAmount: unit,
    }));
}

function seed(
  tenantId: string,
  processes: readonly StockProcessSeed[],
  charges: Record<string, readonly ProcessCharge[]> = {},
  capDays: string | null = null,
): void {
  const repository = getMemoryReportRepositoryForTests();
  repository.setStockProcesses(tenantId, processes);
  for (const [processId, lines] of Object.entries(charges)) repository.setStockCharges(tenantId, processId, lines);
  repository.setStockCapDays(tenantId, capDays);
}

function stockService(): ReportService {
  return new ReportService(getMemoryReportRepositoryForTests());
}

// Oráculo F2: os MESMOS buildAccrualParams/summarizeAccrual do motor, com asOf = min(now, frozen_at).
function expectedDays(seedRow: StockProcessSeed, now: Date = NOW): number {
  if (!seedRow.enteredAt) return 0;
  const asOf = seedRow.frozenAt && seedRow.frozenAt.getTime() < now.getTime() ? seedRow.frozenAt : now;
  return summarizeAccrual(buildAccrualParams({
    enteredAt: seedRow.enteredAt,
    timezone: seedRow.timezone,
    model: seedRow.dailyModel,
    cap: seedRow.dailyCap,
    suspensions: seedRow.suspensions,
    dailyDateMidnightRule: seedRow.dailyDateMidnightRule,
    dailyDateOvernightRule: seedRow.dailyDateOvernightRule,
    dailyFreeAllowance: seedRow.dailyFreeAllowance,
    dailyItemCap: seedRow.dailyItemCap,
  }, asOf)).nDue;
}

// ---------------------------------------------------------------------------
// T-paridade — mesmo conjunto do velho e mesmo total da coluna "Saldo até o teto" (fórmula do velho:
// Diária = valor × dias limitados a 180; Unitária = 1 × valor), MAIS a asserção POR VEÍCULO de `days`
// (Emenda C747 F2): 1 processo congelado e 1 atravessando virada de dia local com DST.
// ---------------------------------------------------------------------------
test("T-paridade — conjunto do velho, total 'Saldo até o teto' e days por veículo (congelado + DST)", async () => {
  resetReportRuntimeForTests();
  const p1 = stockProcess("0d130300-0000-4000-8000-000000000p01", {
    enteredAt: new Date("2026-11-01T15:00:00.000Z"), // 3 datas locais em SP: 01, 02, 03/11
  });
  const p2 = stockProcess("0d130300-0000-4000-8000-000000000p02", { restricted: true }); // THEFT/RENAJUD → fora
  const p3 = stockProcess("0d130300-0000-4000-8000-000000000p03", { status: "AUCTIONED" }); // leilão → fora
  const p4 = stockProcess("0d130300-0000-4000-8000-000000000p04", {
    enteredAt: new Date("2026-10-24T15:00:00.000Z"),
    frozenAt: new Date("2026-10-27T15:00:00.000Z"), // congelado: 4 datas locais (24..27/10)
  });
  const p5 = stockProcess("0d130300-0000-4000-8000-000000000p05", {
    timezone: "America/New_York",
    enteredAt: new Date("2026-10-30T22:00:00.000Z"), // 18:00 EDT de 30/10; NOW = 10:00 EST de 03/11
  }); // 5 datas locais atravessando a virada de DST de 01/11/2026: 30, 31/10, 01, 02, 03/11
  seed(TENANT_A, [p1, p2, p3, p4, p5], {
    [p1.processId]: [chargeLine(p1.processId, "p1-r", { kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00" }), ...dailies(p1.processId, "p1", 3)],
    [p2.processId]: [chargeLine(p2.processId, "p2-r", { kind: "REMOVAL", unitAmount: "999.00", totalAmount: "999.00" })],
    [p3.processId]: [chargeLine(p3.processId, "p3-r", { kind: "REMOVAL", unitAmount: "777.00", totalAmount: "777.00" })],
    [p4.processId]: dailies(p4.processId, "p4", 4),
    [p5.processId]: dailies(p5.processId, "p5", 5),
  });

  const result = await stockService().listStock(actorA, filtersEstoque, page50, NOW);

  // Conjunto do velho: só os 3 ativos sem furto/roubo/Renajud e fora de leilão, por entrada ASC.
  assert.deepEqual(result.items.map((item) => item.processId), [p4.processId, p5.processId, p1.processId]);
  assert.equal(result.total, 3);
  // Fórmula do velho: P4 = 10×4 = 40,00 · P5 = 10×5 = 50,00 · P1 = 150,00 + 10×3 = 180,00 → 270,00 (≤ 180 dias).
  assert.equal(result.totalCapped, "270.00");
  assert.equal(result.totalIntegral, "270.00");
  // Canários dos excluídos não entram no total.
  assert.ok(!result.totalCapped.includes("999") && !result.totalCapped.includes("777"));
  // Days POR VEÍCULO: literais do velho E oráculo do motor (F2) — congelado conta até frozen_at; DST não quebra.
  const byId = Object.fromEntries(result.items.map((item) => [item.processId, item]));
  assert.equal(byId[p4.processId]!.days, 4);
  assert.equal(byId[p5.processId]!.days, 5);
  assert.equal(byId[p1.processId]!.days, 3);
  for (const seedRow of [p4, p5, p1]) {
    assert.equal(byId[seedRow.processId]!.days, expectedDays(seedRow), `days de ${seedRow.processId} vem do motor`);
  }
  // Saldo por veículo (colunas lado a lado, decisão 5 = B).
  assert.equal(byId[p1.processId]!.integralDue, "180.00");
  assert.equal(byId[p1.processId]!.cappedDue, "180.00");
});

// ---------------------------------------------------------------------------
// T-dois — 2 veículos com saldos S1 e S2: a rota lista os 2 e totalCapped = S1+S2 (A3, PAR financeiro-025).
// ---------------------------------------------------------------------------
test("T-dois — dois veículos, total = S1+S2", async () => {
  resetReportRuntimeForTests();
  const v1 = stockProcess("0d130300-0000-4000-8000-000000000d01");
  const v2 = stockProcess("0d130300-0000-4000-8000-000000000d02");
  seed(TENANT_A, [v1, v2], {
    [v1.processId]: [chargeLine(v1.processId, "d1-r", { kind: "REMOVAL", unitAmount: "40.00", totalAmount: "40.00" })],
    [v2.processId]: [chargeLine(v2.processId, "d2-r", { kind: "REMOVAL", unitAmount: "60.50", totalAmount: "60.50" })],
  });
  const result = await stockService().listStock(actorA, filtersEstoque, page50, NOW);
  assert.deepEqual(result.items.map((item) => item.processId), [v1.processId, v2.processId]);
  assert.equal(result.total, 2);
  assert.equal(result.totalCapped, "100.50");
  assert.equal(result.totalIntegral, "100.50");
  assert.equal(result.items[0]!.cappedDue, "40.00");
  assert.equal(result.items[1]!.cappedDue, "60.50");
});

// ---------------------------------------------------------------------------
// T-cruzado — integralDue da rota é BYTE-IDÊNTICO ao balance do getStatement do mesmo processo (A4):
// o relatório usa a MESMA memória de cálculo da guia, nunca um segundo cálculo.
// ---------------------------------------------------------------------------
test("T-cruzado — integralDue == balance do getStatement no mesmo instante", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReportRuntimeForTests();
  const tenantId = TENANT_A;
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 3_600_000);
  const profileId = "0d130300-0000-4000-8000-000000000c0f";
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: "0d130300-0000-4000-8000-000000000c0e",
    profileId,
    originAuthority: "Autoridade fictícia",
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
  const chargeService = createMemoryChargeService();
  const who: ChargeActorContext = { tenantId, userId: USER_A, roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
  // Cenário do charging-statement-balance: pago 151,00; saldo 30,00 (40,00 em aberto − 10,00 de ajuste).
  const removal = await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId: who.tenantId,
    processId: process.id,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: "150.00",
    totalAmount: "150.00",
    currency: "BRL",
    actorId: who.userId,
    occurredAt: new Date(),
  });
  await chargeService.createManual(who, process.id, { kind: "ADDITIONAL", quantity: "2", unit_amount: "10.50" });
  await quitFull(chargeService, tenantId, process.id, who);
  await chargeService.createManual(who, process.id, { kind: "ADJUSTMENT", quantity: "1", unit_amount: "20.00", total_amount: "-20.00", adjustment_of_charge_id: removal.id });
  const open = await chargeService.createManual(who, process.id, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  await chargeService.createManual(who, process.id, { kind: "ADJUSTMENT", quantity: "1", unit_amount: "10.00", total_amount: "-10.00", adjustment_of_charge_id: open.id });

  const statement = await chargeService.getStatement(who, process.id);
  const lines = await chargeService.list(who, process.id);
  seed(tenantId, [stockProcess(process.id, {
    enteredAt: t0,
    dailyModel: "ROLLING_24H" as DailyModel,
    dailyCap: "SIX_MONTHS" as DailyCap,
  })], { [process.id]: [...lines] });

  const result = await stockService().listStock({ ...actorA, tenantId }, filtersEstoque, page50);
  assert.equal(result.total, 1);
  assert.equal(result.items[0]!.integralDue, statement.balance, "byte-idêntico ao balance da guia");
  assert.equal(result.items[0]!.integralDue, "30.00");
  assert.equal(result.totalIntegral, "30.00");
});

// ---------------------------------------------------------------------------
// T-teto — teto ausente ⇒ 180; teto=1 afeta SÓ a coluna "até o teto"; o teto NÃO clampa integralDue
// (M4/M9); teto corrompido ⇒ 180 (A5). Chave e padrão do parâmetro travados.
// ---------------------------------------------------------------------------
test("T-teto — padrão 180, configurável por organização, só a coluna 'até o teto' muda", async () => {
  assert.equal(STOCK_CAP_DAYS_SETTING_KEY, "reports.stock_valuation_daily_cap_days");
  assert.equal(STOCK_DAILY_CAP_DAYS_DEFAULT, 180);
  assert.equal(parseStockCapDays(null), 180);
  assert.equal(parseStockCapDays(undefined), 180);
  assert.equal(parseStockCapDays("45"), 45);
  assert.equal(parseStockCapDays("abc"), 180);
  assert.equal(parseStockCapDays("0"), 180);
  assert.equal(parseStockCapDays("-3"), 180);
  assert.equal(parseStockCapDays("1.5"), 180);

  const p = stockProcess("0d130300-0000-4000-8000-000000000701");
  const lines = [
    chargeLine(p.processId, "t-r", { kind: "REMOVAL", unitAmount: "100.00", totalAmount: "100.00" }),
    ...dailies(p.processId, "t", 3),
  ];

  resetReportRuntimeForTests();
  seed(TENANT_A, [p], { [p.processId]: lines }, null);
  const semTeto = await stockService().listStock(actorA, filtersEstoque, page50, NOW);
  assert.equal(semTeto.items[0]!.integralDue, "130.00");
  assert.equal(semTeto.items[0]!.cappedDue, "130.00", "teto padrão 180 não corta 3 diárias");

  resetReportRuntimeForTests();
  seed(TENANT_A, [p], { [p.processId]: lines }, "1");
  const teto1 = await stockService().listStock(actorA, filtersEstoque, page50, NOW);
  assert.equal(teto1.items[0]!.cappedDue, "110.00", "teto 1: remoção 100 + 1 diária 10");
  assert.equal(teto1.items[0]!.integralDue, "130.00", "o teto NÃO clampa o saldo integral (M9)");
  assert.equal(teto1.totalCapped, "110.00");
  assert.equal(teto1.totalIntegral, "130.00");

  resetReportRuntimeForTests();
  seed(TENANT_A, [p], { [p.processId]: lines }, "abc");
  const tetoCorrompido = await stockService().listStock(actorA, filtersEstoque, page50, NOW);
  assert.equal(tetoCorrompido.items[0]!.cappedDue, "130.00", "teto corrompido ⇒ 180 (A5)");
});

// ---------------------------------------------------------------------------
// T-recorte — THEFT/RENAJUD ativa e status de leilão não entram em recorte=estoque; vêm em
// recorte=fora_do_estoque com hasActiveExclusion=true, days presente e SEM saldos (campos omitidos);
// totais não mudam pela visão (Emenda C747 F3; M5/M5b).
// ---------------------------------------------------------------------------
test("T-recorte — recorte visível estoque × fora_do_estoque", async () => {
  const ok = stockProcess("0d130300-0000-4000-8000-000000000e01");
  const theft = stockProcess("0d130300-0000-4000-8000-000000000e02", { restricted: true, enteredAt: new Date("2026-10-30T15:00:00.000Z") });
  const auction = stockProcess("0d130300-0000-4000-8000-000000000e03", { status: "AUCTION_ELIGIBLE", enteredAt: new Date("2026-10-31T15:00:00.000Z") });
  const charges = {
    [ok.processId]: [chargeLine(ok.processId, "e-r", { kind: "REMOVAL", unitAmount: "55.00", totalAmount: "55.00" })],
    [theft.processId]: [chargeLine(theft.processId, "e-t", { kind: "REMOVAL", unitAmount: "999.00", totalAmount: "999.00" })],
    [auction.processId]: [chargeLine(auction.processId, "e-a", { kind: "REMOVAL", unitAmount: "777.00", totalAmount: "777.00" })],
  };

  // Totais do estoque NÃO mudam pela presença dos excluídos (com/sem excluídos).
  resetReportRuntimeForTests();
  seed(TENANT_A, [ok], charges);
  const semExcluidos = await stockService().listStock(actorA, filtersEstoque, page50, NOW);
  resetReportRuntimeForTests();
  seed(TENANT_A, [ok, theft, auction], charges);
  const comExcluidos = await stockService().listStock(actorA, filtersEstoque, page50, NOW);
  assert.deepEqual(comExcluidos.items.map((item) => item.processId), [ok.processId]);
  assert.equal(comExcluidos.totalIntegral, semExcluidos.totalIntegral);
  assert.equal(comExcluidos.totalCapped, semExcluidos.totalCapped);
  assert.equal(comExcluidos.totalIntegral, "55.00");
  assert.equal(comExcluidos.items[0]!.hasActiveExclusion, false);

  // Visão fora_do_estoque: os EXCLUÍDOS, com days, SEM saldos, e totais zerados (F3 literal).
  const fora = await stockService().listStock(actorA, filtersFora, page50, NOW);
  assert.deepEqual(fora.items.map((item) => item.processId), [theft.processId, auction.processId]);
  assert.equal(fora.total, 0);
  assert.equal(fora.totalIntegral, "0.00");
  assert.equal(fora.totalCapped, "0.00");
  for (const item of fora.items) {
    assert.equal(item.hasActiveExclusion, true);
    assert.equal(item.days, expectedDays(item.processId === theft.processId ? theft : auction));
    assert.ok(!("integralDue" in item), "saldo omitido fora da valorização");
    assert.ok(!("cappedDue" in item), "saldo omitido fora da valorização");
  }
});

// ---------------------------------------------------------------------------
// T-guard — sem reports:money:read a rota real devolve 403; com as duas, 200 (A7). P-C747-01 = A:
// operator/inventory mantêm 403 (catálogo e rota).
// ---------------------------------------------------------------------------
test("T-guard — rota exige reports:read + reports:money:read; option A do dono travada", async () => {
  // Catálogo (P-C747-01 = A, D-DONO-0712-LOTE-18H): dinheiro só nos 4 papéis da RBAC_MATRIX.
  for (const role of ["tenant_admin", "manager", "finance", "auditor"] as const) {
    assert.ok(ROLE_PERMISSIONS[role].includes("reports:money:read"), `${role} vê estoque com saldo`);
  }
  for (const role of ["operator", "inventory", "technician", "field_dispatcher", "support"] as const) {
    const granted: readonly string[] = ROLE_PERMISSIONS[role];
    assert.ok(!granted.includes("reports:money:read"), `${role} segue sem reports:money:read`);
  }

  resetReportRuntimeForTests();
  seed(TENANT_A, [stockProcess("0d130300-0000-4000-8000-000000000a01")]);
  await withServer(async (base) => {
    const url = `${base}/api/v1/reports/stock`;
    // Role operator SEM x-permissions: permissões vêm do catálogo → 403 (leitura de trabalho segue no dossiê).
    const operator = await fetch(url, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "operator" } });
    assert.equal(operator.status, 403);
    // manager só com reports:read → 403.
    const semMoney = await fetch(url, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read" } });
    assert.equal(semMoney.status, 403);
    const corpo403 = await semMoney.json() as { error: { reason: string } };
    assert.equal(corpo403.error.reason, "permission_required");
    // Com as duas → 200.
    const permitido = await fetch(url, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read,reports:money:read" } });
    assert.equal(permitido.status, 200);
  });
});

// ---------------------------------------------------------------------------
// T-isol — tenant B nunca aparece para o ator A (inclusive com tenant_id forjado na query); escopo por
// filial/pátio do ator aplicado no SERVIDOR; sem listas e não-organizationWide ⇒ conjunto vazio (A6).
// ---------------------------------------------------------------------------
test("T-isol — organizações não se cruzam e escopo do ator vale no servidor", async () => {
  resetReportRuntimeForTests();
  const a = stockProcess("0d130300-0000-4000-8000-000000000b01");
  const b = stockProcess("0d130300-0000-4000-8000-000000000b02", { plate: "BSENTINEL" });
  seed(TENANT_A, [a]);
  seed(TENANT_B, [b]);
  const isolado = await stockService().listStock(actorA, filtersEstoque, page50, NOW);
  assert.deepEqual(isolado.items.map((item) => item.processId), [a.processId]);

  await withServer(async (base) => {
    const forjado = await fetch(`${base}/api/v1/reports/stock?tenant_id=${TENANT_B}`, {
      headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read,reports:money:read" },
    });
    assert.equal(forjado.status, 200);
    const corpo = await forjado.json() as { data: { items: { processId: string; plate: string | null }[] } };
    assert.deepEqual(corpo.data.items.map((item) => item.processId), [a.processId]);
    assert.ok(!JSON.stringify(corpo).includes("BSENTINEL"));
    assert.ok(!JSON.stringify(corpo).includes(TENANT_B));
  });

  // Escopo por filial: só a filial concedida; por pátio: só o pátio concedido; sem concessões: vazio.
  const emDuasFiliais = [
    stockProcess("0d130300-0000-4000-8000-000000000b11", { branchId: BRANCH_A }),
    stockProcess("0d130300-0000-4000-8000-000000000b12", { branchId: BRANCH_B }),
  ];
  resetReportRuntimeForTests();
  seed(TENANT_A, emDuasFiliais);
  const porFilial = new ReportService(getMemoryReportRepositoryForTests(), {
    async listByUserForTenant() { return [{ scope_type: "BRANCH", branch_id: BRANCH_A }]; },
  });
  const soFilialA = await porFilial.listStock(actorA, filtersEstoque, page50, NOW);
  assert.deepEqual(soFilialA.items.map((item) => item.processId), [emDuasFiliais[0]!.processId]);
  assert.deepEqual(getMemoryReportRepositoryForTests().lastStockQuery?.allowedBranchIds, [BRANCH_A]);

  const porPatio = new ReportService(getMemoryReportRepositoryForTests(), {
    async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: YARD_A }]; },
  });
  const soPatio = await porPatio.listStock(actorA, filtersEstoque, page50, NOW);
  assert.equal(soPatio.total, 2, "ambos os processos estão no pátio concedido");

  const semEscopo = new ReportService(getMemoryReportRepositoryForTests(), {
    async listByUserForTenant() { return []; },
  });
  const vazio = await semEscopo.listStock(actorA, filtersEstoque, page50, NOW);
  assert.equal(vazio.total, 0, "fail-closed: ator sem escopo não vê conjunto nenhum");
  assert.equal(vazio.totalIntegral, "0.00");
});

// ---------------------------------------------------------------------------
// T-allowlist — o JSON devolvido não contém tenant_id, unit_amount, tarifa, storage key, token nem
// caso judicial (A8); as chaves do item são exatamente as do contrato §3.3.
// ---------------------------------------------------------------------------
test("T-allowlist — DTO só com os campos do contrato", async () => {
  resetReportRuntimeForTests();
  const p = stockProcess("0d130300-0000-4000-8000-000000000c11");
  seed(TENANT_A, [p], {
    [p.processId]: [chargeLine(p.processId, "al-r", {
      kind: "REMOVAL",
      unitAmount: "777.55",
      totalAmount: "55.00",
      description: "storage key SECRET-STORAGE-DO-NOT-LEAK",
      tariffId: "0d130300-0000-4000-8000-0000000fade1",
    })],
  });
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/v1/reports/stock`, {
      headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read,reports:money:read" },
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { data: { items: Record<string, unknown>[]; total: number; totalIntegral: string; totalCapped: string; limit: number; offset: number; currency: string } };
    const bruto = JSON.stringify(body);
    for (const proibido of ["tenant_id", "tenantId", TENANT_A, "unit_amount", "unitAmount", "777.55", "tariff", "tariffId", "storage", "SECRET-STORAGE-DO-NOT-LEAK", "token", "case_number", "caseNumber", "periodSeq", "period_seq", "settled"]) {
      assert.ok(!bruto.includes(proibido), `allowlist: ${proibido} não pode aparecer`);
    }
    assert.deepEqual(Object.keys(body.data).sort(), ["aging", "capDays", "currency", "items", "limit", "offset", "over30", "over90", "total", "totalCapped", "totalIntegral"]);
    assert.deepEqual(Object.keys(body.data.items[0]!).sort(), [
      "branchId", "branchName", "brand", "cappedDue", "days", "enteredAt", "hasActiveExclusion",
      "integralDue", "model", "plate", "processId", "vehicleTypeId", "vehicleTypeName", "yardId", "yardName",
    ]);
  });
});

// ---------------------------------------------------------------------------
// T-contrato — parses/validators: recorte desconhecido ⇒ 400; vehicle_type_id inválido ⇒ 400;
// limit/offset fora do domínio ⇒ 400; filtro sem resultado ⇒ 200 com lista vazia e totais "0.00".
// ---------------------------------------------------------------------------
test("T-contrato — filtros, paginação e resposta vazia", () => {
  assert.deepEqual(parseStockReportFilters({}), { recorte: "estoque" });
  assert.deepEqual(parseStockReportFilters({ recorte: "fora_do_estoque" }), { recorte: "fora_do_estoque" });
  assert.deepEqual(parseStockReportFilters({ vehicle_type_id: VT_A }), { recorte: "estoque", vehicleTypeId: VT_A });
  assert.throws(() => parseStockReportFilters({ recorte: "dentro_do_estoque" }), /inválidos/i);
  assert.throws(() => parseStockReportFilters({ vehicle_type_id: "abc" }), /inválidos/i);
});

test("T-contrato — rota: 400 do domínio e 200 vazio com totais zerados", async () => {
  resetReportRuntimeForTests();
  seed(TENANT_A, [stockProcess("0d130300-0000-4000-8000-000000000f01", { vehicleTypeId: VT_A, vehicleTypeName: "Tipo A" })]);
  await withServer(async (base) => {
    const headers = { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read,reports:money:read" };
    for (const query of ["recorte=xyz", "vehicle_type_id=abc", "limit=0", "limit=201", "offset=-1", "offset=1000001"]) {
      const response = await fetch(`${base}/api/v1/reports/stock?${query}`, { headers });
      assert.equal(response.status, 400, `${query} ⇒ 400`);
      const corpo = await response.json() as { error: { code: string } };
      assert.equal(corpo.error.code, "REPORT_INVALID_REQUEST");
    }
    const vazio = await fetch(`${base}/api/v1/reports/stock?vehicle_type_id=${VT_B}`, { headers });
    assert.equal(vazio.status, 200);
    const corpo = await vazio.json() as { data: { items: unknown[]; total: number; totalIntegral: string; totalCapped: string; currency: string } };
    assert.deepEqual(corpo.data.items, []);
    assert.equal(corpo.data.total, 0);
    assert.equal(corpo.data.totalIntegral, "0.00");
    assert.equal(corpo.data.totalCapped, "0.00");
    assert.equal(corpo.data.currency, "BRL");
    const comTipo = await fetch(`${base}/api/v1/reports/stock?vehicle_type_id=${VT_A}`, { headers });
    const corpoTipo = await comTipo.json() as { data: { items: { vehicleTypeId: string | null; vehicleTypeName: string | null }[] } };
    assert.equal(corpoTipo.data.items.length, 1);
    assert.equal(corpoTipo.data.items[0]!.vehicleTypeName, "Tipo A");
  });
});

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await run(base);
  } finally {
    await close(server);
  }
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
