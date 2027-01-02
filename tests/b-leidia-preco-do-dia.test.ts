import assert from "node:assert/strict";
import test from "node:test";
import { createDailyTariffBook } from "../src/modules/tariffs/daily-tariff-book.js";
import { createDailyPricer } from "../src/modules/charging/daily-price.js";
import { computeDuePeriods } from "../src/modules/charging/charge.accrual.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";
import type { PriceTable } from "../src/modules/price-tables/price-table.types.js";
import type { TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";

const tenantId = "daily-test";
const serviceCatalogId = "daily-service";
const createdAt = new Date("2026-01-01T12:00Z");
function table(id: string, fields: Partial<PriceTable> = {}): PriceTable {
  return { id, tenantId, name: id, currency: "BRL", version: 1, status: "published", isActive: true, createdAt, updatedAt: createdAt, ...fields };
}
function tariff(id: string, unitPrice: number, fields: Partial<Tariff> = {}): Tariff {
  return { id, tenantId, priceTableId: id, serviceCatalogId, unitPrice, currency: "BRL", origin: "test", billingMode: "DAILY", status: "active", isActive: true, createdAt, updatedAt: createdAt, ...fields };
}
function pricer(tables: PriceTable[], tariffs: Tariff[], timezone = "America/Sao_Paulo", extra = {}) {
  const resolve: TariffResolver = Object.assign(async () => { throw new Error("book must resolve without direct queries"); }, {
    dailyBook: async () => createDailyTariffBook(tenantId, tables, tariffs, timezone),
  });
  return createDailyPricer(resolve, { tenantId, dailyServiceCatalogId: serviceCatalogId, timezone, ...extra });
}

test("vigencia por data vale o dia inteiro do patio", async () => {
  for (const zone of ["America/Sao_Paulo", "America/Manaus"]) {
    for (const onTable of [true, false]) {
      const old = { validTo: new Date("2027-01-31T00:00Z") };
      const next = { validFrom: new Date("2027-02-01T00:00Z") };
      const priceOf = pricer([table("old", onTable ? old : {}), table("new", onTable ? next : {})],
        [tariff("old", 50, onTable ? {} : old), tariff("new", 60, onTable ? {} : next)], zone);
      assert.deepEqual(await Promise.all(["2027-01-30", "2027-01-31", "2027-02-01"].map(async (d) => (await priceOf(d))?.unitPrice)), [50, 50, 60]);
    }
  }
});

test("dia do aumento paga a tarifa nova", async () => {
  for (const model of ["DATE_BASED", "ROLLING_24H", "CALENDAR"] as const) {
    for (const hour of ["10", "19"]) {
      const priceOf = pricer([table("old", { validTo: new Date("2027-01-02T20:59:59.999Z") }), table("new", { validFrom: new Date("2027-01-02T21:00Z") })], [tariff("old", 43), tariff("new", 83)]);
      // The price only depends on the civil label emitted by the counting engine.
      const periods = computeDuePeriods({ t0: new Date(`2026-12-31T${hour}:00:00-03:00`), asOf: new Date("2027-01-04T23:59:59-03:00"), timezone: "America/Sao_Paulo", model, cap: "UNLIMITED", suspensions: [] });
      for (const period of periods) assert.equal((await priceOf(period.refDate))?.unitPrice, period.refDate < "2027-01-02" ? 43 : 83);
      assert.equal((await priceOf("2027-01-02"))?.unitPrice, 83);
    }
  }
  const priceOf = pricer([table("old", { validTo: new Date("2027-01-02T12:59:59.999Z") }), table("new", { validFrom: new Date("2027-01-02T13:00Z") })], [tariff("old", 43), tariff("new", 83)]);
  assert.equal((await priceOf("2027-01-02"))?.unitPrice, 83);
});

test("especifica vale ate o fim do ultimo dia", async () => {
  const priceOf = pricer([table("specific", { scope: "PUBLIC_AGREEMENT", validTo: new Date("2027-01-31T00:00Z") }), table("general")],
    [tariff("specific", 50), tariff("general", 99)], "America/Sao_Paulo", { scope: "PUBLIC_AGREEMENT" });
  assert.deepEqual(await Promise.all(["2027-01-30", "2027-01-31", "2027-02-01"].map(async (day) => (await priceOf(day))?.unitPrice)), [50, 50, 99]);
});

test("buraco entre tabelas", async () => {
  const priceOf = pricer([table("old", { validTo: new Date("2027-01-02T21:00Z") }), table("new", { validFrom: new Date("2027-01-04T00:00Z") })], [tariff("old", 43), tariff("new", 83)]);
  assert.equal((await priceOf("2027-01-02"))?.unitPrice, 43);
  assert.equal(await priceOf("2027-01-03"), undefined);
  assert.equal((await priceOf("2027-01-04"))?.unitPrice, 83);
  const fall = pricer([table("old", { validTo: new Date("2027-01-02T20:59:59.999Z") }), table("new", { validFrom: new Date("2027-01-02T21:00Z") })], [tariff("old", 83), tariff("new", 43)]);
  assert.equal((await fall("2027-01-02"))?.unitPrice, 43, "the last active price wins, not the highest price");
});

test("R4 meia-noite UTC e data civil desde 03/01 no patio", async () => {
  const book = createDailyTariffBook(tenantId, [table("new", { validFrom: new Date("2027-01-03T00:00:00.000Z") })], [tariff("new", 83)], "America/Sao_Paulo");
  const query = { tenantId, serviceCatalogId, date: new Date("2027-01-03T02:59:59.999Z") };
  assert.equal(await book.resolve(query), undefined, "02/01 23:59:59 in the yard is still the previous day");
  assert.equal((await book.resolve({ ...query, date: new Date("2027-01-03T03:00Z") }))?.unitPrice, 83);
});

test("cruza vigencias e desempata pelo inicio efetivo", async () => {
  const priceOf = pricer([table("late", { validFrom: new Date("2027-01-02T15:00Z") }), table("early")],
    [tariff("late", 83, { validFrom: new Date("2027-01-01T12:00Z") }), tariff("early", 43, { validFrom: new Date("2027-01-02T13:00Z") })]);
  assert.equal((await priceOf("2027-01-02"))?.id, "late");
  const empty = pricer([table("x", { validTo: new Date("2027-01-02T12:00Z") })], [tariff("x", 100, { validFrom: new Date("2027-01-02T13:00Z") })]);
  assert.equal(await empty("2027-01-02"), undefined);
});

test("duble sem livro consulta o fim do dia e memoriza inclusive ausencia", async () => {
  const calls: Date[] = [];
  const priceOf = createDailyPricer(async (query) => { calls.push(query.date); return undefined; }, { tenantId, dailyServiceCatalogId: serviceCatalogId, timezone: "America/Sao_Paulo" });
  await Promise.all([priceOf("2027-01-02"), priceOf("2027-01-02")]);
  assert.deepEqual(calls, [new Date("2027-01-03T02:59:59.999Z")]);
});
