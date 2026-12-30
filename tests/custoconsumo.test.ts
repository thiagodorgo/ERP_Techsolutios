import assert from "node:assert/strict";
import { test } from "node:test";
import * as fleetConsumption from "../src/modules/fleet-finance/fleet-consumption.js";
import {
  classifyFleetConsumption,
  type FleetConsumptionLine,
  type FleetConsumptionSource,
} from "../src/modules/fleet-finance/fleet-consumption.js";

const juneNorth = { incurredAt: new Date("2026-07-01T02:00:00Z"), vehicleId: "van-a", yardId: "north" };
const julySouth = { incurredAt: new Date("2026-07-01T04:00:00Z"), vehicleId: "van-b", yardId: "south" };
const julyNorth = { ...juneNorth, incurredAt: julySouth.incurredAt };

const rdvFuel = {
  ...julyNorth,
  sourceType: "expense_report_item",
  sourceId: "rdv-fuel",
  fuelLogId: "fuel-employee",
  amountCents: 5005,
} as const;

const sample: readonly FleetConsumptionSource[] = [
  { ...juneNorth, sourceType: "fuel_log", sourceId: "fuel-terms", fuelOrigin: "external_station", amountCents: 12001 },
  { ...juneNorth, sourceType: "fuel_log", sourceId: "fuel-cash", fuelOrigin: "external_station", amountCents: 2102 },
  { ...juneNorth, sourceType: "fuel_log", sourceId: "fuel-card", fuelOrigin: "external_station", amountCents: 3153 },
  { ...juneNorth, sourceType: "fuel_log", sourceId: "fuel-tank", fuelOrigin: "own_tank", amountCents: 4024 },
  rdvFuel,
  { sourceType: "purchase_order_receipt", sourceId: "parts-sale", amountCents: 4837 },
  { sourceType: "damage", sourceId: "damage-shop", costSource: { sourceType: "maintenance_order", sourceId: "repair" }, amountCents: 12478 },
  { ...julySouth, sourceType: "fuel_log", sourceId: "fuel-employee", fuelOrigin: "expense_report", amountCents: 5005 },
  {
    ...julySouth,
    sourceType: "maintenance_order",
    sourceId: "repair",
    serviceCents: 7001,
    purchasedPartsCents: 819,
    stockPartsUsedCents: 1183,
  },
  { sourceType: "damage", sourceId: "damage-trip", costSource: { sourceType: "expense_report_item", sourceId: "rdv-damage" }, amountCents: 6502 },
  { ...julySouth, sourceType: "expense_report_item", sourceId: "rdv-damage", amountCents: 6107 },
  { ...julyNorth, sourceType: "expense_report_item", sourceId: "rdv-fee", amountCents: 907 },
  { ...julySouth, sourceType: "driver_recovery", sourceId: "damage-discount", amountCents: 1409 },
  { sourceType: "financial_title", sourceId: "title-fuel", originalSource: { sourceType: "fuel_log", sourceId: "fuel-terms" }, amountCents: 12001 },
  { sourceType: "financial_title", sourceId: "title-rdv", originalSource: { sourceType: "expense_report", sourceId: "rdv" }, amountCents: 12019 },
];

function splitTotals(lines: readonly FleetConsumptionLine[]) {
  const totals = new Map<string, { cost: number; recovered: number }>();
  for (const { month, vehicleId, yardId, category, amountCents } of lines) {
    const key = `${month}/${vehicleId}/${yardId}`;
    const entry = totals.get(key) ?? { cost: 0, recovered: 0 };
    entry[category] += amountCents;
    totals.set(key, entry);
  }
  return totals;
}

test("F6: classifica cada origem em centavos e mantém o recuperado separado", () => {
  const lines = classifyFleetConsumption(sample);
  assert.deepEqual(new Map(lines.map(({ sourceType, sourceId, category, amountCents }) => [
    `${sourceType}/${sourceId}`, { category, amountCents },
  ])), new Map([
    ["fuel_log/fuel-terms", { category: "cost", amountCents: 12001 }],
    ["fuel_log/fuel-cash", { category: "cost", amountCents: 2102 }],
    ["fuel_log/fuel-card", { category: "cost", amountCents: 3153 }],
    ["fuel_log/fuel-tank", { category: "cost", amountCents: 4024 }],
    ["fuel_log/fuel-employee", { category: "cost", amountCents: 5005 }],
    ["maintenance_order/repair", { category: "cost", amountCents: 9003 }],
    ["expense_report_item/rdv-damage", { category: "cost", amountCents: 6107 }],
    ["expense_report_item/rdv-fee", { category: "cost", amountCents: 907 }],
    ["driver_recovery/damage-discount", { category: "recovered", amountCents: 1409 }],
  ]));
  assert.equal(lines.length, 9);
});

test("F6: permutar as origens mantém os totais por mês, viatura e pátio", () => {
  const expected = new Map([
    ["2026-06/van-a/north", { cost: 21280, recovered: 0 }],
    ["2026-07/van-a/north", { cost: 907, recovered: 0 }],
    ["2026-07/van-b/south", { cost: 20115, recovered: 1409 }],
  ]);
  for (const sources of [sample, [...sample].reverse(), [...sample.slice(5), ...sample.slice(0, 5)]]) {
    const totals = splitTotals(classifyFleetConsumption(sources));
    assert.deepEqual(totals, expected);
    const grossCents = [...totals.values()].reduce((sum, row) => sum + row.cost, 0);
    const recoveredCents = [...totals.values()].reduce((sum, row) => sum + row.recovered, 0);
    assert.equal(grossCents, 42302);
    assert.equal(recoveredCents, 1409);
    assert.equal(grossCents - recoveredCents, 40893);
  }
});

test("F6: combustível do RDV pertence ao abastecimento mesmo fora do recorte", () => {
  assert.deepEqual(classifyFleetConsumption([rdvFuel]), []);
});

test("T-F6-CUSTO: a leitura soma os gastos uma vez e conserva centro e recuperado", () => {
  assert.equal(typeof fleetConsumption.summarizeFleetConsumption, "function");
  const result = fleetConsumption.summarizeFleetConsumption(sample);
  assert.equal(result.costCents, 42302);
  assert.equal(result.recoveredCents, 1409);
  assert.equal(result.netCents, 40893);
  assert.deepEqual(result.groups.find((row) => row.vehicleId === "van-b"), {
    month: "2026-07", vehicleId: "van-b", yardId: "south",
    costCents: 20115, recoveredCents: 1409, netCents: 18706,
  });
});

test("T-F6-CUSTO-DIMENSOES: os recortes preservam centavos e entregam os rótulos da origem", () => {
  assert.equal(typeof fleetConsumption.groupFleetCost, "function");
  assert.equal(typeof fleetConsumption.fleetCostDetails, "function");
  const { groups } = fleetConsumption.summarizeFleetConsumption(sample);
  const byVehicle = fleetConsumption.groupFleetCost(groups, "vehicleId", new Map([["van-a", "ABC1D23"], ["van-b", "GTF4K18"]]));
  const byYard = fleetConsumption.groupFleetCost(groups, "yardId", new Map([["north", "Norte"], ["south", "Sul"]]));
  assert.deepEqual(byVehicle.map(({ label, costCents, recoveredCents, netCents }) => [label, costCents, recoveredCents, netCents]), [
    ["ABC1D23", 22187, 0, 22187], ["GTF4K18", 20115, 1409, 18706],
  ]);
  assert.deepEqual(byYard.map(({ label, costCents, recoveredCents, netCents }) => [label, costCents, recoveredCents, netCents]), [
    ["Norte", 22187, 0, 22187], ["Sul", 20115, 1409, 18706],
  ]);
  const details = fleetConsumption.fleetCostDetails(sample);
  assert.deepEqual(details.byType.map(({ id, costCents }) => [id, costCents]), [
    ["fuel_log", 26285], ["maintenance_order", 9003], ["expense_report_item", 7014],
  ]);
  assert.equal(details.lines.some(({ sourceId }) => sourceId === "rdv-fuel"), false);
});

test("T-F6-CUSTO-TIPOS: multa, prêmio e pedágio entram uma vez na origem correspondente", () => {
  const facts: readonly FleetConsumptionSource[] = [
    { ...juneNorth, sourceType: "fine", sourceId: "fine", amountCents: 5012 },
    { ...juneNorth, sourceType: "insurance_policy", sourceId: "premium", amountCents: 22510 },
    { ...juneNorth, sourceType: "expense_report_item", sourceId: "toll", amountCents: 901, toll: true },
    { ...juneNorth, sourceType: "driver_recovery", sourceId: "fine-settled", amountCents: 4000 },
    { sourceType: "financial_title", sourceId: "payable-fine", originalSource: { sourceType: "fine", sourceId: "fine" }, amountCents: 5012 },
  ];
  const summary = fleetConsumption.summarizeFleetConsumption(facts);
  const { byType } = fleetConsumption.fleetCostDetails(facts);
  assert.deepEqual(byType, [
    { id: "fine", label: "Multa", costCents: 5012 },
    { id: "insurance_policy", label: "Seguro", costCents: 22510 },
    { id: "toll", label: "Pedágio", costCents: 901 },
  ]);
  assert.equal(summary.costCents, 28423);
  assert.equal(summary.recoveredCents, 4000);
  assert.equal(summary.netCents, 24423);
});
