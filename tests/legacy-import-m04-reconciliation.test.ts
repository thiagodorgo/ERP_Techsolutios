import assert from "node:assert/strict";
import test from "node:test";

import { legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import { reconcileM04Money } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { M04ReconciliationMoneyEffect } from "../src/modules/legacy-import/reconciliation.types.js";

const sourceSystem = "patio_legacy";
const patio = ["conta_corrente", "origem privada pátio 01"] as const;
const gestor = ["conta_corrente", "origem privada gestor 01"] as const;
const base: M04ReconciliationMoneyEffect = {
  origin: legacyM04RowOrigin("contas", "origem privada conta 01", sourceSystem),
  effect: "obligation",
  account: "conta privada",
  status: "open",
  currency: "BRL",
  month: "2026-12",
  process: "processo privado",
  yard: "pátio privado",
  branch: "filial privada",
  cents: "9007199254740993",
};

test("T-38: totais conta/período/status em centavos e um efeito por par", () => {
  const pair = { ...base, origin: { sourceSystem, members: [patio, gestor] as const }, cents: "7" };
  const settlement = { ...pair, effect: "settlement", status: "paid" } as const;
  const reversed = { ...pair, origin: { sourceSystem, members: [gestor, patio] as const } };
  const report = reconcileM04Money([base, pair, settlement], [settlement, reversed, base]);

  assert.equal(report.status, "ready");
  assert.equal(report.sourceEffects, 3);
  assert.equal(report.targetEffects, 3);
  assert.deepEqual(report.totals.map(({ sourceCents, targetCents, differenceCents }) =>
    [sourceCents, targetCents, differenceCents]).sort(), [["7", "7", "0"], ["9007199254741000", "9007199254741000", "0"]]);
  assert.equal(report.integritySha256, reconcileM04Money([settlement, pair, base], [base, pair, settlement]).integritySha256);
});

test("T-39: um centavo inexplicado ou compensado entre origens bloqueia", () => {
  const second = { ...base, origin: legacyM04RowOrigin("contas", "origem privada conta 02", sourceSystem), cents: "8" };
  const delta = reconcileM04Money([base], [{ ...base, cents: "9007199254740994" }]);

  assert.equal(delta.status, "blocked");
  assert.deepEqual(delta.blockers, ["M04_MONEY_UNEXPLAINED"]);
  assert.equal(delta.totals[0]?.differenceCents, "1");

  const offsets = reconcileM04Money([base, second], [{ ...base, cents: "9007199254740994" }, { ...second, cents: "7" }]);
  assert.equal(offsets.totals[0]?.differenceCents, "0");
  assert.equal(offsets.status, "blocked");
  assert.equal(offsets.differences, 2);
  assert.equal(reconcileM04Money([base], []).status, "blocked");
  assert.equal(reconcileM04Money([], []).status, "blocked");
});

test("T-39: duas representações do mesmo membro não podem certificar paridade", () => {
  const pair = { ...base, origin: { sourceSystem, members: [patio, gestor] as const } };
  const half = { ...base, origin: legacyM04RowOrigin(...patio, sourceSystem) };
  assert.throws(() => reconcileM04Money([pair], [pair, half]), /m04_money_duplicate_origin/);
});

test("T-40: o agregado não publica referências operacionais, origem ou conta brutas", () => {
  const report = reconcileM04Money([base], [{ ...base, cents: "1" }]);
  assert.equal(JSON.stringify(report).includes("privad"), false);
  assert.match(report.integritySha256, /^[0-9a-f]{64}$/);
});

test("T-65: paridade de centavos não cobre vínculo de conta, processo, pátio ou filial perdido", () => {
  for (const [field, different] of [
    ["account", "outra conta"], ["process", undefined], ["yard", undefined], ["branch", undefined],
    ["month", "2026-11"], ["status", "paid"],
  ] as const) {
    const report = reconcileM04Money([base], [{ ...base, [field]: different }]);
    assert.equal(report.status, "blocked", field);
    assert.equal(report.differences, 1, field);
  }
});
