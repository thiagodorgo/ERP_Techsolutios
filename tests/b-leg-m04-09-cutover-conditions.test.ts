import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateFinancialCutover,
  FINANCIAL_CUTOVER_CONDITIONS,
  type FinancialCutoverConditionId,
  readFinancialCutoverFacts,
  unprovenFinancialCutoverConditions,
} from "../src/modules/legacy-import/financial-cutover-gate.js";
import {
  FINANCIAL_CUTOVER_BLOCKER_CODES,
  FINANCIAL_CUTOVER_EVIDENCE_SECTIONS,
  FINANCIAL_CUTOVER_STATES,
  type FinancialCutoverContext,
  type FinancialCutoverEvidence,
} from "../src/modules/legacy-import/financial-cutover.types.js";
import {
  acceptEveryDifference,
  CUTOVER_CONTEXT,
  cutoverEvidence,
  finalPackage,
  withMoney,
} from "./helpers/m04-financial-cutover-evidence.js";

type Charge = FinancialCutoverEvidence["openChargesAtCutover"][number];
type Change = (evidence: FinancialCutoverEvidence) => void;

const charge = (change: Partial<Charge>): Change => (evidence) => {
  evidence.approvedInventory.openCharges = [{ obligationKey: "ob-1", instrumentKey: "instr-1" }];
  evidence.openChargesAtCutover = [{
    obligationKey: "ob-1", instrumentKey: "instr-1", currency: "BRL", balanceCents: "500", cancelOutcome: "CONFIRMED",
    canceled: false, cancelEvidenceRef: "ev-1", reissueLinked: true, riskListed: false, dailyStatementCovered: true, ...change,
  }];
};
const media = (requiredForCutover: boolean): Change => (evidence) => {
  evidence.snapshot.media = [{ referenceKey: "m-1", objectPresent: false, requiredForCutover }];
  evidence.approvedInventory.mediaReferences = ["m-1"];
  evidence.mediaRequests = [{ referenceKey: "m-1", requestRef: "pedido-1", dueAt: "2027-01-15" }];
};
const fiscal = (targetCount: number): Change => (evidence) => {
  evidence.snapshot.fiscal = [{ documentKey: "nf-1", type: "nfs", series: "S1", status: "ok", sourceCount: 1, targetCount }];
  evidence.approvedInventory.fiscalDocuments = ["nf-1"];
};
const oneCent = withMoney({ process: "proc-1", field: "calculated", source: "1", target: "0" });

/**
 * Retira só a prova de cada condição. A lista abaixo é conferida contra a do produto: condição nova
 * sem caso, ou caso sem condição, deixa a suíte vermelha. `also` nomeia o que cai junto por depender
 * da mesma prova.
 */
type Withheld = {
  readonly base?: readonly Change[];
  readonly remove?: Change;
  readonly context?: Partial<FinancialCutoverContext>;
  readonly also?: readonly FinancialCutoverConditionId[];
};
const CASES: Record<Exclude<FinancialCutoverConditionId, "raw-blockers-known">, Withheld> = {
  "run-context": { context: { publicRunId: "" } },
  "evidence-closed": { remove: (e) => { Object.assign(e, { extra: 1 }); } },
  "witness-matches": { remove: (e) => { e.reconciliationWitness.integritySha256 = "0".repeat(64); } },
  "witness-fresh": { remove: (e) => { e.reconciliationWitness.generateOutcome = "failed"; } },
  "counts-closed": {
    remove: (e) => {
      e.snapshot.tables[0]!.sourceKeys.push("orig-3");
      e.destinations.tables[0]!.sourceKeys.push("orig-3");
      e.destinations.tables[0]!.workKeys.push("orig-3");
    },
    also: ["partition-exact"],
  },
  "geography-closed": {
    remove: (e) => {
      e.snapshot.geography = [{ sourceTable: "patios", sourceKey: "p-1", field: "uf", sourceValue: "SP", targetValue: "RJ" }];
    },
  },
  "fiscal-inventory": { base: [fiscal(1)], remove: (e) => { e.approvedInventory.fiscalDocuments = []; } },
  "fiscal-closed": { base: [fiscal(1)], remove: fiscal(0) },
  "parity-inventory": { remove: (e) => { e.approvedInventory.parityReports.push("rel-2"); } },
  "parity-reproduced": { remove: (e) => { e.parityCompositions = []; } },
  "media-inventory": { base: [media(false)], remove: (e) => { e.approvedInventory.mediaReferences = []; } },
  "media-requested": { base: [media(false)], remove: (e) => { e.mediaRequests = []; } },
  "media-present": { base: [finalPackage, media(false)], remove: media(true) },
  "partition-exact": { remove: (e) => { e.destinations.tables[0]!.workKeys = []; } },
  "archive-covered": { remove: (e) => { e.destinations.archive[0]!.verified = false; } },
  "holds-accounted": {
    remove: (e) => {
      e.holds.push({
        sourceTable: "legacy_fin_contas", sourceKey: "orig-9", reference: "h1", reasonCode: "r1",
        ownerRef: "resp", dueAt: "2027-01-15", blocksCutover: false,
      });
    },
  },
  "holds-do-not-block": {
    base: [holdOrigin(false)],
    remove: holdOrigin(true),
  },
  "money-groups-match": { remove: (e) => { e.moneyGroups.pop(); } },
  "money-differences-accepted": { base: [oneCent, acceptEveryDifference], remove: (e) => { e.moneyAcceptances = []; } },
  "money-explained-in-engine": { base: [oneCent, acceptEveryDifference], remove: (e) => { e.snapshot.moneyExplanations = []; } },
  "settlements-not-repeated": {
    remove: (e) => { e.snapshot.money.push(structuredClone(e.snapshot.money[0]!)); },
    also: ["money-groups-match", "effects-cover-paid", "parity-reproduced"],
  },
  "effects-single": { remove: (e) => { e.financialEffects[0]!.titleCount = 2; } },
  "effects-cover-paid": { remove: (e) => { e.financialEffects = []; } },
  "payout-single": { remove: (e) => { e.financialEffects[0]!.payoutSetCount = 2; } },
  "charge-inventory": { base: [charge({})], remove: (e) => { e.openChargesAtCutover = []; } },
  "charge-risk-listed": {
    base: [charge({ cancelOutcome: "REFUSED_OR_UNPROVEN", riskListed: true })],
    remove: (e) => { e.openChargesAtCutover[0]!.riskListed = false; },
  },
  "charge-cancel-witnessed": { base: [charge({})], remove: charge({ cancelEvidenceRef: " " }) },
  "charge-reissued-once": { base: [charge({})], remove: charge({ reissueLinked: false }) },
  "charge-statement-covered": { base: [charge({})], remove: charge({ dailyStatementCovered: false }) },
  "acceptance-inventory": { remove: (e) => { e.acceptances.pop(); } },
  "acceptances-at-head": { remove: (e) => { e.acceptances[0]!.status = "blocked"; } },
  "areas-signed": { base: [finalPackage], remove: (e) => { e.areaSignoffs.pop(); } },
  "gateway-credential-removed": { remove: (e) => { e.gatewayProbe.credentialRemoved = false; } },
  "gateway-not-called": { remove: (e) => { e.gatewayProbe.importerOldGatewayCalls = 1; } },
  "route-inventory": { remove: (e) => { e.routeAtomicity = []; } },
  "routes-atomic": { remove: (e) => { e.routeAtomicity[0]!.afterSha256 = "0".repeat(64); } },
  "screen-inventory": { remove: (e) => { e.screenMatrix = []; } },
  "screens-proved": { remove: (e) => { e.screenMatrix[0]!.respectsActorAccessUnit = false; } },
  "appearance-a": { remove: (e) => { e.screenMatrix[0]!.appearances = ["B", "C"]; } },
  "appearance-b": { remove: (e) => { e.screenMatrix[0]!.appearances = ["A", "C"]; } },
  "appearance-c": { remove: (e) => { e.screenMatrix[0]!.appearances = ["A", "B"]; } },
  "print-inventory": { remove: (e) => { e.printParity = []; } },
  "prints-match": { remove: (e) => { e.printParity[0]!.fields.reverse(); } },
  "rehearsal-count": { base: [finalPackage], remove: (e) => { e.rehearsals.pop(); } },
  "rehearsals-distinct": { base: [finalPackage], remove: (e) => { e.rehearsals[1]!.environment = "desc-1"; } },
  "rehearsals-ordered": { base: [finalPackage], remove: (e) => { e.rehearsals[1]!.endedAt = e.rehearsals[1]!.startedAt; } },
  "rehearsals-timed": {
    base: [finalPackage],
    remove: (e) => { Object.assign(e.rehearsals[1]!, { startedAt: "2026-12-22T02:59:59.999Z" }); },
  },
  "rehearsal-capacity": { remove: (e) => { e.rehearsals[0]!.capacityPercent = 149; } },
  "rehearsal-frozen": { remove: (e) => { e.rehearsals[0]!.freezeConfirmed = false; } },
  "restore-measured": { remove: (e) => { e.rehearsals[0]!.restoreSeconds = 0; } },
  "restore-faithful": { remove: (e) => { e.rehearsals[0]!.rollbackSha256 = "0".repeat(64); } },
  "post-open-recovered": { remove: (e) => { e.rehearsals[0]!.postOpenFactsRecoveredOnce = false; } },
  "cloud-key-rotated": { remove: (e) => { e.legacyCloudKeyRotated.confirmed = false; } },
};

function holdOrigin(blocksCutover: boolean): Change {
  return (evidence) => {
    Object.assign(evidence.snapshot.tables[0]!, { preservedKeys: [], heldKeys: ["orig-1"] });
    Object.assign(evidence.destinations.tables[0]!, { workKeys: [], holdKeys: ["orig-1"] });
    evidence.holds = [{
      sourceTable: "legacy_fin_contas", sourceKey: "orig-1", reference: "h1", reasonCode: "r1",
      ownerRef: "resp", dueAt: "2027-01-15", blocksCutover,
    }];
  };
}

const unprovenIds = (evidence: unknown, context: FinancialCutoverContext = CUTOVER_CONTEXT) =>
  unprovenFinancialCutoverConditions(readFinancialCutoverFacts(evidence, context)).map((condition) => condition.id);

test("a lista de condições é fechada: identificador único, código público usado e todo estado coberto", () => {
  const ids = FINANCIAL_CUTOVER_CONDITIONS.map((condition) => condition.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...Object.keys(CASES), "raw-blockers-known"].sort(), [...ids].sort());
  assert.deepEqual(
    [...new Set(FINANCIAL_CUTOVER_CONDITIONS.map((condition) => condition.code))].sort(),
    [...FINANCIAL_CUTOVER_BLOCKER_CODES].sort(),
  );
  assert.deepEqual(
    [...new Set(FINANCIAL_CUTOVER_CONDITIONS.map((condition) => condition.state))].sort(),
    [...FINANCIAL_CUTOVER_STATES].sort(),
  );
});

for (const condition of FINANCIAL_CUTOVER_CONDITIONS) {
  if (condition.id === "raw-blockers-known") continue;
  const { base = [], remove, context, also = [] } = CASES[condition.id];
  test(`sem a prova de ${condition.id} o corte bloqueia com ${condition.code}`, () => {
    assert.deepEqual(unprovenIds(cutoverEvidence(...base)), [], "controle com a prova presente");

    const withheld = cutoverEvidence(...base, ...(remove ? [remove] : []));
    const runContext = { ...CUTOVER_CONTEXT, ...context };
    assert.deepEqual([...unprovenIds(withheld, runContext)].sort(), [condition.id, ...also].sort());

    const report = evaluateFinancialCutover(withheld, runContext);
    assert.equal(report.overall, "blocked");
    assert.equal(report.states[condition.state], "blocked");
    assert.ok(report.blockers.includes(condition.code));
  });
}

test("código novo do motor, sem tratamento, bloqueia com CUTOVER_RAW_UNKNOWN", () => {
  const facts = readFinancialCutoverFacts(cutoverEvidence(), CUTOVER_CONTEXT);
  const { report } = facts;
  const future = { ...report, blockers: [{ code: "FUTURE_CODE", dimension: "x" }] } as unknown as typeof report;
  const unproven = unprovenFinancialCutoverConditions({
    evidence: facts.evidence, context: facts.context, evidenceIsClosed: facts.evidenceIsClosed, report: future,
  });
  assert.deepEqual(unproven.map((condition) => condition.id), ["raw-blockers-known"]);
});

test("toda seção ausente, nula, vazia ou de outro tipo bloqueia", () => {
  for (const section of Object.keys(FINANCIAL_CUTOVER_EVIDENCE_SECTIONS)) {
    for (const value of [undefined, null, "", 0, {}, "desconhecido"]) {
      const report = evaluateFinancialCutover({ ...cutoverEvidence(), [section]: value }, CUTOVER_CONTEXT);
      assert.equal(report.overall, "blocked", `${section}=${JSON.stringify(value)}`);
      assert.ok(report.blockers.includes("EVIDENCE_SHAPE"), section);
    }
  }
  for (const input of [undefined, null, [], {}, "x", 1]) {
    assert.equal(evaluateFinancialCutover(input, CUTOVER_CONTEXT).overall, "blocked");
  }
});

test("chave a mais em qualquer objeto da entrada bloqueia, e nenhuma chave obrigatória pode faltar", () => {
  const full = () => cutoverEvidence(finalPackage, oneCent, acceptEveryDifference, holdOrigin(false), charge({}), media(false), fiscal(1));
  assert.deepEqual(unprovenIds(full()), []);

  const paths: (readonly (string | number)[])[] = [];
  const walk = (value: unknown, path: readonly (string | number)[]) => {
    if (value === null || typeof value !== "object") return;
    if (!Array.isArray(value)) paths.push(path);
    for (const [key, item] of Object.entries(value)) walk(item, [...path, key]);
  };
  walk(full(), []);
  const at = (root: unknown, path: readonly (string | number)[]) =>
    path.reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], root) as Record<string, unknown>;

  assert.ok(paths.length > 40, `objetos percorridos: ${paths.length}`);
  for (const path of paths) {
    const extra = full();
    at(extra, path).chaveExtra = "x";
    assert.ok(unprovenIds(extra).includes("evidence-closed"), `chave extra em ${path.join(".")}`);
    for (const key of Object.keys(at(full(), path))) {
      if (key === "moneyExplanations") continue; // Única opcional presente; o motor cobra a falta dela.
      const missing = full();
      delete at(missing, path)[key];
      assert.ok(unprovenIds(missing).includes("evidence-closed"), `falta ${[...path, key].join(".")}`);
    }
  }
});

test("assinaturas das áreas: cada regra do pacote final", () => {
  const cases: Record<string, Change> = {
    "assinada pelo executor": (e) => { e.areaSignoffs[1]!.ownerRef = "executor-opaque"; },
    "financeiro por quem não foi designado": (e) => { e.areaSignoffs[0]!.ownerRef = "outra-pessoa"; },
    "administrador no lugar da área": (e) => { e.areaSignoffs[3]!.ownerRef = "resp-dados"; },
    "consolidação antes das áreas": (e) => { e.areaSignoffs[3]!.acceptedAt = "2026-12-23T03:30:00.000Z"; },
    "assinada antes do fim do ensaio 2": (e) => { e.areaSignoffs[0]!.acceptedAt = "2026-12-23T00:59:59.999Z"; },
    "assinada depois do relatório": (e) => { e.areaSignoffs[3]!.acceptedAt = "2026-12-30T12:00:00.001Z"; },
    "área repetida": (e) => { e.areaSignoffs[1]!.area = "finance"; e.areaSignoffs[1]!.ownerRef = "designee-opaque"; },
  };
  for (const [name, change] of Object.entries(cases)) {
    assert.deepEqual(unprovenIds(cutoverEvidence(finalPackage, change)), ["areas-signed"], name);
  }
});
