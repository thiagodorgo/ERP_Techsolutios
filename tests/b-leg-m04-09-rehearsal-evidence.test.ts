import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  evaluateFinancialCutover,
  financialCutoverPublicReportHash,
  isValidFinancialCutoverPublicReport,
} from "../src/modules/legacy-import/financial-cutover-gate.js";
import {
  FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS,
  type FinancialCutoverPublicReport,
} from "../src/modules/legacy-import/financial-cutover.types.js";
import { cutoverEvidence } from "./helpers/m04-financial-cutover-evidence.js";

const ACTUAL = JSON.parse(
  readFileSync(new URL("../docs/migracao-legado/m04/ensaio-1-publico.json", import.meta.url), "utf8"),
) as FinancialCutoverPublicReport;
const EXPECTED = JSON.parse(
  readFileSync(new URL("./fixtures/legacy-import/m04-rehearsal-1.expected.json", import.meta.url), "utf8"),
) as FinancialCutoverPublicReport;

const FORBIDDEN = ["tenantId", "path", "rawSource", "differenceCents", "productionOpenAuthorized", "beneficiaryRef", "groupRef", "sourceSnapshotSha256", "manifestSha256"];
const SHA256 = /^[0-9a-f]{64}$/;

test("T-E1: relatório do ensaio 1 segue o contrato público sanitizado", () => {
  assert.deepEqual(ACTUAL, EXPECTED);
  const { publicRunId, utcAt } = ACTUAL;
  assert.deepEqual(evaluateFinancialCutover(cutoverEvidence(), { publicRunId, utcAt }), ACTUAL, "o documento é a saída da catraca");
  assert.deepEqual(Object.keys(ACTUAL).sort(), [...FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS].sort());
  assert.equal(isValidFinancialCutoverPublicReport(ACTUAL), true);

  assert.equal(ACTUAL.mode, "rehearsal1");
  assert.equal(ACTUAL.overall, "ready");
  assert.match(financialCutoverPublicReportHash(ACTUAL), SHA256);
  assert.ok(ACTUAL.rehearsalSeconds.length >= 1);
  for (const seconds of ACTUAL.rehearsalSeconds) {
    assert.ok(seconds.restore > 0);
    assert.ok(seconds.postOpen > 0);
  }
  assert.equal(ACTUAL.oldGatewayCalls, 0);
  assert.equal(ACTUAL.credentialRemoved, true);
  assert.equal(ACTUAL.sourceRawDataPublished, false);
  assert.equal(ACTUAL.mechanismApproved, true);

  const serialized = JSON.stringify(ACTUAL);
  for (const forbidden of FORBIDDEN) {
    assert.ok(!serialized.includes(forbidden), `chave/valor proibido presente: ${forbidden}`);
  }
});
