import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { M03ReconciliationMoneyFact } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

const fact: M03ReconciliationMoneyFact = {
  obligationKey: "obrigação privada",
  settlementKey: "perna 01",
  currency: "BRL",
  process: "processo privado",
  account: "conta privada",
  month: "2026-12",
  beneficiary: "beneficiário privado",
  state: "open",
  amounts: {
    calculatedCents: "9007199254740993",
    chargedCents: "100",
    paidCents: "0",
    refundedCents: "0",
    netCents: "0",
    balanceCents: "100",
  },
};

function snapshot(source: M03ReconciliationMoneyFact[], target: M03ReconciliationMoneyFact[]) {
  return { ...syntheticReconciliationSnapshot(), m03Money: { source, target } };
}

test("T-11D-01: M03 fecha chaves e centavos por moeda, com duas pernas distintas", () => {
  const second = { ...fact, settlementKey: "perna 02" };
  const foreign = { ...fact, currency: "USD" };
  const report = reconcileLegacySnapshot(snapshot([fact, second, foreign], [foreign, second, fact]));

  assert.equal(report.status, "ready");
  assert.deepEqual(report.money.m03?.currencies.map(({ currency, totals }) => [currency, totals.calculated]), [
    ["BRL", { sourceCents: "18014398509481986", targetCents: "18014398509481986", differenceCents: "0" }],
    ["USD", { sourceCents: "9007199254740993", targetCents: "9007199254740993", differenceCents: "0" }],
  ]);
  assert.equal(reconcileLegacySnapshot(snapshot([fact], [{ ...fact, settlementKey: "perna diferente" }])).status, "blocked");
});

test("T-11D-02: duplicata idêntica ignora uma perna repetida; duplicata divergente recusa", () => {
  const report = reconcileLegacySnapshot(snapshot([fact, fact], [fact]));
  assert.equal(report.status, "ready");
  assert.equal(report.money.m03?.duplicateSettlementsIgnored, 1);
  assert.throws(() => reconcileLegacySnapshot(snapshot([fact, { ...fact, process: "outro" }], [fact])),
    { reason: "conflicting_duplicate_settlement" });
  const missingCurrency = { ...fact, currency: "" };
  assert.equal(reconcileLegacySnapshot(snapshot([missingCurrency], [missingCurrency])).status, "blocked");
  const unsafeJsonAmount = JSON.parse('{"calculatedCents":9007199254740993}');
  const malformed = { ...fact, amounts: { ...fact.amounts, ...unsafeJsonAmount } };
  const blocked = reconcileLegacySnapshot(snapshot([malformed], [malformed]));
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.money.m03?.incompleteFacts, 2);
});

test("T-11D-02: a mesma moeda indeterminada dos dois lados não certifica paridade", () => {
  for (const currency of ["ZZQ", ["BRL"]] as const) {
    const unverified = { ...fact, currency: currency as unknown as string };
    const report = reconcileLegacySnapshot(snapshot([unverified], [unverified]));

    assert.equal(report.status, "blocked", JSON.stringify(currency));
    assert.equal(report.money.m03?.incompleteFacts, 2);
    assert.deepEqual(report.money.m03?.currencies, []);
  }
  const validFund = { ...fact, currency: "CLF" };
  const report = reconcileLegacySnapshot(snapshot([validFund], [validFund]));
  assert.equal(report.status, "ready");
  assert.deepEqual(report.money.m03?.currencies.map(({ currency }) => currency), ["CLF"]);
});

test("T-11D-08: M03 bloqueia diferenças compensadas por grupo ou moeda mesmo fora de pago", () => {
  for (const [field, distinct] of [
    ["process", "outro"], ["obligationKey", "outra"], ["account", "outra"], ["month", "2026-11"],
    ["beneficiary", "outro"], ["state", "paid"], ["currency", "USD"],
  ] as const) {
    const second = { ...fact, settlementKey: "perna 02", [field]: distinct };
    const charged = (origin: M03ReconciliationMoneyFact, cents: string) =>
      ({ ...origin, amounts: { ...origin.amounts, chargedCents: cents } });
    const report = reconcileLegacySnapshot(snapshot([fact, second], [charged(fact, "98"), charged(second, "102")]));

    assert.equal(report.status, "blocked", field);
    assert.deepEqual(report.blockers.filter(({ dimension }) => dimension === "money.m03.group.charged")
      .map(({ differenceCents }) => differenceCents).sort(), ["-2", "2"], field);
    assert.equal(report.blockers.some(({ dimension }) => /^money\.m03\.currency\./.test(dimension)), field === "currency");
  }
});

test("T-11D-09: explicação de M14 não dispensa a paridade M03", () => {
  const input = snapshot([fact], [{ ...fact, amounts: { ...fact.amounts, paidCents: "1" } }]);
  input.money[0]!.target.paidCents = "999";
  input.moneyExplanations = [{ field: "paid", originalDifferenceCents: "1", justification: "Ajuste sintético", acceptedBy: "operador" }];

  const report = reconcileLegacySnapshot(input);
  assert.equal(report.status, "blocked");
  assert.equal(report.money.unexplainedDifferenceCents, "0");
  assert.deepEqual(report.blockers.find(({ dimension }) => dimension === "money.m03.currency.BRL.paid"), {
    code: "MONEY_UNEXPLAINED", dimension: "money.m03.currency.BRL.paid", differenceCents: "-1",
  });
});

test("T-11D-09 J2: a mesma liquidação fecha a paridade com centavos canônicos dos dois lados", () => {
  const canonical = {
    ...fact,
    amounts: { ...fact.amounts, refundedCents: "-100", netCents: "0" },
  };
  const padded = {
    ...canonical,
    amounts: {
      calculatedCents: "09007199254740993",
      chargedCents: "0100",
      paidCents: "00",
      refundedCents: "-0100",
      netCents: "-0",
      balanceCents: "0100",
    },
  };
  const input = snapshot([canonical], [canonical]);
  const control = reconcileLegacySnapshot(input);
  assert.equal(control.status, "ready");
  for (const [source, target] of [[canonical, padded], [padded, canonical]] as const) {
    const report = reconcileLegacySnapshot({ ...input, m03Money: { source: [source], target: [target] } });
    assert.equal(report.status, "ready", JSON.stringify(report.blockers));
    assert.equal(report.money.m03?.mismatchedSettlements, 0);
    assert.deepEqual(report, control);
  }
  const duplicate = reconcileLegacySnapshot({ ...input, m03Money: { source: [canonical, padded], target: [padded] } });
  assert.equal(duplicate.status, "ready");
  assert.equal(duplicate.money.m03?.duplicateSettlementsIgnored, 1);
});

test("J2: centavos inválidos são recusados e os demais campos de dinheiro são canônicos", () => {
  const input = snapshot([fact], [fact]);
  const original = input.money[0]!;
  input.money.push({
    ...original, source: { ...original.source, paidCents: "0" + original.source.paidCents },
    target: { ...original.target, paidCents: "0" + original.target.paidCents },
  });
  input.parity = [{ reportCode: "money", sourceCents: "-0", targetCents: "00" }];
  const report = reconcileLegacySnapshot(input);
  assert.equal(report.status, "ready");
  assert.equal(report.money.duplicateSettlementsIgnored, 1);
  assert.deepEqual(report.parity, [{ reportCode: "money", sourceCents: "0", targetCents: "0", differenceCents: "0" }]);

  for (const paidCents of [" 100", "100\n", "1e2", "1.00", "0x64", "", "+100"]) {
    const malformed = { ...fact, amounts: { ...fact.amounts, paidCents } };
    const money = { ...original, target: { ...original.target, paidCents } };
    const blocked = reconcileLegacySnapshot(snapshot([malformed], [fact]));
    assert.equal(blocked.status, "blocked", JSON.stringify(paidCents));
    assert.equal(blocked.money.m03?.incompleteFacts, 1);
    assert.throws(() => reconcileLegacySnapshot({ ...input, money: [money] }),
      { reason: "invalid_reconciliation_input" }, JSON.stringify(paidCents));
  }
});

test("T-11D-10 memória: relê estado e hash M03 com detalhe reservado ao leitor financeiro", async () => {
  const reader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
  const service = new LegacyReconciliationService(new InMemoryLegacyReconciliationRepository(), reader);
  const actor = {
    tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], explicitPermissions: true,
    permissions: ["legacy_import:read", "legacy_import:read_reconciliation"],
  } satisfies AuthenticatedActor;
  const finance: AuthenticatedActor = { ...actor, permissions: [...actor.permissions, "legacy_archive:read_financial"] };
  const input = snapshot([fact], []);
  const written = await service.generate(actor.tenantId, actor.userId, input);
  const common = await service.get(actor, input.batchId, written.version);
  const detailed = await service.get(finance, input.batchId);
  assert.equal(common.status, "blocked");
  assert.equal(common.integritySha256, written.integritySha256);
  assert.deepEqual(common.dimensions, {});
  assert.ok("money" in detailed.dimensions);
  assert.equal(JSON.stringify(detailed).includes("privad"), false);
});
