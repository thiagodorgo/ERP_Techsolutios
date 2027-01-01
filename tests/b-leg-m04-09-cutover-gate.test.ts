import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  evaluateFinancialCutover,
  financialCutoverPublicReportHash,
  isValidFinancialCutoverPublicReport,
} from "../src/modules/legacy-import/financial-cutover-gate.js";
import {
  FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS,
  type FinancialCutoverEvidence,
} from "../src/modules/legacy-import/financial-cutover.types.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import {
  acceptEveryDifference,
  CUTOVER_CONTEXT,
  cutoverEvidence,
  finalPackage,
  withMoney,
} from "./helpers/m04-financial-cutover-evidence.js";

const FIXTURE = JSON.parse(
  readFileSync(new URL("./fixtures/legacy-import/m04-financial-cutover-contract.json", import.meta.url), "utf8"),
) as FinancialCutoverEvidence;

const CONTEXT = CUTOVER_CONTEXT;
const ALLOWLIST = [...FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS].sort();

function evidence(overrides: Partial<FinancialCutoverEvidence> = {}): FinancialCutoverEvidence {
  return { ...FIXTURE, ...overrides };
}

const FIXTURE_ORIGIN = { sourceTable: FIXTURE.snapshot.tables[0]!.sourceTable, sourceKey: "orig-1" };

function evidenceWithSnapshot(
  snapshot: LegacyReconciliationSnapshot,
  overrides: Partial<FinancialCutoverEvidence> = {},
): FinancialCutoverEvidence {
  const report = reconcileLegacySnapshot(snapshot);
  return evidence({
    ...overrides,
    snapshot: snapshot as FinancialCutoverEvidence["snapshot"],
    reconciliationWitness: {
      ...FIXTURE.reconciliationWitness,
      batchId: snapshot.batchId,
      integritySha256: report.integritySha256,
    },
  });
}

test("T-01: gate verde reusa o motor M14 e devolve ready", () => {
  const result = evaluateFinancialCutover(evidence(), CONTEXT);
  assert.equal(result.overall, "ready");
  assert.deepEqual(result.blockers, []);
  assert.equal(result.oldGatewayCalls, 0);
  assert.equal(result.credentialRemoved, true);
  assert.equal(result.publicRunId, CONTEXT.publicRunId);
  for (const identifier of ["proc-1", "conta-1", "ben-1", "set-1", "orig-1"]) {
    assert.ok(!JSON.stringify(result).includes(identifier), identifier);
  }
  assert.equal(result.sourceRawDataPublished, false);
  assert.equal(result.mechanismApproved, true);
});

test("T-02: inventário incompleto ou head divergente bloqueia", () => {
  const noAcceptance = evidence({ acceptances: [] });
  assert.deepEqual(evaluateFinancialCutover(noAcceptance, CONTEXT).blockers, ["ACCEPTANCE_HEAD", "ACCEPTANCE_INVENTORY"]);

  const wrongHead = evidence({
    acceptances: [{ ...FIXTURE.acceptances[0]!, head: "0000000000000000000000000000000000000000" }],
  });
  assert.ok(evaluateFinancialCutover(wrongHead, CONTEXT).blockers.includes("ACCEPTANCE_HEAD"));
});

test("T-03: chave de origem em dois destinos bloqueia a partição", () => {
  const duplicated = evidence({
    destinations: {
      ...FIXTURE.destinations,
      tables: [
        {
          sourceTable: "m10_pagamentos",
          sourceKeys: ["orig-1", "orig-2"],
          workKeys: ["orig-1"],
          historyKeys: [],
          holdKeys: ["orig-1"],
          structureOnlyKeys: ["orig-2"],
        },
      ],
    },
  });
  assert.ok(evaluateFinancialCutover(duplicated, CONTEXT).blockers.includes("DESTINATION_PARTITION"));
});

test("T-04: diferença monetária exige aceite financeiro por grupo", () => {
  const difference = withMoney({ process: "proc-1", field: "calculated", source: "500", target: "400" });
  assert.ok(evaluateFinancialCutover(cutoverEvidence(difference), CONTEXT).blockers.includes("MONEY_ACCEPTANCE"));
  assert.equal(evaluateFinancialCutover(cutoverEvidence(difference, acceptEveryDifference), CONTEXT).overall, "ready");
});

test("T-14: evidência de grupo que não reconcilia com o total bloqueia", () => {
  const inconsistent = evidence({
    moneyGroups: [
      {
        groupRef: "g1",
        recordClass: "open",
        field: "paid",
        process: "proc-1",
        account: "conta-1",
        month: "2026-11",
        beneficiaryRef: "ben-1",
        sourceCents: "1",
        targetCents: "0",
        differenceCents: "1",
      },
    ],
  });
  assert.ok(evaluateFinancialCutover(inconsistent, CONTEXT).blockers.includes("GROUP_ATTRIBUTION"));
});

test("T-05: dupla receita e colisão de assentamento bloqueiam", () => {
  const twoEffects = evidence({
    financialEffects: [
      { settlementKey: "set-1", patio: "p1", gestor: "g1", titleCount: 2, entryCount: 1, payoutSetCount: 1 },
    ],
  });
  assert.ok(evaluateFinancialCutover(twoEffects, CONTEXT).blockers.includes("MULTIPLE_EFFECTS"));

  const duplicatePayout = evidence({
    financialEffects: [
      { settlementKey: "set-1", patio: "p1", gestor: "g1", titleCount: 1, entryCount: 1, payoutSetCount: 2 },
    ],
  });
  assert.ok(evaluateFinancialCutover(duplicatePayout, CONTEXT).blockers.includes("DUPLICATE_PAYOUT"));
});

test("T-06: espera sem dono, motivo ou prazo bloqueia", () => {
  const badHold = evidence({
    holds: [{ ...FIXTURE_ORIGIN, reference: "h1", reasonCode: "r1", ownerRef: "", dueAt: "2026-12-30", blocksCutover: true }],
  });
  assert.ok(evaluateFinancialCutover(badHold, CONTEXT).blockers.includes("HOLD_ACCOUNTABILITY"));
});

test("T-07: chamada ao gateway velho bloqueia; credencial removida é exigida", () => {
  const call = evidence({ gatewayProbe: { credentialRemoved: true, importerOldGatewayCalls: 1 } });
  assert.ok(evaluateFinancialCutover(call, CONTEXT).blockers.includes("IMPORTER_GATEWAY_CALL"));

  const credential = evidence({ gatewayProbe: { credentialRemoved: false, importerOldGatewayCalls: 0 } });
  assert.ok(evaluateFinancialCutover(credential, CONTEXT).blockers.includes("OLD_GATEWAY_ACTIVE"));
});

test("T-08: aparecimento C e prova servidor/UI por célula", () => {
  const semC = evidence({
    screenMatrix: [
      { category: "financeiro", screen: "FinanceiroPage", action: "view", permissionKey: "legacy:fin:read", serverProved: true, uiProved: true, appearances: ["A", "B"], respectsActorAccessUnit: true },
    ],
  });
  assert.ok(evaluateFinancialCutover(semC, CONTEXT).blockers.includes("APPEARANCE_C"));
});

test("T-09: ordem de campos do impresso é literal", () => {
  const inverted = evidence({
    printParity: [
      { document: "rel-financeiro", legacySource: "legado.pdf", fields: ["valor", "vencimento"], legacyFields: ["vencimento", "valor"], titlesAndFixedTextsMatch: true, layoutMatch: true },
    ],
  });
  assert.ok(evaluateFinancialCutover(inverted, CONTEXT).blockers.includes("PRINT_ORDER"));
});

test("T-10: rollback medido e delta pós-abertura são obrigatórios", () => {
  const zeroRestore = evidence({
    rehearsals: [{ ...FIXTURE.rehearsals[0]!, restoreSeconds: 0 }],
  });
  assert.ok(evaluateFinancialCutover(zeroRestore, CONTEXT).blockers.includes("RESTORE_TIME"));

  const delta = evidence({
    rehearsals: [{ ...FIXTURE.rehearsals[0]!, postOpenFactsRecoveredOnce: false }],
  });
  assert.ok(evaluateFinancialCutover(delta, CONTEXT).blockers.includes("POST_OPEN_DELTA"));
});

test("T-11: modo final exige dois ensaios distintos após 22/12 em São Paulo", () => {
  const finalOne = evidence({ mode: "final" });
  assert.ok(evaluateFinancialCutover(finalOne, CONTEXT).blockers.includes("REHEARSAL_COUNT"));

  const secondStartingAt = (startedAt: string) =>
    evaluateFinancialCutover(cutoverEvidence(finalPackage, (e) => { e.rehearsals[1]!.startedAt = startedAt; }), CONTEXT);
  assert.deepEqual(secondStartingAt("2026-12-22T01:00:00.000Z").blockers, ["REHEARSAL_TIMING"]);
  assert.deepEqual(secondStartingAt("2026-12-22T02:59:59.000Z").blockers, ["REHEARSAL_TIMING"]);
  assert.equal(secondStartingAt("2026-12-22T03:00:00.000Z").overall, "ready");
});

test("T-12: DTO público é allowlist e determinístico", () => {
  const result = evaluateFinancialCutover(evidence(), CONTEXT);
  assert.deepEqual(Object.keys(result).sort(), ALLOWLIST);
  assert.equal(isValidFinancialCutoverPublicReport(result), true);
  assert.equal(
    financialCutoverPublicReportHash(result),
    financialCutoverPublicReportHash(evaluateFinancialCutover(evidence(), CONTEXT)),
  );

  const withTenant = isValidFinancialCutoverPublicReport({ ...result, tenantId: "t-1" });
  assert.equal(withTenant, false);
  const withPath = isValidFinancialCutoverPublicReport({ ...result, path: "/tmp/x" });
  assert.equal(withPath, false);
  const hidden = Object.defineProperty({ ...result }, "tenantId", { value: "t-1", enumerable: false });
  assert.equal(isValidFinancialCutoverPublicReport(hidden), false, "identificador escondido da enumeração");

  // A allowlist vale em toda a profundidade, e "ready" não convive com bloqueio nem com dado sem prova.
  const forged: Record<string, unknown> = {
    states: { ...result.states, tenantId: "ready" },
    counts: { ...result.counts, prints: 0 },
    rehearsalSeconds: [{ restore: 5, postOpen: 5, path: "x" }],
    blockers: ["CODIGO_LIVRE"],
    head: "unproven",
    oldGatewayCalls: null,
    credentialRemoved: false,
    publicRunId: "sha256:0123456789abcdef01234567",
  };
  for (const [key, value] of Object.entries(forged)) {
    assert.equal(isValidFinancialCutoverPublicReport({ ...result, [key]: value }), false, key);
  }
  const hash = financialCutoverPublicReportHash(result);
  assert.notEqual(financialCutoverPublicReportHash({ ...result, publicRunId: "run-public-other" }), hash);
  assert.notEqual(financialCutoverPublicReportHash({ ...result, rehearsalSeconds: [{ restore: 6, postOpen: 5 }] }), hash);
});

test("T-13: CLI autenticada publica só o DTO público e recusa execução direta", async () => {
  const cliPath = fileURLToPath(new URL("../scripts/legacy-import/m04-financial-cutover-gate.ts", import.meta.url));

  const dir = mkdtempSync(join(tmpdir(), "clcorte-cli-"));
  const input = join(dir, "private.json");
  const output = join(dir, "public.json");
  writeFileSync(input, JSON.stringify(FIXTURE));

  const root = fileURLToPath(new URL("..", import.meta.url));
  const direct = spawnSync(process.execPath, ["--import", "tsx", cliPath, input, output], {
    cwd: root,
    encoding: "utf8",
  });
  assert.notEqual(direct.status, 0);
  assert.match(direct.stderr, /legacy_cutover_gate_direct_execution_forbidden:use_authenticated_service/);

  const { main } = await import("../scripts/legacy-import/m04-financial-cutover-gate.js");
  const executor = {
    readEvidence: async (path: string) => JSON.parse(readFileSync(path, "utf8")) as FinancialCutoverEvidence,
    context: () => CONTEXT,
  };
  const code = await main([input, output], executor);
  assert.equal(code, 0);
  const published = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(published.overall, "ready");
  assert.deepEqual(Object.keys(published).sort(), ALLOWLIST);

  const blockedInput = join(dir, "blocked.json");
  const blockedOutput = join(dir, "blocked-out.json");
  writeFileSync(blockedInput, JSON.stringify(evidence({ gatewayProbe: { credentialRemoved: true, importerOldGatewayCalls: 1 } })));
  const blockedCode = await main([blockedInput, blockedOutput], executor);
  assert.equal(blockedCode, 1);
  assert.equal(JSON.parse(readFileSync(blockedOutput, "utf8")).overall, "blocked");
});

test("T-16: original sem hash ou não verificado bloqueia o acervo", () => {
  const unverified = evidence({
    destinations: { ...FIXTURE.destinations, archive: [{ ...FIXTURE_ORIGIN, sha256: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", verified: false }] },
  });
  assert.ok(evaluateFinancialCutover(unverified, CONTEXT).blockers.includes("ARCHIVE_COVERAGE"));
});

test("T-17f: fiscal divergente bloqueia", () => {
  const snapshot: LegacyReconciliationSnapshot = {
    ...FIXTURE.snapshot,
    fiscal: [{ documentKey: "nf-1", type: "nfs", series: "S1", status: "ok", sourceCount: 1, targetCount: 0 }],
  };
  assert.ok(evaluateFinancialCutover(evidenceWithSnapshot(snapshot), CONTEXT).blockers.includes("CUTOVER_FISCAL"));
});

test("T-17p: paridade com diferença não coberta bloqueia", () => {
  const snapshot: LegacyReconciliationSnapshot = {
    ...FIXTURE.snapshot,
    parity: [{ reportCode: "m10_pagamentos.pag_pago", sourceCents: "10", targetCents: "0" }],
  };
  assert.ok(evaluateFinancialCutover(evidenceWithSnapshot(snapshot), CONTEXT).blockers.includes("CUTOVER_PARITY"));
});

test("T-17m: mídia indispensável ausente avisa no ensaio e bloqueia no final", () => {
  const missingMedia = (e: FinancialCutoverEvidence) => {
    e.snapshot.media = [{ referenceKey: "m-1", objectPresent: false, requiredForCutover: true }];
    e.approvedInventory.mediaReferences = ["m-1"];
    e.mediaRequests = [{ referenceKey: "m-1", requestRef: "pedido-1", dueAt: "2027-01-15" }];
  };
  const rehearsal = evaluateFinancialCutover(cutoverEvidence(missingMedia), CONTEXT);
  assert.deepEqual(rehearsal.notices, ["CUTOVER_MEDIA_PROVISIONAL"]);
  assert.equal(rehearsal.overall, "ready");

  const final = evaluateFinancialCutover(cutoverEvidence(finalPackage, missingMedia), CONTEXT);
  assert.deepEqual(final.blockers, ["CUTOVER_MEDIA"]);
  assert.deepEqual(final.notices, []);
});

test("T-18: rotação da chave confirmada antes do primeiro ensaio", () => {
  const late = evidence({ legacyCloudKeyRotated: { confirmed: true, emittedByRef: "resp-tecnico-legado", effectiveAt: "2026-12-21T00:00:00.000Z" } });
  assert.ok(evaluateFinancialCutover(late, CONTEXT).blockers.includes("ROTATION_PROOF"));
});

test("T-15: cobrança antiga — risco, evidência, reemissão e extrato", () => {
  const charge = {
    obligationKey: "ob-1",
    instrumentKey: "instr-1",
    currency: "BRL",
    balanceCents: "500",
    cancelOutcome: "REFUSED_OR_UNPROVEN" as const,
    canceled: false,
    cancelEvidenceRef: "ev-1",
    reissueLinked: false,
    riskListed: false,
    dailyStatementCovered: true,
  };
  assert.ok(evaluateFinancialCutover(evidence({ openChargesAtCutover: [charge] }), CONTEXT).blockers.includes("CUTOVER_CHARGE_RISK"));

  const semEvidencia = { ...charge, cancelOutcome: "REFUSED_OR_UNPROVEN" as const, riskListed: true, cancelEvidenceRef: "" };
  assert.ok(evaluateFinancialCutover(evidence({ openChargesAtCutover: [semEvidencia] }), CONTEXT).blockers.includes("CUTOVER_CANCEL_EVIDENCE"));

  const semReemissao = { ...charge, cancelOutcome: "CONFIRMED" as const, cancelEvidenceRef: "ev-1", reissueLinked: false, riskListed: true };
  assert.ok(evaluateFinancialCutover(evidence({ openChargesAtCutover: [semReemissao] }), CONTEXT).blockers.includes("CUTOVER_REISSUE"));

  const semExtrato = { obligationKey: "ob-2", instrumentKey: "instr-2", currency: "BRL", balanceCents: "500", cancelOutcome: "REFUSED_OR_UNPROVEN" as const, canceled: false, cancelEvidenceRef: "ev-2", reissueLinked: false, riskListed: true, dailyStatementCovered: false };
  assert.ok(evaluateFinancialCutover(evidence({ openChargesAtCutover: [semExtrato] }), CONTEXT).blockers.includes("CUTOVER_STATEMENT"));
});

test("T-17c: chave da origem ausente dos destinos vira CUTOVER_COUNT", () => {
  const snapshot: LegacyReconciliationSnapshot = {
    ...FIXTURE.snapshot,
    tables: [
      { sourceTable: "m10_pagamentos", sourceKeys: ["orig-1", "orig-2", "orig-3"], preservedKeys: ["orig-1"], heldKeys: [], structureOnlyKeys: ["orig-2"] },
    ],
  };
  const result = evaluateFinancialCutover(evidenceWithSnapshot(snapshot), CONTEXT);
  assert.ok(result.blockers.includes("CUTOVER_COUNT"));
});