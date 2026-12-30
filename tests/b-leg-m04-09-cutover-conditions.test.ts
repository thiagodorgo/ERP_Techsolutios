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
const geography = (targetValue: string): Change => (evidence) => {
  evidence.snapshot.geography = [{ sourceTable: "patios", sourceKey: "p-1", field: "uf", sourceValue: "SP", targetValue }];
};
/** Nota no relatório exige a tabela de notas no acervo; sem ela a volta não teria o que reler. */
const fiscal = (targetCount: number): Change => (evidence) => {
  if (evidence.snapshot.tables.length === 1) {
    const [sourceTable, sourceKey] = ["m10_notas_fiscais", "nota-1"];
    evidence.snapshot.tables.push({ sourceTable, sourceKeys: [sourceKey], preservedKeys: [sourceKey], heldKeys: [], structureOnlyKeys: [] });
    evidence.destinations.tables.push({ sourceTable, sourceKeys: [sourceKey], workKeys: [sourceKey], historyKeys: [], holdKeys: [], structureOnlyKeys: [] });
    evidence.destinations.archive.push({ sourceTable, sourceKey, sha256: "c".repeat(64), verified: true });
    evidence.approvedInventory.sourceTables.push(sourceTable);
  }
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
  "geography-closed": { base: [geography("SP")], remove: geography("RJ") },
  "fiscal-inventory": { base: [fiscal(1)], remove: (e) => { e.approvedInventory.fiscalDocuments = []; } },
  "fiscal-closed": { base: [fiscal(1)], remove: fiscal(0) },
  "parity-inventory": { remove: (e) => { e.approvedInventory.parityReports.push("rel-2"); } },
  "return-can-reread": { remove: (e) => {
    for (const list of [e.snapshot.parity, e.parityCompositions]) list[0]!.reportCode = "rel-1";
    e.approvedInventory.parityReports = ["rel-1"];
  } },
  "parity-reproduced": { remove: (e) => { e.parityCompositions = []; } },
  "media-inventory": { base: [media(false)], remove: (e) => { e.approvedInventory.mediaReferences = []; } },
  "media-requested": { base: [media(false)], remove: (e) => { e.mediaRequests = []; } },
  "media-present": { base: [finalPackage, media(false)], remove: media(true) },
  "partition-exact": { remove: (e) => { e.destinations.tables[0]!.workKeys = []; } },
  "archive-covered": { remove: (e) => { e.destinations.archive[0]!.verified = false; } },
  "holds-accounted": {
    remove: (e) => {
      e.holds.push({
        sourceTable: "m10_pagamentos", sourceKey: "orig-9", reference: "h1", reasonCode: "r1",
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
      sourceTable: "m10_pagamentos", sourceKey: "orig-1", reference: "h1", reasonCode: "r1",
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
  const full = () => cutoverEvidence(finalPackage, oneCent, acceptEveryDifference, holdOrigin(false), charge({}), media(false), fiscal(1), geography("SP"));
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
      const missing = full();
      delete at(missing, path)[key];
      // As duas opcionais do retrato mudam o relatório do motor: a falta aparece no testemunho.
      const expected = key === "moneyExplanations" || key === "geography" ? "witness-matches" : "evidence-closed";
      assert.ok(unprovenIds(missing).includes(expected), `falta ${[...path, key].join(".")}`);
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

test("cada regra interna de uma condição bloqueia sozinha", () => {
  type Rule = readonly [name: string, id: FinancialCutoverConditionId, base: readonly Change[], change: Change];
  const accepted = [oneCent, acceptEveryDifference] as const;
  const signer = (actorId: string): Change => (e) => { Object.assign(e.moneyAcceptances[0]!, { actorId, acceptedByRef: actorId }); };
  const secondAcceptance = "acc-m04";
  const rules: readonly Rule[] = [
    ["resultado anterior à tentativa", "witness-fresh", [], (e) => { e.reconciliationWitness.generatedAtMs = 999; }],
    ["resultado posterior à leitura", "witness-fresh", [], (e) => { e.reconciliationWitness.generatedAtMs = 2001; }],
    ["signatário não designado", "money-differences-accepted", accepted, signer("outra-pessoa")],
    ["autoaceite do executor designado", "money-differences-accepted", accepted, (e) => {
      signer("executor-opaque")(e);
      e.reconciliationWitness.financeDesigneeId = "executor-opaque";
    }],
    ["signatário sem permissão no ato", "money-differences-accepted", accepted, (e) => {
      e.reconciliationWitness.canAcceptFinancialDifferenceAtAct = false;
    }],
    ["centavo de origem", "money-groups-match", [], (e) => { e.moneyGroups[0]!.sourceCents = "1001"; }],
    ["centavo de destino", "money-groups-match", [], (e) => { e.moneyGroups[0]!.targetCents = "1001"; }],
    ["diferença declarada", "money-groups-match", [], (e) => { e.moneyGroups[0]!.differenceCents = "1"; }],
    ["duas referências para o mesmo grupo", "money-groups-match", [], (e) => { e.moneyGroups[0]!.groupRef = "g2"; }],
    ["a mesma referência para dois grupos", "money-groups-match",
      [withMoney({ process: "p1", field: "net", source: "1", target: "1" }, { process: "p2", field: "net", source: "1", target: "1" })],
      (e) => { for (const group of e.moneyGroups) group.groupRef = "g1"; }],
    ["título duplicado", "effects-single", [], (e) => { e.financialEffects[0]!.entryCount = 2; }],
    ["repasse ausente", "payout-single", [], (e) => { e.financialEffects[0]!.payoutSetCount = 0; }],
    ["efeito de assentamento desconhecido", "effects-cover-paid", [], (e) => {
      e.financialEffects.push({ ...e.financialEffects[0]!, settlementKey: "set-9" });
    }],
    ["quitada antes do corte e reemitida", "charge-reissued-once", [charge({ balanceCents: "0", reissueLinked: false })],
      (e) => { e.openChargesAtCutover[0]!.reissueLinked = true; }],
    ["original de outra tabela", "archive-covered", [], (e) => { e.destinations.archive[0]!.sourceTable = "outra"; }],
    ["original sobrando", "archive-covered", [], (e) => { e.destinations.archive.push({ ...e.destinations.archive[0]!, sourceKey: "orig-9" }); }],
    ["aceite repetido com outro identificador", "acceptance-inventory", [], (e) => {
      e.acceptances.push({ ...e.acceptances[0]!, id: "acc-extra" });
    }],
    ["identificador de aceite repetido", "acceptance-inventory", [], (e) => { e.acceptances[0]!.id = secondAcceptance; }],
    ["módulo exigido fora do inventário", "acceptance-inventory", [], (e) => {
      e.acceptances.pop();
      e.approvedInventory.acceptances.pop();
    }],
    ["aceite em outro head", "acceptances-at-head", [], (e) => { e.acceptances[0]!.head = "0".repeat(40); }],
    ["prova do servidor", "screens-proved", [], (e) => { e.screenMatrix[0]!.serverProved = false; }],
    ["prova da tela", "screens-proved", [], (e) => { e.screenMatrix[0]!.uiProved = false; }],
    ["textos fixos do impresso", "prints-match", [], (e) => { e.printParity[0]!.titlesAndFixedTextsMatch = false; }],
    ["disposição do impresso", "prints-match", [], (e) => { e.printParity[0]!.layoutMatch = false; }],
    ["dois ensaios no modo do primeiro", "rehearsal-count", [], (e) => {
      e.rehearsals.push({ ...e.rehearsals[0]!, id: "reh-2", environment: "desc-2", startedAt: "2026-12-23T00:00:00.000Z", endedAt: "2026-12-23T01:00:00.000Z" });
    }],
    ["mesmo identificador de ensaio", "rehearsals-distinct", [finalPackage], (e) => { e.rehearsals[1]!.id = "reh-1"; }],
    ["ensaios sobrepostos", "rehearsals-ordered", [finalPackage], (e) => { e.rehearsals[0]!.endedAt = "2026-12-23T00:00:00.001Z"; }],
    ["ensaio terminado depois do relatório", "rehearsals-timed", [], (e) => { e.rehearsals[0]!.endedAt = "2026-12-30T12:00:00.001Z"; }],
    ["pós-abertura sem tempo medido", "restore-measured", [], (e) => { e.rehearsals[0]!.postOpenSeconds = 0; }],
    ["rotação no instante do ensaio", "cloud-key-rotated", [], (e) => { e.legacyCloudKeyRotated.effectiveAt = e.rehearsals[0]!.startedAt; }],
    ["rotação por outro emissor", "cloud-key-rotated", [], (e) => { e.legacyCloudKeyRotated.emittedByRef = "outra-pessoa"; }],
    ["versão repetida", "evidence-closed", [], (e) => { e.transformerVersions.push("transformers@1"); }],
  ];
  for (const [name, id, base, change] of rules) {
    assert.deepEqual(unprovenIds(cutoverEvidence(...base)), [], `controle: ${name}`);
    assert.deepEqual(unprovenIds(cutoverEvidence(...base, change)), [id], name);
  }
});

test("assentamento repetido ou divergente na apuração M03 bloqueia", () => {
  const fact = {
    obligationKey: "ob-1", settlementKey: "set-1", currency: "BRL", process: "p1", account: "c1", month: "2026-11",
    beneficiary: "b1", state: "paid",
    amounts: { calculatedCents: "1", chargedCents: "1", paidCents: "1", refundedCents: "0", netCents: "1", balanceCents: "0" },
  };
  const m03 = (source: readonly (typeof fact)[]): Change => (e) => { e.snapshot.m03Money = { source: [...source], target: [fact] }; };
  assert.deepEqual(unprovenIds(cutoverEvidence(m03([fact]))), []);
  assert.deepEqual(unprovenIds(cutoverEvidence(m03([fact, fact]))), ["settlements-not-repeated"]);
  const diverged = { ...fact, amounts: { ...fact.amounts, paidCents: "2" } };
  assert.deepEqual(unprovenIds(cutoverEvidence(m03([diverged]))), ["money-explained-in-engine"]);
});

test("duas esperas não compartilham a mesma referência", () => {
  const two: Change = (e) => {
    Object.assign(e.snapshot.tables[0]!, { sourceKeys: ["k1", "k2"], preservedKeys: [], heldKeys: ["k1", "k2"], structureOnlyKeys: [] });
    Object.assign(e.destinations.tables[0]!, { sourceKeys: ["k1", "k2"], workKeys: [], holdKeys: ["k1", "k2"], structureOnlyKeys: [] });
    const [original] = e.destinations.archive;
    e.destinations.archive = ["k1", "k2"].map((sourceKey) => ({ ...original!, sourceKey }));
    e.holds = ["k1", "k2"].map((sourceKey) => ({
      sourceTable: "m10_pagamentos", sourceKey, reference: `h-${sourceKey}`, reasonCode: "r1", ownerRef: "resp",
      dueAt: "2027-01-15", blocksCutover: false,
    }));
  };
  assert.deepEqual(unprovenIds(cutoverEvidence(two)), []);
  assert.deepEqual(unprovenIds(cutoverEvidence(two, (e) => { e.holds[1]!.reference = "h-k1"; })), ["holds-accounted"]);
});
