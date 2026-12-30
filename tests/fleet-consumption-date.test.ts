import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveCompetencia } from "../src/config/business-time.js";
import { classifyFleetConsumption, type FleetConsumptionSource } from "../src/modules/fleet-finance/fleet-consumption.js";
import { asBusinessCivilDay, consumptionPeriod } from "../src/modules/fleet-finance/fleet-consumption-read.js";

// G1 — "mês do custo": multa e seguro de dia 01 somem de julho e entram em junho quando a data
// SEM HORA é gravada à meia-noite UTC e o recorte é ancorado no fuso de negócio (UTC-3). A regra do
// julgador: data sem hora vale como dia civil de São Paulo, nos dois limites do recorte.

const dateOnly = (value: string) => new Date(`${value}T00:00:00.000Z`);

test("G1: 01/07 pertence a julho e não vaza para junho", () => {
  const july = consumptionPeriod({ from: "2026-07-01", through: "2026-07-31" }, "2026-07-15");
  const first = dateOnly("2026-07-01");
  assert.ok(first >= july.civilDay.gte, "01/07 ficou fora da borda inferior do recorte civil");
  assert.ok(first < july.civilDay.lt, "01/07 ficou fora da borda superior do recorte civil");

  const june = consumptionPeriod({ from: "2026-06-01", through: "2026-06-30" }, "2026-06-15");
  assert.ok(first >= june.civilDay.lt, "01/07 vazou para junho");
});

test("G1: 31/07 pertence a julho e não vaza para agosto", () => {
  const july = consumptionPeriod({ from: "2026-07-01", through: "2026-07-31" }, "2026-07-15");
  const last = dateOnly("2026-07-31");
  assert.ok(last >= july.civilDay.gte, "31/07 ficou fora da borda inferior");
  assert.ok(last < july.civilDay.lt, "31/07 vazou para agosto");

  const august = consumptionPeriod({ from: "2026-08-01", through: "2026-08-31" }, "2026-08-15");
  assert.ok(last < august.civilDay.gte, "31/07 vazou para agosto");
});

test("G1: virada do ano não cruza o mês", () => {
  const dec = consumptionPeriod({ from: "2026-12-01", through: "2026-12-31" }, "2026-12-15");
  assert.ok(dateOnly("2026-12-31") < dec.civilDay.lt, "31/12 fora de dezembro");
  assert.ok(dateOnly("2027-01-01") >= dec.civilDay.lt, "01/01/2027 vazou para dezembro");

  const jan = consumptionPeriod({ from: "2027-01-01", through: "2027-01-31" }, "2027-01-15");
  assert.ok(dateOnly("2027-01-01") >= jan.civilDay.gte, "01/01/2027 fora de janeiro");
});

test("G1: data sem hora vira o dia civil de São Paulo na competência", () => {
  assert.equal(deriveCompetencia(asBusinessCivilDay(dateOnly("2026-07-01"))), "2026-07");
  assert.equal(deriveCompetencia(asBusinessCivilDay(dateOnly("2026-12-31"))), "2026-12");
});

test("G1: total no centavo soma multa e seguro do primeiro dia no mês certo", () => {
  const sources: readonly FleetConsumptionSource[] = [
    { sourceType: "fine", sourceId: "fine", vehicleId: "v", yardId: null,
      incurredAt: asBusinessCivilDay(dateOnly("2026-07-01")), amountCents: 10000 },
    { sourceType: "insurance_policy", sourceId: "policy", vehicleId: "v", yardId: null,
      incurredAt: asBusinessCivilDay(dateOnly("2026-07-01")), amountCents: 20050 },
  ];
  const lines = classifyFleetConsumption(sources);
  assert.equal(lines.filter((row) => row.month === "2026-07").reduce((sum, row) => sum + row.amountCents, 0), 30050);
  assert.equal(lines.filter((row) => row.month === "2026-06").length, 0, "o total vazou para junho");
});