// B-LEG-M13-06 (fatia 06a) — estatísticas por período do painel de pátios: caminho de MEMÓRIA
// (CORE_SAAS_PERSISTENCE=memory). Cobre T-01, T-02, T-03, T-04, T-05, T-06 (lado memória), T-07 (lado rota: 403),
// T-08, T-10, T-11, T-19, T-22 (lado memória), T-27 e T-30 do plano (Emendas 2/3; D-DONO-0612-M13-06). Os
// predicados que só o Postgres prova (Q1 nos três tipos, união financiamento ∪ débito, RLS, isolamento com papel
// NOSUPERUSER NOBYPASSRLS) e as rotas reais de T-06/T-21/T-23 vivem em tests/patios-dashboard-statistics-db.test.ts.
//
// Contrato testado (Emenda 3 §E3.1/§E3.2):
//   - janela meio-aberta [startDate 00:00, endDate+1d 00:00) em UTC; corte = min(endExclusive, now);
//   - restrição ativa no corte: valid_from < corte E (valid_to nulo OU valid_to >= corte) — vigência meio-aberta;
//   - Pendências Financeiras = FINANCING ativa no corte ∪ débito em aberto no corte, contado UMA vez;
//   - percentual = quantidade*100/apreendidos com 2 casas; base zero = null (a UI mostra "—", nunca "0.00");
//   - lista analítica = coorte (processos ENTRADOS no período); exportação = as 10 colunas do velho, sem processId.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { beforeEach } from "node:test";

import { createApp } from "../src/app.js";
import { deriveBusinessDate, parseBusinessDate } from "../src/config/business-time.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess, LegalRestrictionType } from "../src/modules/impound/impound.types.js";
import { parsePatiosStatisticsQuery } from "../src/modules/patios-dashboard/patios-dashboard.controller.js";
import { buildPatiosStatisticsExport } from "../src/modules/patios-dashboard/patios-dashboard.export.js";
import {
  createMemoryPatiosDashboardService,
  getMemoryPatiosDashboardRepositoryForTests,
  PatiosDashboardService,
} from "../src/modules/patios-dashboard/patios-dashboard.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import {
  PatiosDashboardError,
  type PatiosDashboardActorContext,
  type PatiosDashboardPeriodInput,
  type PatiosStatistics,
  type StatisticIndicatorKey,
  type StatisticRow,
} from "../src/modules/patios-dashboard/patios-dashboard.types.js";

// Uma referência por cenário: a semente e a consulta não podem mudar de dia após um await.
beforeEach((t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
});

const USER_A = "33333333-3333-4333-8333-333333333333";
const NOV: PatiosDashboardPeriodInput = { startDate: "2026-11-01", endDate: "2026-11-30" };
const ROUTE = "/api/v1/patios/dashboard/summary";
const CSV_HEADERS = "Placa;Entrada;Saída;Débitos;Bloqueio;Qnt.Autos;Furto/Roubo;Situação;Tipo Veículo;Motivo da Remoção";

// Relógio levemente à frente para os testes de "período = hoje": na memória, encargos e restrições nascem com
// created_at = now real; o corte precisa estar DEPOIS deles para que "criado antes do corte" seja determinístico
// (sem sleep/retry — a injeção de now é o mecanismo padrão da casa).
function nowPlus(seconds = 5): Date {
  return new Date(Date.now() + seconds * 1000);
}

function todayPeriod(now: Date = new Date()): PatiosDashboardPeriodInput {
  // "Hoje" é o dia de NEGÓCIO (fuso do produto), o mesmo que o serviço usa para abrir a janela do período.
  // O dia em UTC adianta-se ao de negócio entre 00:00 e 03:00 UTC: o período virava "amanhã" e o que o teste
  // semeia com o relógio real ficava fora da janela (T-04 e T-27 vermelhos só nessa faixa de horário).
  // O `now` é injetável para os casos determinísticos dos dois lados da fronteira 03:00 UTC (EM-PR885-C9-R2 G-2).
  const today = deriveBusinessDate(now);
  return { startDate: today, endDate: today };
}

function actorFor(tenantId: string, permissions: readonly Permission[] = ["impound:read"]): PatiosDashboardActorContext {
  const roles: readonly Role[] = ["manager"];
  return { tenantId, userId: USER_A, roles, permissions };
}

// ── seeds (singletons de memória dos módulos donos; UMA organização por teste, nunca compartilhada) ──────────────
async function seedProcess(
  tenantId: string,
  enteredAt: Date | undefined,
  fields: { plate?: string; category?: string; legalBasis?: string } = {},
): Promise<{ id: string }> {
  const impound = getMemoryImpoundRepositoryForTests();
  const created = await impound.createProcess({
    tenantId,
    vehiclePlate: fields.plate,
    vehicleCategory: fields.category,
    legalBasis: fields.legalBasis,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    originAuthority: "Autoridade de teste",
    openingEvent: {
      type: "STATUS_CHANGE",
      payload: { from: null, to: "IN_REMOVAL" },
      occurredAt: enteredAt ?? new Date(),
    },
  });
  if (enteredAt) {
    await impound.updateProcess({
      tenantId,
      processId: created.id,
      enteredAt,
      event: { type: "ADJUSTMENT", payload: { reason: "seed-entered-at" }, occurredAt: enteredAt },
    });
  }
  return created;
}

async function seedReleaseEvent(tenantId: string, processId: string, occurredAt: Date): Promise<void> {
  await getMemoryImpoundRepositoryForTests().appendEvent({
    tenantId,
    processId,
    event: { type: "RELEASE", payload: { kind: "STANDARD" }, occurredAt },
  });
}

async function seedRestriction(
  tenantId: string,
  processId: string,
  type: LegalRestrictionType,
  validFrom: Date,
  options: { validTo?: Date; legacyBlockCode?: string } = {},
): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const restriction = await impound.createLegalRestriction({
    tenantId,
    processId,
    type,
    reason: `Restricao ${type} de teste`,
    origin: "MANUAL",
    validFrom,
    legacyBlockCode: options.legacyBlockCode,
  });
  if (options.validTo) {
    await impound.updateLegalRestriction({
      tenantId,
      processId,
      restrictionId: restriction.id,
      validTo: options.validTo,
      closureReason: "Baixa de teste",
      updatedBy: USER_A,
    });
  }
  return restriction.id;
}

async function seedCharge(
  tenantId: string,
  processId: string,
  kind: "REMOVAL" | "ADDITIONAL" | "ADJUSTMENT",
  totalAmount: string,
  adjustmentOfChargeId?: string,
): Promise<{ id: string }> {
  const absolute = totalAmount.startsWith("-") ? totalAmount.slice(1) : totalAmount;
  return getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId,
    kind,
    description: "Encargo de teste",
    quantity: "1.00",
    unitAmount: absolute,
    totalAmount,
    currency: "BRL",
    adjustmentOfChargeId,
    actorId: USER_A,
    occurredAt: new Date(),
  });
}

async function statisticsFor(
  tenantId: string,
  period: PatiosDashboardPeriodInput,
  options: { indicator?: StatisticIndicatorKey; now?: Date } = {},
): Promise<PatiosStatistics> {
  const service = createMemoryPatiosDashboardService();
  const summary = await service.getSummary(actorFor(tenantId), {
    period,
    indicator: options.indicator,
    now: options.now,
  });
  assert.ok(summary.statistics, "com período, o resumo traz o bloco statistics");
  return summary.statistics;
}

function indicatorOf(statistics: PatiosStatistics, key: StatisticIndicatorKey) {
  const found = statistics.indicators.find((indicator) => indicator.key === key);
  assert.ok(found, `indicador ${key} presente`);
  return found;
}

function idsOf(statistics: PatiosStatistics): string[] {
  return statistics.analyticalList.map((row) => row.processId);
}

function statRow(overrides: Partial<StatisticRow> = {}): StatisticRow {
  return {
    processId: randomUUID(),
    plate: "ABC1D23",
    entryDate: "2026-11-05",
    exitDate: "2026-11-20",
    debts: "10.50",
    blockCode: null,
    autoCount: null,
    theftFlag: false,
    renajudFlag: false,
    financingFlag: false,
    status: "ACTIVE_CUSTODY",
    vehicleType: "CARRO",
    removalReason: "Art. 271 CTB",
    ...overrides,
  };
}

// CRC-32 (mesmo polinômio do ZIP) — o T-05 confere o CRC gravado no cabeçalho local contra o recalculado.
function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function withMemoryRoute(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server: Server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function routeHeaders(tenantId: string, permissions: string): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": USER_A, "x-role": "manager", "x-permissions": permissions };
}

test("T-01 · paridade memória: 3 entradas e 2 saídas no período; entrada/saída fora da janela não contam", async () => {
  const tenantId = randomUUID();
  const inside1 = await seedProcess(tenantId, new Date("2026-11-05T10:00:00.000Z"));
  const inside2 = await seedProcess(tenantId, new Date("2026-11-10T10:00:00.000Z"));
  const inside3 = await seedProcess(tenantId, new Date("2026-11-15T10:00:00.000Z"));
  await seedProcess(tenantId, new Date("2026-10-20T10:00:00.000Z")); // entrada ANTES do período
  await seedProcess(tenantId, new Date("2026-12-02T10:00:00.000Z")); // entrada DEPOIS do período
  await seedReleaseEvent(tenantId, inside1.id, new Date("2026-11-20T10:00:00.000Z"));
  await seedReleaseEvent(tenantId, inside2.id, new Date("2026-11-25T10:00:00.000Z"));
  await seedReleaseEvent(tenantId, inside3.id, new Date("2026-12-03T10:00:00.000Z")); // saída FORA da janela

  const statistics = await statisticsFor(tenantId, NOV);
  assert.equal(indicatorOf(statistics, "apprehended").count, 3);
  assert.equal(indicatorOf(statistics, "released").count, 2);
  assert.equal(indicatorOf(statistics, "apprehended").percent, "100.00");
  assert.equal(indicatorOf(statistics, "released").percent, "66.67");
  assert.deepEqual(idsOf(statistics), [inside1.id, inside2.id, inside3.id]);
  const releasedOnly = await statisticsFor(tenantId, NOV, { indicator: "released" });
  assert.deepEqual(idsOf(releasedOnly), [inside1.id, inside2.id]);
});

test("T-02 · percentuais: 50.00/25.00 com duplicata contada uma vez; base zero → null (inclusive restrição fora da coorte)", async () => {
  const tenantId = randomUUID();
  const p1 = await seedProcess(tenantId, new Date("2026-11-02T10:00:00.000Z"));
  const p2 = await seedProcess(tenantId, new Date("2026-11-04T10:00:00.000Z"));
  const p3 = await seedProcess(tenantId, new Date("2026-11-06T10:00:00.000Z"));
  await seedProcess(tenantId, new Date("2026-11-08T10:00:00.000Z"));
  await seedReleaseEvent(tenantId, p1.id, new Date("2026-11-20T10:00:00.000Z"));
  await seedReleaseEvent(tenantId, p2.id, new Date("2026-11-21T10:00:00.000Z"));
  await seedRestriction(tenantId, p1.id, "RENAJUD", new Date("2026-11-01T00:00:00.000Z"));
  await seedRestriction(tenantId, p1.id, "RENAJUD", new Date("2026-11-03T00:00:00.000Z")); // duplicata no MESMO processo
  await seedRestriction(tenantId, p2.id, "THEFT", new Date("2026-11-05T00:00:00.000Z"));
  await seedRestriction(tenantId, p3.id, "FINANCING", new Date("2026-11-07T00:00:00.000Z"));

  const statistics = await statisticsFor(tenantId, NOV);
  assert.equal(indicatorOf(statistics, "apprehended").percent, "100.00");
  assert.equal(indicatorOf(statistics, "released").percent, "50.00");
  assert.equal(indicatorOf(statistics, "renajud").count, 1, "dois RENAJUD do mesmo processo contam UMA vez");
  assert.equal(indicatorOf(statistics, "renajud").percent, "25.00");
  assert.equal(indicatorOf(statistics, "theft").percent, "25.00");
  assert.equal(indicatorOf(statistics, "financial_pending").percent, "25.00");

  // Base zero → TODOS os percentuais null, inclusive com restrição ativa em processo FORA da coorte.
  const emptyTenant = randomUUID();
  const outside = await seedProcess(emptyTenant, new Date("2026-10-01T10:00:00.000Z"));
  await seedRestriction(emptyTenant, outside.id, "RENAJUD", new Date("2026-10-02T00:00:00.000Z"));
  const empty = await statisticsFor(emptyTenant, NOV);
  assert.equal(indicatorOf(empty, "apprehended").count, 0);
  assert.equal(indicatorOf(empty, "renajud").count, 0, "restrição fora da coorte não entra no numerador");
  for (const indicator of empty.indicators) {
    assert.equal(indicator.percent, null, `${indicator.key}: base zero → null (nunca "0.00")`);
  }
});

test("T-03 · filtro por indicador devolve só o grupo do card clicado (todos os 5 indicadores)", async () => {
  const tenantId = randomUUID();
  const withRenajud = await seedProcess(tenantId, new Date("2026-11-02T10:00:00.000Z"));
  const withTheft = await seedProcess(tenantId, new Date("2026-11-04T10:00:00.000Z"));
  const released = await seedProcess(tenantId, new Date("2026-11-06T10:00:00.000Z"));
  await seedRestriction(tenantId, withRenajud.id, "RENAJUD", new Date("2026-11-01T00:00:00.000Z"));
  await seedRestriction(tenantId, withTheft.id, "THEFT", new Date("2026-11-01T00:00:00.000Z"));
  await seedReleaseEvent(tenantId, released.id, new Date("2026-11-10T10:00:00.000Z"));

  const all = [withRenajud.id, withTheft.id, released.id];
  assert.deepEqual(idsOf(await statisticsFor(tenantId, NOV, { indicator: "renajud" })), [withRenajud.id]);
  assert.deepEqual(idsOf(await statisticsFor(tenantId, NOV, { indicator: "theft" })), [withTheft.id]);
  assert.deepEqual(idsOf(await statisticsFor(tenantId, NOV, { indicator: "released" })), [released.id]);
  assert.deepEqual(idsOf(await statisticsFor(tenantId, NOV, { indicator: "financial_pending" })), []);
  assert.deepEqual(idsOf(await statisticsFor(tenantId, NOV, { indicator: "apprehended" })), all);
  assert.deepEqual(idsOf(await statisticsFor(tenantId, NOV)), all, "sem indicador, a lista é a coorte inteira");
});

test("T-04 · 10 colunas mapeadas dos campos do processo/eventos + ordem determinística entered_at ASC, id ASC", async () => {
  const tenantId = randomUUID();
  // (a) Ordem: o criado FISICAMENTE por último com entrada anterior vem antes; empate de entrada → id asc.
  const late = await seedProcess(tenantId, new Date("2026-11-10T10:00:00.000Z"));
  const early = await seedProcess(tenantId, new Date("2026-11-05T10:00:00.000Z"));
  const tieA = await seedProcess(tenantId, new Date("2026-11-15T10:00:00.000Z"));
  const tieB = await seedProcess(tenantId, new Date("2026-11-15T10:00:00.000Z"));
  const ordered = await statisticsFor(tenantId, NOV);
  assert.deepEqual(idsOf(ordered), [early.id, late.id, ...[tieA.id, tieB.id].sort()]);

  // (b) Colunas da linha: período = hoje para o débito existir no corte (created_at da memória = now real).
  // Um único `now` comanda o período; a entrada é ancorada no MEIO-DIA CIVIL do dia de negócio (parseBusinessDate)
  // para nunca cruzar a fronteira 03:00 UTC entre todayPeriod e seedProcess (EM-PR885-C9-R2 G-2).
  const now = new Date();
  const period = todayPeriod(now);
  const tenantColumns = randomUUID();
  const enteredAt = parseBusinessDate(`${period.startDate}T12:00:00`);
  const process = await seedProcess(tenantColumns, enteredAt, {
    plate: "ABC1D23",
    category: "CARRO",
    legalBasis: "Art. 271 CTB",
  });
  await seedReleaseEvent(tenantColumns, process.id, enteredAt);
  await seedRestriction(tenantColumns, process.id, "RENAJUD", new Date(now.getTime() - 3_600_000), { legacyBlockCode: "VEA77" });
  await seedRestriction(tenantColumns, process.id, "THEFT", new Date(now.getTime() - 3_600_000));
  const removal = await seedCharge(tenantColumns, process.id, "REMOVAL", "45.50");
  await seedCharge(tenantColumns, process.id, "ADJUSTMENT", "-5.50", removal.id);

  const statistics = await statisticsFor(tenantColumns, period, { now: new Date(now.getTime() + 5_000) });
  assert.equal(statistics.analyticalList.length, 1);
  const row = statistics.analyticalList[0]!;
  assert.equal(row.processId, process.id);
  assert.equal(row.plate, "ABC1D23");
  assert.equal(row.entryDate, period.startDate);
  assert.equal(row.exitDate, period.endDate, "saída vem do evento RELEASE (occurred_at == released_at)");
  assert.equal(row.debts, "40.00", "45.50 - 5.50 do ajuste lançado antes do corte");
  assert.equal(row.blockCode, "VEA77", "bloco legado vem do legacy_block_code da restrição ativa");
  assert.equal(row.autoCount, null);
  assert.equal(row.theftFlag, true);
  assert.equal(row.renajudFlag, true);
  assert.equal(row.financingFlag, false);
  assert.equal(row.status, "IN_REMOVAL");
  assert.equal(row.vehicleType, "CARRO");
  assert.equal(row.removalReason, "Art. 271 CTB");
});

test("T-05 · exportação: CSV (BOM, ';', CRLF, 10 colunas sem processId, TOTAL Decimal) e XLSX (ZIP com CRC-32 íntegro)", () => {
  const first = statRow({ debts: "10.50" });
  const second = statRow({ debts: "20.25", plate: "XYZ9W88", theftFlag: true, blockCode: "VEA12", autoCount: 2 });

  const csv = buildPatiosStatisticsExport("csv", [first, second]);
  assert.equal(csv.fileName, "estatisticas-patios.csv");
  assert.equal(csv.contentType, "text/csv; charset=utf-8");
  assert.equal(csv.rowCount, 2);
  const text = csv.body.toString("utf8");
  assert.ok(text.startsWith("\ufeff"), "CSV abre com BOM UTF-8");
  const lines = text.slice(1).split("\r\n");
  assert.equal(lines.length, 4, "cabeçalho + 2 linhas + TOTAL");
  assert.equal(lines[0], CSV_HEADERS);
  assert.equal(lines[1], "ABC1D23;2026-11-05;2026-11-20;10.50;;;Não;ACTIVE_CUSTODY;CARRO;Art. 271 CTB");
  assert.equal(lines[2], "XYZ9W88;2026-11-05;2026-11-20;20.25;VEA12;2;Sim;ACTIVE_CUSTODY;CARRO;Art. 271 CTB");
  assert.equal(lines[3], "TOTAL;;;30.75;;;;;;", "TOTAL de Débitos somado em Decimal com 2 casas");
  assert.ok(!text.includes("processId"), "nenhuma coluna de UUID interno no cabeçalho");
  assert.ok(!text.includes(first.processId) && !text.includes(second.processId), "UUID interno não vaza no CSV");

  const xlsx = buildPatiosStatisticsExport("xlsx", [first, second]);
  assert.equal(xlsx.fileName, "estatisticas-patios.xlsx");
  assert.equal(xlsx.contentType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(xlsx.rowCount, 2);
  const body = xlsx.body;
  assert.equal(body.subarray(0, 2).toString("ascii"), "PK", "XLSX é um ZIP");
  assert.equal(body.readUInt32LE(0), 0x04034b50, "assinatura do cabeçalho local");
  const nameLength = body.readUInt16LE(26);
  const extraLength = body.readUInt16LE(28);
  const dataSize = body.readUInt32LE(18);
  const dataStart = 30 + nameLength + extraLength;
  const data = body.subarray(dataStart, dataStart + dataSize);
  assert.equal(body.readUInt32LE(14), crc32(data), "CRC-32 ÍNTEGRO (4 bytes) no cabeçalho local da 1ª entrada");
});

test("T-06 · cartões sempre ativos com zero honesto; rótulos e ordem canônica dos 5 indicadores", async () => {
  const tenantId = randomUUID();
  const restricted = await seedProcess(tenantId, new Date("2026-11-05T10:00:00.000Z"));
  await seedProcess(tenantId, new Date("2026-11-06T10:00:00.000Z"));
  await seedRestriction(tenantId, restricted.id, "RENAJUD", new Date("2026-11-01T00:00:00.000Z"));

  const statistics = await statisticsFor(tenantId, NOV);
  assert.deepEqual(
    statistics.indicators.map((indicator) => indicator.key),
    ["apprehended", "released", "renajud", "theft", "financial_pending"],
  );
  assert.deepEqual(
    statistics.indicators.map((indicator) => indicator.label),
    ["Apreendidos", "Liberados", "Renajud", "Furto/Roubo", "Pendências Financeiras"],
  );
  for (const indicator of statistics.indicators) {
    assert.equal(indicator.enabled, true, `${indicator.key}: nenhum card nasce desativado (a tabela do #771 está na main)`);
  }
  assert.equal(indicatorOf(statistics, "renajud").count, 1);
  assert.equal(indicatorOf(statistics, "theft").count, 0, "zero honesto");
  assert.equal(indicatorOf(statistics, "theft").percent, "0.00");
  assert.equal(indicatorOf(statistics, "financial_pending").count, 0);
  assert.equal(indicatorOf(statistics, "financial_pending").percent, "0.00");
});

test("T-07 · rota sem impound:read → 403 (lado rota; o lado RLS/papel está no teste -db)", async () => {
  const tenantId = randomUUID();
  await withMemoryRoute(async (base) => {
    const denied = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30`, {
      headers: routeHeaders(tenantId, "reports:read"),
    });
    assert.equal(denied.status, 403);
    const noRole = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30`, {
      headers: { "x-tenant-id": tenantId, "x-user-id": USER_A, "x-permissions": "impound:read" },
    });
    assert.equal(noRole.status, 403, "sem papel: 403 role_required");
  });
});

test("T-08 · validação do período: 400 (incompleto, inválido, futuro, invertido, indicator, format) e 200 sem datas", async () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  const expectError = (query: Record<string, unknown>, reason: string): void => {
    assert.throws(
      () => parsePatiosStatisticsQuery(query, now),
      (error: unknown) =>
        error instanceof PatiosDashboardError &&
        error.statusCode === 400 &&
        error.code === "PATIOS_DASHBOARD_INVALID_PERIOD" &&
        error.reason === reason,
      `reason esperado: ${reason}`,
    );
  };
  assert.deepEqual(parsePatiosStatisticsQuery({}, now), { period: undefined, indicator: undefined, format: undefined });
  assert.deepEqual(parsePatiosStatisticsQuery({ startDate: "2026-11-01", endDate: "2026-11-30" }, now).period, NOV);
  expectError({ startDate: "2026-11-01" }, "period_incomplete");
  expectError({ endDate: "2026-11-30" }, "period_incomplete");
  expectError({ startDate: "2026-13-01", endDate: "2026-11-30" }, "invalid_period_date");
  expectError({ startDate: "2026-02-30", endDate: "2026-11-30" }, "invalid_period_date");
  expectError({ startDate: "2026-11-01", endDate: "2026-12-05" }, "period_in_future");
  expectError({ startDate: "2026-12-03", endDate: "2026-11-30" }, "period_in_future");
  expectError({ startDate: "2026-11-10", endDate: "2026-11-01" }, "invalid_period_range");
  expectError({ startDate: "2026-11-01", endDate: "2026-11-30", indicator: "stolen" }, "invalid_indicator");
  expectError({ startDate: "2026-11-01", endDate: "2026-11-30", format: "pdf" }, "invalid_format");
  assert.equal(
    parsePatiosStatisticsQuery({ startDate: "2026-11-01", endDate: "2026-11-30", indicator: "released", format: "csv" }, now).indicator,
    "released",
  );

  await withMemoryRoute(async (base) => {
    const tenantId = randomUUID();
    const inverted = await fetch(`${base}${ROUTE}?startDate=2026-11-10&endDate=2026-11-01`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard"),
    });
    assert.equal(inverted.status, 400);
    const invertedBody = (await inverted.json()) as { error: { code: string; reason: string } };
    assert.equal(invertedBody.error.code, "PATIOS_DASHBOARD_INVALID_PERIOD");
    assert.equal(invertedBody.error.reason, "invalid_period_range");
    const incomplete = await fetch(`${base}${ROUTE}?startDate=2026-11-01`, { headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard") });
    assert.equal(incomplete.status, 400);
    const future = await fetch(`${base}${ROUTE}?startDate=2099-01-01&endDate=2099-01-02`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard"),
    });
    assert.equal(future.status, 400);
    const badIndicator = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30&indicator=nope`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard"),
    });
    assert.equal(badIndicator.status, 400);
    const withoutDates = await fetch(`${base}${ROUTE}`, { headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard") });
    assert.equal(withoutDates.status, 200, "sem datas = painel de hoje (comportamento anterior)");
  });
});

test("T-10 · exportação auditada: metadado mínimo (formato, linhas, período, indicador) sem processId/placa; sem reports:export → 403", async () => {
  const tenantId = randomUUID();
  const p1 = await seedProcess(tenantId, new Date("2026-11-05T10:00:00.000Z"), { plate: "QQQ7777" });
  await seedProcess(tenantId, new Date("2026-11-06T10:00:00.000Z"), { plate: "WWW8888" });
  await seedReleaseEvent(tenantId, p1.id, new Date("2026-11-20T10:00:00.000Z"));
  const repository = getMemoryPatiosDashboardRepositoryForTests();

  await withMemoryRoute(async (base) => {
    const forbidden = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30&format=csv`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard"),
    });
    assert.equal(forbidden.status, 403, "exportar exige reports:export (§4)");
    assert.equal(
      repository.statisticsExports.filter((record) => record.tenantId === tenantId).length,
      0,
      "exportação recusada não audita",
    );

    const allowed = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30&format=csv`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard,reports:export"),
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.match(allowed.headers.get("content-disposition") ?? "", /attachment; filename="estatisticas-patios\.csv"/);
    const raw = Buffer.from(await allowed.arrayBuffer());
    assert.equal(raw.subarray(0, 3).toString("hex"), "efbbbf", "o CSV abre com BOM UTF-8 (Response.text() o removeria)");
    const body = raw.toString("utf8");
    assert.ok(body.includes("QQQ7777"), "as placas do período estão no CSV");
    assert.ok(!body.includes(p1.id), "o UUID interno NÃO está no CSV (allowlist §2.8)");

    const filtered = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30&format=xlsx&indicator=released`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard,reports:export"),
    });
    assert.equal(filtered.status, 200);
    assert.match(filtered.headers.get("content-disposition") ?? "", /estatisticas-patios\.xlsx/);
    const xlsxBytes = Buffer.from(await filtered.arrayBuffer());
    assert.equal(xlsxBytes.subarray(0, 2).toString("ascii"), "PK");

    const records = repository.statisticsExports.filter((record) => record.tenantId === tenantId);
    assert.equal(records.length, 2);
    assert.equal(records[0]!.actorUserId, USER_A, "auditoria registra o ator");
    assert.deepEqual(records[0]!.metadata, {
      format: "csv",
      record_count: 2,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      indicator: null,
    });
    assert.deepEqual(records[1]!.metadata, {
      format: "xlsx",
      record_count: 1,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      indicator: "released",
    });
    for (const record of records) {
      const serialized = JSON.stringify(record.metadata);
      assert.ok(!serialized.includes(p1.id), "sem processId no metadado");
      assert.ok(!serialized.includes("QQQ7777") && !serialized.includes("WWW8888"), "sem placa no metadado");
      assert.ok(!serialized.includes("tenant_id") && !serialized.includes("tenantId"), "sem tenant no metadado");
    }
  });
});

test("T-11 · regressão: GET /summary sem período devolve exatamente as 8 chaves de hoje (sem statistics)", async () => {
  const tenantId = randomUUID();
  await seedProcess(tenantId, new Date("2026-11-05T10:00:00.000Z"));
  await withMemoryRoute(async (base) => {
    // A receita do leilão exige ver dinheiro (B-GRV-LEILAO-VALOR-SEM-PERMISSAO): sem a permissão, a chave não existe.
    for (const blindTo of ["impound:read,impound:read_dashboard", "impound:read,impound:read_dashboard,charging:read", "impound:read,impound:read_dashboard,charging:read,charging:settle"]) {
      const blind = await fetch(`${base}${ROUTE}`, { headers: routeHeaders(tenantId, blindTo) });
      assert.equal(blind.status, 200);
      assert.ok(!("auctionRevenue" in ((await blind.json()) as { data: Record<string, unknown> }).data), blindTo);
    }
    const response = await fetch(`${base}${ROUTE}`, { headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard,charging:read,charging:settle,impound:transition") });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(payload.data).sort(), [
      "activeProcesses",
      "auctionRevenue",
      "deadlineAlerts",
      "occupancy",
      "openLots",
      "overdueNotifications",
      "processesByPhase",
      "releaseQueueDepth",
      "totalProcesses",
    ]);
    assert.ok(!("statistics" in payload.data), "sem período, a chave statistics NÃO existe (JSON idêntico ao de hoje)");

    const withPeriod = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard"),
    });
    assert.equal(withPeriod.status, 200);
    const periodPayload = (await withPeriod.json()) as { data: { statistics?: Record<string, unknown> } };
    assert.ok(periodPayload.data.statistics, "com período, statistics aparece");
    assert.deepEqual(Object.keys(periodPayload.data.statistics!).sort(), [
      "analyticalList",
      "indicators",
      "monthlySeries",
      "periodEnd",
      "periodStart",
    ]);
  });
});

test("T-19 · monthlySeries: entradas × liberações por mês; mês do período sem dado existe com zeros", async () => {
  const tenantId = randomUUID();
  await seedProcess(tenantId, new Date("2026-10-10T10:00:00.000Z"));
  await seedProcess(tenantId, new Date("2026-11-05T10:00:00.000Z"));
  const novLate = await seedProcess(tenantId, new Date("2026-11-20T10:00:00.000Z"));
  await seedReleaseEvent(tenantId, novLate.id, new Date("2026-11-25T10:00:00.000Z"));

  const statistics = await statisticsFor(tenantId, { startDate: "2026-09-01", endDate: "2026-11-30" });
  assert.deepEqual(statistics.monthlySeries, [
    { month: "2026-09", entries: 0, releases: 0 },
    { month: "2026-10", entries: 1, releases: 0 },
    { month: "2026-11", entries: 2, releases: 1 },
  ]);
});

test("T-22 · coorte: restrição ativa + débito em aberto com entered_at FORA do período não entram no numerador nem em D", async () => {
  const tenantId = randomUUID();
  const period = todayPeriod();
  const outside = await seedProcess(tenantId, new Date(Date.now() - 24 * 3_600_000)); // entrou ontem
  await seedRestriction(tenantId, outside.id, "FINANCING", new Date(Date.now() - 2 * 3_600_000));
  await seedCharge(tenantId, outside.id, "REMOVAL", "80.00");

  const statistics = await statisticsFor(tenantId, period, { now: nowPlus() });
  assert.equal(indicatorOf(statistics, "apprehended").count, 0);
  assert.equal(indicatorOf(statistics, "financial_pending").count, 0, "financiamento ∪ débito só vale DENTRO da coorte");
  assert.deepEqual(statistics.analyticalList, []);
  for (const indicator of statistics.indicators) {
    assert.equal(indicator.percent, null, `D = 0 → ${indicator.key} null`);
  }
});

test("T-27 · coerência com o charging (endDate=hoje, corte=now): pendência ⇔ débito em aberto no gate; Débitos == totalDueCents", async () => {
  const tenantId = randomUUID();
  const now = new Date();
  const period = todayPeriod(now);
  const enteredAt = parseBusinessDate(`${period.startDate}T12:00:00`);
  const open = await seedProcess(tenantId, enteredAt);
  const settled = await seedProcess(tenantId, enteredAt);
  const adjusted = await seedProcess(tenantId, enteredAt);
  const withoutCharges = await seedProcess(tenantId, enteredAt);
  const financed = await seedProcess(tenantId, enteredAt);
  await seedCharge(tenantId, open.id, "REMOVAL", "50.00");
  await seedCharge(tenantId, settled.id, "REMOVAL", "30.00");
  const adjustedBase = await seedCharge(tenantId, adjusted.id, "REMOVAL", "100.00");
  await seedCharge(tenantId, adjusted.id, "ADJUSTMENT", "-30.00", adjustedBase.id);
  await seedRestriction(tenantId, financed.id, "FINANCING", new Date(now.getTime() - 3_600_000));
  await getMemoryChargeRepositoryForTests().settleProcess({
    tenantId,
    processId: settled.id,
    estornos: [],
    note: "Baixa de teste",
    actorId: USER_A,
    occurredAt: new Date(now.getTime() - 60_000),
  });

  const chargeService = createMemoryChargeService();
  const statistics = await statisticsFor(tenantId, period, { now: new Date(now.getTime() + 5_000) });
  const pending = await statisticsFor(tenantId, period, { indicator: "financial_pending", now: new Date(now.getTime() + 5_000) });
  const pendingIds = new Set(idsOf(pending));
  assert.equal(pendingIds.size, 3, "aberto + ajustado + financiado");
  assert.ok(pendingIds.has(open.id) && pendingIds.has(adjusted.id) && pendingIds.has(financed.id));
  assert.ok(!pendingIds.has(settled.id) && !pendingIds.has(withoutCharges.id));

  assert.equal(statistics.analyticalList.length, 5, "coorte = período de hoje");
  for (const row of statistics.analyticalList) {
    const state = await chargeService.getReleaseChargeState(tenantId, row.processId);
    assert.ok(state, "o gate de liberação conhece o processo");
    const publicSummary = await chargeService.getPublicSummary(tenantId, row.processId);
    assert.equal(
      row.debts,
      (publicSummary.totalDueCents / 100).toFixed(2),
      "coluna Débitos == totalDueCents do portal (byte-idêntico em reais, 2 casas)",
    );
    const debtOpen = state.exigibleCount > 0 && state.debtsSettled === false;
    assert.equal(
      pendingIds.has(row.processId),
      row.financingFlag || debtOpen,
      "lista de pendências == financingFlag ∪ débito em aberto (o mesmo estado que o gate de liberação vê)",
    );
  }
});

test("T-30 · corte min(endExclusive, now) com relógio injetado: vigência que começa após o corte não conta; baixa agendada conta", async () => {
  const tenantId = randomUUID();
  const today = new Date().toISOString().slice(0, 10);
  const period = { startDate: today, endDate: today };
  const noon = new Date(`${today}T12:00:00.000Z`);
  const process = await seedProcess(tenantId, new Date(`${today}T06:00:00.000Z`));
  // Início AGENDADO para 18h (depois do corte do meio-dia): não pode contar — o fato ainda não existe.
  await seedRestriction(tenantId, process.id, "RENAJUD", new Date(`${today}T18:00:00.000Z`));
  // Baixa AGENDADA para 18h (valid_to depois do corte): vigência literal — ao meio-dia ainda está ativa.
  await seedRestriction(tenantId, process.id, "THEFT", new Date(`${today}T06:00:00.000Z`), {
    validTo: new Date(`${today}T18:00:00.000Z`),
  });

  const statistics = await statisticsFor(tenantId, period, { now: noon });
  assert.equal(indicatorOf(statistics, "renajud").count, 0, "valid_from depois do corte não conta (M21 prova esta linha)");
  assert.equal(indicatorOf(statistics, "theft").count, 1, "valid_to depois do corte ainda está ativa no corte");
  const row = statistics.analyticalList[0]!;
  assert.equal(row.renajudFlag, false);
  assert.equal(row.theftFlag, true);
});

test("T-BIZ-01 · todayPeriod respeita a fronteira do fuso de negócio e a semente do meio-dia civil cai na coorte", async () => {
  const beforeMidnight = new Date("2026-12-14T02:59:59.999Z");
  const atMidnight = new Date("2026-12-14T03:00:00.000Z");
  assert.deepEqual(todayPeriod(beforeMidnight), { startDate: "2026-12-13", endDate: "2026-12-13" });
  assert.deepEqual(todayPeriod(atMidnight), { startDate: "2026-12-14", endDate: "2026-12-14" });

  for (const now of [beforeMidnight, atMidnight]) {
    const tenantId = randomUUID();
    const period = todayPeriod(now);
    const enteredAt = parseBusinessDate(`${period.startDate}T12:00:00`);
    assert.equal(deriveBusinessDate(enteredAt), period.startDate, "semente ancorada no meio-dia civil ≡ período");
    const process = await seedProcess(tenantId, enteredAt);
    const statistics = await statisticsFor(tenantId, period, { now });
    assert.equal(indicatorOf(statistics, "apprehended").count, 1, "entrada no meio-dia civil cai na janela do período");
    assert.deepEqual(idsOf(statistics), [process.id]);
  }
});

test("T-V848-04 · volta848_route_yard_id_narrows_or_returns_uniform_404", async () => {
  const tenantId = randomUUID();
  const yardRepository = getMemoryYardRepositoryForTests();
  const yard1 = await yardRepository.createYard({ tenantId, name: "Pátio 1", address: "Rua A, 1", timezone: "America/Sao_Paulo" });
  const yard2 = await yardRepository.createYard({ tenantId, name: "Pátio 2", address: "Rua B, 2", timezone: "America/Sao_Paulo" });
  const seededAt = new Date();
  const seedScopedProcess = (yardId: string, enteredAt: Date, profileId: string = randomUUID()): void => {
    const process: ImpoundProcess = {
      id: randomUUID(),
      tenantId,
      vehicleUnidentified: false,
      profileId,
      status: "ACTIVE_CUSTODY",
      originAuthority: "Autoridade de teste",
      custodySeqHead: 0,
      createdAt: seededAt,
      updatedAt: seededAt,
      yardId,
      enteredAt,
    };
    getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  };
  seedScopedProcess(yard1.id, new Date("2026-11-05T12:00:00.000Z"));
  seedScopedProcess(yard2.id, new Date("2026-11-06T12:00:00.000Z"));

  const parseNow = new Date("2026-12-01T00:00:00.000Z");
  const yardError = (reason: string) => (error: unknown) =>
    error instanceof PatiosDashboardError && error.statusCode === 400 && error.reason === reason;
  assert.throws(() => parsePatiosStatisticsQuery({ yardId: yard1.id }, parseNow), yardError("period_required"));
  assert.throws(() => parsePatiosStatisticsQuery({ yardId: yard1.id, startDate: "2026-11-01" }, parseNow), yardError("period_incomplete"));
  assert.throws(
    () => parsePatiosStatisticsQuery({ startDate: "2026-11-01", endDate: "2026-11-30", yardId: "nao-e-uuid" }, parseNow),
    yardError("invalid_yard_id"),
  );

  await withMemoryRoute(async (base) => {
    const headers = routeHeaders(tenantId, "impound:read,impound:read_dashboard");
    const noDates = await fetch(`${base}${ROUTE}?yardId=${yard1.id}`, { headers });
    assert.equal(noDates.status, 400);
    assert.equal(((await noDates.json()) as { error: { reason: string } }).error.reason, "period_required");
    const oneDate = await fetch(`${base}${ROUTE}?yardId=${yard1.id}&startDate=2026-11-01`, { headers });
    assert.equal(oneDate.status, 400);
    assert.equal(((await oneDate.json()) as { error: { reason: string } }).error.reason, "period_incomplete");
    const badUuid = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30&yardId=nao-e-uuid`, { headers });
    assert.equal(badUuid.status, 400);
    assert.equal(((await badUuid.json()) as { error: { reason: string } }).error.reason, "invalid_yard_id");
  });

  const yardScopedService = new PatiosDashboardService(
    getMemoryPatiosDashboardRepositoryForTests(),
    { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yard1.id }]; } },
    yardRepository,
  );
  const actor = actorFor(tenantId, ["impound:read", "impound:read_dashboard"]);
  const narrowed = await yardScopedService.getSummary(actor, { period: NOV, type: "situation", yardId: yard1.id });
  assert.equal(narrowed.statistics!.indicators.find((indicator) => indicator.key === "apprehended")?.count, 1, "ator YARD vê só o pátio autorizado");
  const notAuthorized = () => yardScopedService.getSummary(actor, { period: NOV, type: "situation", yardId: yard2.id });
  await assert.rejects(notAuthorized, (error: unknown) => error instanceof PatiosDashboardError && error.statusCode === 404 && error.code === "PATIOS_DASHBOARD_YARD_NOT_FOUND");
  const nonexistent = () => yardScopedService.getSummary(actor, { period: NOV, type: "situation", yardId: randomUUID() });
  await assert.rejects(nonexistent, (error: unknown) => error instanceof PatiosDashboardError && error.statusCode === 404 && error.code === "PATIOS_DASHBOARD_YARD_NOT_FOUND");
  const authorityId = randomUUID();
  seedScopedProcess(yard1.id, new Date("2026-11-07T12:00:00.000Z"), authorityId);
  const authorityScopedService = new PatiosDashboardService(
    getMemoryPatiosDashboardRepositoryForTests(),
    { async listByUserForTenant() { return [{ scope_type: "AUTHORITY", jurisdiction_profile_id: authorityId }]; } },
    yardRepository,
  );
  const authorityNarrowed = await authorityScopedService.getSummary(actor, { period: NOV, type: "situation" });
  assert.equal(
    authorityNarrowed.statistics!.indicators.find((indicator) => indicator.key === "apprehended")?.count,
    1,
    "ator AUTHORITY vê só os processos do perfil jurisdicionado",
  );
});
