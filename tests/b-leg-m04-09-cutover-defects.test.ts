import assert from "node:assert/strict";
import test from "node:test";

import { evaluateFinancialCutover } from "../src/modules/legacy-import/financial-cutover-gate.js";
import type { FinancialCutoverEvidence } from "../src/modules/legacy-import/financial-cutover.types.js";
import {
  acceptEveryDifference,
  CUTOVER_CONTEXT,
  cutoverEvidence,
  cutoverEvidenceFor,
  finalPackage,
  rereadable,
  withMoney,
} from "./helpers/m04-financial-cutover-evidence.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

const evaluate = (evidence: unknown) => evaluateFinancialCutover(evidence as FinancialCutoverEvidence, CUTOVER_CONTEXT);

function assertBlockedOnly(evidence: unknown, codes: readonly string[]) {
  const result = evaluate(evidence);
  assert.equal(result.overall, "blocked");
  assert.deepEqual(result.blockers, [...codes].sort());
}
function assertReady(evidence: unknown) {
  const result = evaluate(evidence);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.overall, "ready");
}

const OPPOSITE_CENTS = withMoney(
  { process: "proc-1", field: "calculated", source: "1", target: "0" },
  { process: "proc-2", field: "calculated", source: "0", target: "1" },
);

test("G-J1-01: +1 e -1 centavo em grupos distintos não se compensam", () => {
  assertBlockedOnly(cutoverEvidence(OPPOSITE_CENTS), ["MONEY_ACCEPTANCE"]);
  assertReady(cutoverEvidence(OPPOSITE_CENTS, acceptEveryDifference));
  assertBlockedOnly(
    cutoverEvidence(OPPOSITE_CENTS, acceptEveryDifference, (e) => { e.moneyAcceptances.pop(); }),
    ["MONEY_ACCEPTANCE"],
  );
});

test("G-J1-01: a compensação também não vale entre classes do mesmo grupo", () => {
  assertBlockedOnly(
    cutoverEvidence(withMoney(
      { process: "proc-1", field: "balance", source: "1", target: "0", recordClass: "open" },
      { process: "proc-1", field: "balance", source: "0", target: "1", recordClass: "historical" },
    )),
    ["MONEY_ACCEPTANCE"],
  );
});

const ONE_CENT = withMoney({ process: "proc-1", field: "calculated", source: "1", target: "0" });

test("G-J1-02: aceite só vale com justificativa, autor, data, responsável, prazo e o mesmo grupo e valor", () => {
  assertReady(cutoverEvidence(ONE_CENT, acceptEveryDifference));
  const defects: Record<string, unknown> = {
    justification: "  ",
    acceptedByRef: "outra-pessoa",
    actorId: "executor-opaque",
    acceptedAtMs: 1000,
    ownerRef: "",
    dueAt: "2027-02-30",
    field: "charged",
    recordClass: "historical",
    process: "proc-9",
    account: "conta-9",
    month: "2026-10",
    beneficiaryRef: "ben-9",
    groupRef: "g9",
    batchId: "outro-lote",
    head: "0".repeat(40),
    differenceCents: "-1",
  };
  const complete = cutoverEvidence(ONE_CENT, acceptEveryDifference).moneyAcceptances[0]!;
  assert.deepEqual(Object.keys(complete).sort(), Object.keys(defects).sort(), "todo campo do aceite tem um caso negativo");
  for (const [field, value] of Object.entries(defects)) {
    for (const change of [{ [field]: value }, { [field]: undefined }]) {
      const evidence = cutoverEvidence(ONE_CENT, acceptEveryDifference, (e) => { Object.assign(e.moneyAcceptances[0]!, change); });
      assert.ok(evaluate(evidence).blockers.includes("MONEY_ACCEPTANCE"), `${field}=${String(change[field])}`);
    }
  }
});

test("G-J1-02: aceite repetido ou sem diferença correspondente bloqueia", () => {
  assertBlockedOnly(
    cutoverEvidence(ONE_CENT, acceptEveryDifference, (e) => { e.moneyAcceptances.push({ ...e.moneyAcceptances[0]! }); }),
    ["MONEY_ACCEPTANCE"],
  );
  assertBlockedOnly(
    cutoverEvidence(ONE_CENT, acceptEveryDifference, (e) => {
      e.moneyAcceptances.push({ ...e.moneyAcceptances[0]!, field: "paid", differenceCents: "0" });
    }),
    ["MONEY_ACCEPTANCE"],
  );
});

test("G-J1-02: paridade exige a composição do próprio relatório, com o sinal de cada grupo", () => {
  const paid = withMoney(
    { process: "proc-1", field: "paid", source: "10", target: "0" },
    { process: "proc-2", field: "paid", source: "0", target: "10" },
    { process: "proc-3", field: "paid", source: "7", target: "0" },
  );
  assertReady(cutoverEvidence(paid, acceptEveryDifference));

  // Delta coincidente de um relatório sem composição.
  assertBlockedOnly(
    cutoverEvidence(paid, acceptEveryDifference, (e) => {
      e.snapshot.parity.push({ reportCode: "m10_pagamentos.pag_saldo", sourceCents: "7", targetCents: "0" });
      e.approvedInventory.parityReports.push("m10_pagamentos.pag_saldo");
    }),
    ["CUTOVER_PARITY"],
  );
  // Sinais trocados entre dois grupos de mesma magnitude: a soma continua igual.
  assertBlockedOnly(
    cutoverEvidence(paid, acceptEveryDifference, (e) => {
      const [first, second] = e.parityCompositions[0]!.contributions;
      [first!.differenceCents, second!.differenceCents] = [second!.differenceCents, first!.differenceCents];
    }),
    ["CUTOVER_PARITY"],
  );
  // Aceite e composição invertidos juntos concordam entre si, mas não com o grupo.
  assertBlockedOnly(
    cutoverEvidence(paid, acceptEveryDifference, (e) => {
      const { contributions } = e.parityCompositions[0]!;
      e.moneyAcceptances[2]!.differenceCents = "-7";
      contributions[2]!.differenceCents = "-7";
    }),
    ["CUTOVER_PARITY", "MONEY_ACCEPTANCE"],
  );
  // Relatório que soma um grupo com diferença ainda não aceita.
  assertBlockedOnly(
    cutoverEvidence(paid, acceptEveryDifference, (e) => { e.moneyAcceptances.pop(); }),
    ["CUTOVER_PARITY", "MONEY_ACCEPTANCE"],
  );
  // Resíduo de um centavo, grupo contado duas vezes e grupo omitido.
  assertBlockedOnly(
    cutoverEvidence(paid, acceptEveryDifference, (e) => { e.snapshot.parity[0]!.sourceCents = "18"; }),
    ["CUTOVER_PARITY"],
  );
  assertBlockedOnly(
    cutoverEvidence(paid, acceptEveryDifference, (e) => {
      const { contributions } = e.parityCompositions[0]!;
      contributions.push({ ...contributions[2]! });
      e.snapshot.parity[0]!.sourceCents = "24";
    }),
    ["CUTOVER_PARITY"],
  );
  assertBlockedOnly(
    cutoverEvidence(paid, acceptEveryDifference, (e) => { e.parityCompositions[0]!.contributions.pop(); }),
    ["CUTOVER_PARITY"],
  );
});

test("G-J1-03: destino vazio, chave extra, chave repetida ou trocada de destino bloqueia", () => {
  type Table = FinancialCutoverEvidence["destinations"]["tables"][number];
  const table = (change: (table: Table) => void) => cutoverEvidence((e) => { change(e.destinations.tables[0]!); });
  const cases: Record<string, FinancialCutoverEvidence> = {
    "inventário privado vazio": cutoverEvidence((e) => { e.destinations.tables = []; }),
    "chave só no destino": table((t) => { t.workKeys.push("nao-existe-na-origem"); }),
    "chave repetida no mesmo destino": table((t) => { t.workKeys.push("orig-1"); }),
    "chave em dois destinos": table((t) => { t.historyKeys.push("orig-1"); }),
    "chave sem destino": table((t) => { t.workKeys = []; }),
    "chave declarada na origem sem destino": table((t) => { t.sourceKeys.push("orig-3"); }),
    "chave sobra na origem e no destino": table((t) => { t.sourceKeys.push("orig-3"); t.workKeys.push("orig-3"); }),
    "destino diferente do declarado no retrato": table((t) => { t.workKeys = []; t.holdKeys = ["orig-1"]; }),
    "tabela repetida": cutoverEvidence((e) => { e.destinations.tables.push({ ...e.destinations.tables[0]! }); }),
    "tabela aprovada ausente": cutoverEvidence((e) => { e.approvedInventory.sourceTables.push("legacy_fin_ausente"); }),
  };
  for (const [name, evidence] of Object.entries(cases)) {
    const result = evaluate(evidence);
    assert.equal(result.overall, "blocked", name);
    assert.deepEqual(result.blockers, ["DESTINATION_PARTITION"], name);
  }
});

test("G-J1-03: chave inventada bloqueia em qualquer um dos destinos", () => {
  for (const destination of ["workKeys", "historyKeys", "holdKeys", "structureOnlyKeys"] as const) {
    const evidence = cutoverEvidence((e) => {
      const [table] = e.destinations.tables;
      table!.sourceKeys.push("orig-inventada");
      table![destination].push("orig-inventada");
    });
    assert.ok(evaluate(evidence).blockers.includes("DESTINATION_PARTITION"), destination);
  }
});

test("G-J1-04: o mesmo assentamento não gera dois efeitos, nem com outro par", () => {
  assertBlockedOnly(
    cutoverEvidence((e) => { e.financialEffects.push({ ...e.financialEffects[0]! }); }),
    ["MULTIPLE_EFFECTS"],
  );
  assertBlockedOnly(
    cutoverEvidence((e) => { e.financialEffects.push({ ...e.financialEffects[0]!, patio: "p2", gestor: "g2" }); }),
    ["MULTIPLE_EFFECTS"],
  );
});

test("G-J1-04: espera marcada para bloquear bloqueia, e cada chave retida tem a sua espera", () => {
  const held = cutoverEvidenceFor(rereadable(syntheticReconciliationSnapshot()));
  assertReady(held);
  assertBlockedOnly({ ...held, holds: held.holds.map((hold) => ({ ...hold, blocksCutover: true })) }, ["HOLD_BLOCKS_CUTOVER"]);
  assertBlockedOnly({ ...held, holds: [] }, ["HOLD_ACCOUNTABILITY"]);
  assertBlockedOnly({ ...held, holds: [{ ...held.holds[0]!, sourceKey: "row-9" }] }, ["HOLD_ACCOUNTABILITY"]);
});

test("G-J1-05: aceite de módulo, rota ou impresso ausente bloqueia", () => {
  assertBlockedOnly(cutoverEvidence((e) => { e.acceptances.pop(); }), ["ACCEPTANCE_INVENTORY"]);
  assertBlockedOnly(
    cutoverEvidence((e) => { e.acceptances.pop(); e.approvedInventory.acceptances.pop(); }),
    ["ACCEPTANCE_INVENTORY"],
  );
  assertBlockedOnly(cutoverEvidence((e) => { e.routeAtomicity = []; }), ["ROUTE_INVENTORY"]);
  assertBlockedOnly(cutoverEvidence((e) => { e.printParity = []; }), ["PRINT_INVENTORY"]);
  assertBlockedOnly(cutoverEvidence((e) => { e.screenMatrix = []; }), ["SCREEN_INVENTORY"]);
  assertBlockedOnly(
    cutoverEvidence((e) => { e.routeAtomicity = []; e.approvedInventory.routes = []; }),
    ["ROUTE_INVENTORY"],
  );
});

test("G-J1-05: só a aparência C não prova as três", () => {
  assertBlockedOnly(
    cutoverEvidence((e) => { e.screenMatrix[0]!.appearances = ["C"]; }),
    ["APPEARANCE_A", "APPEARANCE_B"],
  );
  assertBlockedOnly(cutoverEvidence((e) => { e.screenMatrix[0]!.appearances.push("C"); }), ["APPEARANCE_C"]);
});

test("G-J1-05: data inválida ou inexistente do segundo ensaio bloqueia", () => {
  assertReady(cutoverEvidence(finalPackage));
  for (const startedAt of ["invalid", "", "2026-12-32T00:00:00.000Z", "2027-02-29T00:00:00.000Z", "2026-12-23", undefined]) {
    const evidence = cutoverEvidence(finalPackage, (e) => { Object.assign(e.rehearsals[1]!, { startedAt }); });
    const result = evaluate(evidence);
    assert.equal(result.overall, "blocked", String(startedAt));
    assert.ok(result.blockers.includes("REHEARSAL_TIMING"), String(startedAt));
  }
});

test("G-J1-06: a evidência usada pelo T-D1 passa pela parte pura", () => {
  const evidence = cutoverEvidenceFor(rereadable(syntheticReconciliationSnapshot()));
  assertReady(evidence);
  // O defeito da evidência anterior: a linha retida ficava sem destino declarado.
  const { tables, archive } = evidence.destinations;
  assertBlockedOnly(
    { ...evidence, destinations: { archive, tables: tables.map((table) => ({ ...table, holdKeys: [] })) } },
    ["DESTINATION_PARTITION"],
  );
});
