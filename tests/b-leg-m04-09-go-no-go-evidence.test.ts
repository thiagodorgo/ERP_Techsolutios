import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { evaluateFinancialCutover, isValidFinancialCutoverPublicReport } from "../src/modules/legacy-import/financial-cutover-gate.js";
import type { FinancialCutoverPublicReport } from "../src/modules/legacy-import/financial-cutover.types.js";
import { cutoverEvidence, finalPackage } from "./helpers/m04-financial-cutover-evidence.js";

const ROOT = new URL("..", import.meta.url);
const REHEARSAL_2 = JSON.parse(
  readFileSync(new URL("docs/migracao-legado/m04/ensaio-2-publico.json", ROOT), "utf8"),
) as FinancialCutoverPublicReport;
const EXPECTED_2 = JSON.parse(
  readFileSync(new URL("tests/fixtures/legacy-import/m04-rehearsal-2.expected.json", ROOT), "utf8"),
) as FinancialCutoverPublicReport;
const REHEARSAL_1 = JSON.parse(
  readFileSync(new URL("docs/migracao-legado/m04/ensaio-1-publico.json", ROOT), "utf8"),
) as FinancialCutoverPublicReport;

test("T-E2: relatório do ensaio 2 é distinto, posterior e completo", () => {
  assert.deepEqual(REHEARSAL_2, EXPECTED_2);
  const { publicRunId, utcAt } = REHEARSAL_2;
  assert.deepEqual(
    evaluateFinancialCutover(cutoverEvidence(finalPackage), { publicRunId, utcAt }),
    REHEARSAL_2,
    "o documento é a saída da catraca",
  );
  assert.equal(isValidFinancialCutoverPublicReport(REHEARSAL_2), true);
  assert.equal(REHEARSAL_2.mode, "final");
  assert.equal(REHEARSAL_2.overall, "ready");

  assert.notEqual(REHEARSAL_2.publicRunId, REHEARSAL_1.publicRunId);
  assert.ok(Date.parse(REHEARSAL_2.utcAt) > Date.parse(REHEARSAL_1.utcAt));

  assert.equal(REHEARSAL_2.rehearsalSeconds.length, 2);
  for (const seconds of REHEARSAL_2.rehearsalSeconds) {
    assert.ok(seconds.restore > 0);
  }
  assert.equal(REHEARSAL_2.oldGatewayCalls, 0);
  assert.equal(REHEARSAL_2.credentialRemoved, true);
  assert.equal(REHEARSAL_2.sourceRawDataPublished, false);
});

test("T-E3: go/no-go não confunde PR com autorização de produção", () => {
  assert.equal(REHEARSAL_2.mechanismApproved, true);
  assert.ok(!Object.hasOwn(REHEARSAL_2, "productionOpenAuthorized"));
  // O ato de produção vive no repositório privado da junta do dia; a saída pública não o embute.
  assert.equal(isValidFinancialCutoverPublicReport({ ...REHEARSAL_2, productionOpenAuthorized: true } as unknown), false);
});
