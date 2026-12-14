// B-LEG-M13-03 F1b (P-EM1249-01, opção A) — complemento de SERVIDOR do estoque em custódia: filtros
// (dias, pátio, placa) e ordenação ANTES da página; agregados (faixas 30+/90+ e histograma de
// permanência) e totais sobre o conjunto FILTRADO inteiro; capDays no envelope. Errata topo-sol-2003:
// recorte fora_do_estoque zera tudo, order é enum fechado, bordas 0/30/90 fixas. Só dado fictício.
import assert from "node:assert/strict";
import test from "node:test";

import { parseStockCapDays } from "../src/modules/charging/charge.stock.js";
import type { ProcessCharge } from "../src/modules/charging/charge.types.js";
import type { AccrualSuspension } from "../src/modules/charging/charge.accrual.js";
import type { DailyCap, DailyModel } from "../src/modules/jurisdiction/jurisdiction.types.js";
import {
  buildStockAggregates,
  getMemoryReportRepositoryForTests,
  ReportService,
  resetReportRuntimeForTests,
  type StockEntry,
} from "../src/modules/reports/report.service.js";
import { ReportError, type ReportActor, type StockProcessRow, type StockProcessSeed } from "../src/modules/reports/report.types.js";
import { parseStockReportFilters } from "../src/modules/reports/report.validators.js";

const TENANT_A = "0d130300-0000-4000-8000-0000000000a1";
const USER_A = "0d130300-0000-4000-8000-0000000000e1";
const BRANCH_A = "0d130300-0000-4000-8000-0000000000f1";
const BRANCH_B = "0d130300-0000-4000-8000-0000000000f2";
const YARD_A = "0d130300-0000-4000-8000-0000000000a9";
const YARD_B = "0d130300-0000-4000-8000-0000000000b9";
const DAYS = 86_400_000;
const NOW = new Date("2026-11-03T15:00:00.000Z");
const page50 = { limit: 50, offset: 0 };

const actorA: ReportActor = { tenantId: TENANT_A, userId: USER_A, roles: ["manager"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };

// Entrada às 12:00 local de SP, `days - 1` dias antes de NOW ⇒ o motor (CALENDAR, sem teto) conta `days` datas.
function proc(id: string, days: number, over: Partial<StockProcessSeed> = {}): StockProcessSeed {
  return {
    processId: `0d130300-0000-4000-8000-0000000f${id}`,
    status: "ACTIVE_CUSTODY",
    restricted: false,
    plate: `FIC${id}9A`,
    brand: "Marca fictícia",
    model: "Modelo fictício",
    vehicleTypeId: null,
    vehicleTypeName: null,
    yardId: YARD_A,
    yardName: "Pátio fictício A",
    branchId: BRANCH_A,
    branchName: "Filial fictícia A",
    enteredAt: new Date(NOW.getTime() - (days - 1) * DAYS),
    frozenAt: null,
    timezone: "America/Sao_Paulo",
    dailyModel: "CALENDAR" as DailyModel,
    dailyCap: "UNLIMITED" as DailyCap,
    dailyDateMidnightRule: false,
    dailyDateOvernightRule: false,
    dailyFreeAllowance: null,
    dailyItemCap: null,
    suspensions: [] as readonly AccrualSuspension[],
    ...over,
  };
}

function removal(processId: string, amount: string): ProcessCharge {
  return { id: `${processId}-r`, tenantId: TENANT_A, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: amount, totalAmount: amount, currency: "BRL", createdAt: NOW, updatedAt: NOW };
}

function seed(processes: readonly StockProcessSeed[], saldo: Record<string, string>, capDays: string | null = null): void {
  const repository = getMemoryReportRepositoryForTests();
  repository.setStockProcesses(TENANT_A, processes);
  for (const p of processes) if (saldo[p.processId]) repository.setStockCharges(TENANT_A, p.processId, [removal(p.processId, saldo[p.processId]!)]);
  repository.setStockCapDays(TENANT_A, capDays);
}

const service = (): ReportService => new ReportService(getMemoryReportRepositoryForTests());

// Conjunto base: dias 5 · 40 · 95 · 200 · 400, saldos 10 · 20 · 40 · 80 · 160.
function baseSet() {
  const set = [proc("01", 5), proc("02", 40), proc("03", 95), proc("04", 200), proc("05", 400)];
  const saldo = { [set[0]!.processId]: "10.00", [set[1]!.processId]: "20.00", [set[2]!.processId]: "40.00", [set[3]!.processId]: "80.00", [set[4]!.processId]: "160.00" };
  return { set, saldo };
}

test("T-F1b-01 — faixas 30+/90+ e histograma saem do conjunto filtrado INTEIRO, não da página", async () => {
  resetReportRuntimeForTests();
  const { set, saldo } = baseSet();
  seed(set, saldo);
  const pequena = await service().listStock(actorA, { recorte: "estoque" }, { limit: 2, offset: 0 }, NOW);
  const grande = await service().listStock(actorA, { recorte: "estoque" }, page50, NOW);
  assert.equal(pequena.items.length, 2);
  assert.deepEqual(pequena.aging, grande.aging, "histograma independe da página");
  assert.deepEqual(pequena.over30, grande.over30);
  assert.deepEqual(pequena.over90, grande.over90);
  assert.deepEqual(grande.over30, { count: 4, integralDue: "300.00" }); // 40·95·200·400 dias
  assert.deepEqual(grande.over90, { count: 3, integralDue: "280.00" }); // 95·200·400 dias
  assert.deepEqual(grande.aging.map((bin) => [bin.key, bin.count, bin.integralDue]), [
    ["1-7", 1, "10.00"], ["8-30", 0, "0.00"], ["31-90", 1, "20.00"], ["91-180", 1, "40.00"], ["181-365", 1, "80.00"], ["366+", 1, "160.00"],
  ]);
  assert.equal(grande.totalIntegral, "310.00");
});

test("T-F1b-02 — days_min/days_max/plate filtram ANTES da página; total e totais refletem o filtrado", async () => {
  resetReportRuntimeForTests();
  const { set, saldo } = baseSet();
  seed(set, saldo);
  const faixa = await service().listStock(actorA, { recorte: "estoque", daysMin: 31, daysMax: 200 }, { limit: 1, offset: 1 }, NOW);
  assert.equal(faixa.total, 3, "40·95·200 dias");
  assert.deepEqual(faixa.items.map((item) => item.processId), [set[2]!.processId], "segunda linha do conjunto FILTRADO");
  assert.equal(faixa.totalIntegral, "140.00");
  assert.equal(faixa.totalCapped, "140.00");
  assert.deepEqual(faixa.over30, { count: 3, integralDue: "140.00" });

  const porPlaca = await service().listStock(actorA, { recorte: "estoque", plate: "FIC049" }, page50, NOW);
  assert.deepEqual(porPlaca.items.map((item) => item.processId), [set[3]!.processId]);
  assert.equal(porPlaca.total, 1);
  assert.equal(porPlaca.totalIntegral, "80.00");

  const semFiltro = await service().listStock(actorA, { recorte: "estoque" }, page50, NOW);
  assert.equal(semFiltro.total, 5);
  assert.equal(semFiltro.totalIntegral, "310.00", "sem filtro bate com a F1");

  assert.throws(() => parseStockReportFilters({ days_min: "50", days_max: "10" }), (e) => e instanceof ReportError && e.statusCode === 400);
  assert.throws(() => parseStockReportFilters({ days_min: "-1" }), (e) => e instanceof ReportError && e.statusCode === 400);
  assert.throws(() => parseStockReportFilters({ plate: "!!!" }), (e) => e instanceof ReportError && e.statusCode === 400);
  assert.equal(parseStockReportFilters({ plate: "fic-04 9a" }).plate, "FIC049A");
});

test("T-F1b-03 — histograma soma o conjunto filtrado (todas as faixas fecham com o total)", async () => {
  resetReportRuntimeForTests();
  const { set, saldo } = baseSet();
  seed(set, saldo);
  const filtrado = await service().listStock(actorA, { recorte: "estoque", daysMin: 8 }, { limit: 1, offset: 0 }, NOW);
  assert.equal(filtrado.total, 4);
  assert.equal(filtrado.aging.reduce((soma, bin) => soma + bin.count, 0), filtrado.total, "faixas fecham com o total filtrado");
  assert.deepEqual(filtrado.aging.map((bin) => bin.count), [0, 0, 1, 1, 1, 1]);
  assert.deepEqual(filtrado.aging.map((bin) => bin.key), ["1-7", "8-30", "31-90", "91-180", "181-365", "366+"]);
});

test("T-F1b-05 — capDays inteiro no envelope = parseStockCapDays do setting", async () => {
  resetReportRuntimeForTests();
  const { set, saldo } = baseSet();
  for (const setting of [null, "90", "abc", "365"]) {
    seed(set, saldo, setting);
    const result = await service().listStock(actorA, { recorte: "estoque" }, page50, NOW);
    assert.equal(result.capDays, parseStockCapDays(setting));
    assert.equal(typeof result.capDays, "number");
  }
  seed(set, saldo, "90");
  assert.equal((await service().listStock(actorA, { recorte: "estoque" }, page50, NOW)).capDays, 90);
});

test("T-F1b-06 — yard_id aplicado sobre o conjunto autorizado: filial concedida filtra o pátio dela; alheio e inexistente são indistinguíveis", async () => {
  resetReportRuntimeForTests();
  const doA = proc("11", 10);
  const doB = proc("12", 20, { yardId: YARD_B, yardName: "Pátio fictício B", branchId: BRANCH_B, branchName: "Filial fictícia B" });
  seed([doA, doB], { [doA.processId]: "10.00", [doB.processId]: "20.00" });
  const soFilialA = new ReportService(getMemoryReportRepositoryForTests(), { async listByUserForTenant() { return [{ scope_type: "BRANCH", branch_id: BRANCH_A }]; } });
  const proprio = await soFilialA.listStock(actorA, { recorte: "estoque", yardId: YARD_A }, page50, NOW);
  assert.deepEqual(proprio.items.map((item) => item.processId), [doA.processId], "grant só de filial filtra o pátio da própria filial");
  const alheio = await soFilialA.listStock(actorA, { recorte: "estoque", yardId: YARD_B }, page50, NOW);
  const inexistente = await soFilialA.listStock(actorA, { recorte: "estoque", yardId: "0d130300-0000-4000-8000-0000000000c9" }, page50, NOW);
  assert.deepEqual(alheio, inexistente, "pátio alheio e pátio inexistente têm resposta idêntica");
  assert.equal(alheio.total, 0);
  assert.equal(alheio.totalIntegral, "0.00");
  assert.ok(!JSON.stringify(alheio).includes(doB.processId));
  // fail-closed: sem concessões nada passa, nem com yard_id.
  const semEscopo = new ReportService(getMemoryReportRepositoryForTests(), { async listByUserForTenant() { return []; } });
  assert.equal((await semEscopo.listStock(actorA, { recorte: "estoque", yardId: YARD_A }, page50, NOW)).total, 0);
});

test("T-F1b-07 — fora_do_estoque com filtro e página: itens sem saldo, total 0, totais 0.00, agregados zerados", async () => {
  resetReportRuntimeForTests();
  const { set, saldo } = baseSet();
  const fora = [proc("21", 50, { restricted: true }), proc("22", 120, { status: "AUCTIONED" })];
  seed([...set, ...fora], { ...saldo, [fora[0]!.processId]: "999.00", [fora[1]!.processId]: "777.00" });
  const result = await service().listStock(actorA, { recorte: "fora_do_estoque", daysMin: 31, plate: "FIC" }, page50, NOW);
  assert.deepEqual(result.items.map((item) => item.processId), [fora[1]!.processId, fora[0]!.processId], "entered ASC: o de 120 dias entrou antes");
  assert.equal(result.items.length, 2);
  for (const item of result.items) assert.ok(!("integralDue" in item) && !("cappedDue" in item));
  assert.equal(result.total, 0);
  assert.equal(result.totalIntegral, "0.00");
  assert.equal(result.totalCapped, "0.00");
  assert.ok(result.aging.every((bin) => bin.count === 0 && bin.integralDue === "0.00"));
  assert.deepEqual(result.over30, { count: 0, integralDue: "0.00" });
  assert.deepEqual(result.over90, { count: 0, integralDue: "0.00" });
  assert.ok(!JSON.stringify(result).includes("999") && !JSON.stringify(result).includes("777"));
});

test("T-F1b-08 — order fechado: ordena antes de paginar, desempata por processId, desconhecido dá 400, padrão = F1", async () => {
  resetReportRuntimeForTests();
  const igualA = proc("32", 30, { enteredAt: new Date(NOW.getTime() - 29 * DAYS) });
  const igualB = proc("31", 30, { enteredAt: new Date(NOW.getTime() - 29 * DAYS) });
  const velho = proc("33", 300);
  const novo = proc("34", 3);
  seed([igualA, igualB, velho, novo], { [velho.processId]: "5.00", [novo.processId]: "50.00", [igualA.processId]: "1.00", [igualB.processId]: "1.00" });
  const ids = async (order: string, offset = 0, limit = 50) => (await service().listStock(actorA, { recorte: "estoque", order: order as never }, { limit, offset }, NOW)).items.map((item) => item.processId);
  assert.deepEqual(await ids("days_desc"), [velho, igualB, igualA, novo].map((p) => p.processId), "desempate por processId ASC");
  assert.deepEqual(await ids("days_desc", 1, 2), [igualB, igualA].map((p) => p.processId), "ordena ANTES de fatiar a página");
  assert.deepEqual(await ids("days_asc", 0, 2), [novo, igualB].map((p) => p.processId), "primeira página da ordem days_asc (não da ordem de entrada)");
  assert.deepEqual(await ids("days_asc"), [novo, igualB, igualA, velho].map((p) => p.processId));
  assert.deepEqual(await ids("integral_due_desc"), [novo, velho, igualB, igualA].map((p) => p.processId));
  assert.deepEqual(await ids("plate_asc"), [...[igualA, igualB, velho, novo]].sort((a, b) => (a.plate! < b.plate! ? -1 : 1)).map((p) => p.processId));
  const padrao = await service().listStock(actorA, { recorte: "estoque" }, page50, NOW);
  assert.deepEqual(padrao.items.map((item) => item.processId), [velho, igualB, igualA, novo].map((p) => p.processId), "padrão = enteredAt ASC, processId ASC (F1)");
  assert.deepEqual(parseStockReportFilters({}), { recorte: "estoque" }, "sem parâmetro novo, o parser devolve exatamente o da F1");
  assert.throws(() => parseStockReportFilters({ order: "preco_desc" }), (e) => e instanceof ReportError && e.statusCode === 400 && e.reason === "order_invalid");
  assert.throws(() => parseStockReportFilters({ order: ["days_asc"] }), (e) => e instanceof ReportError && e.statusCode === 400);
});

test("T-F1b-09 — bordas 0/30/90 dias: faixas exatas e 90+ também pertence a 30+", async () => {
  // Pelo motor (service): 30 e 90 dias exatos.
  resetReportRuntimeForTests();
  const p29 = proc("41", 29); const p30 = proc("42", 30); const p89 = proc("43", 89); const p90 = proc("44", 90);
  seed([p29, p30, p89, p90], { [p29.processId]: "1.00", [p30.processId]: "2.00", [p89.processId]: "4.00", [p90.processId]: "8.00" });
  const r = await service().listStock(actorA, { recorte: "estoque" }, page50, NOW);
  assert.deepEqual(r.items.map((item) => item.days).sort((a, b) => a - b), [29, 30, 89, 90]);
  assert.deepEqual(r.over30, { count: 3, integralDue: "14.00" }, "30 dias entra em 30+ (>=30); 29 não");
  assert.deepEqual(r.over90, { count: 1, integralDue: "8.00" }, "90 dias entra em 90+ (>=90); 89 não");
  assert.ok(r.over30.count >= r.over90.count, "90+ é subconjunto de 30+");
  assert.deepEqual(r.aging.map((bin) => bin.count), [0, 2, 2, 0, 0, 0], "29·30 em 8-30; 89·90 em 31-90");
  // Pelas funções puras: limites de cada faixa, inclusive 0 dia (não some do histograma).
  const row = (days: number): StockEntry => ({ row: {} as StockProcessRow, days, integralCents: 100, cappedCents: 100 });
  const cases: Array<[number, string]> = [[0, "1-7"], [1, "1-7"], [7, "1-7"], [8, "8-30"], [30, "8-30"], [31, "31-90"], [90, "31-90"], [91, "91-180"], [180, "91-180"], [181, "181-365"], [365, "181-365"], [366, "366+"], [5000, "366+"]];
  for (const [days, key] of cases) {
    const agg = buildStockAggregates([row(days)], false, 180);
    assert.deepEqual(agg.aging.filter((bin) => bin.count === 1).map((bin) => bin.key), [key], `${days} dias ⇒ ${key}`);
  }
  assert.equal(buildStockAggregates([row(30)], false, 180).over30.count, 1);
  assert.equal(buildStockAggregates([row(29)], false, 180).over30.count, 0);
  assert.equal(buildStockAggregates([row(90)], false, 180).over90.count, 1);
  assert.equal(buildStockAggregates([row(89)], false, 180).over90.count, 0);
});
