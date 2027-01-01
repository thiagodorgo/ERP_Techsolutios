import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { main } from "../scripts/legacy-import/m04-financial-cutover-gate.js";
import {
  evaluateFinancialCutover,
  isValidFinancialCutoverPublicReport,
} from "../src/modules/legacy-import/financial-cutover-gate.js";
import { CUTOVER_CONTEXT, cutoverEvidence, finalPackage } from "./helpers/m04-financial-cutover-evidence.js";

const PRIVATE_HASH_FIELDS = ["sourceSnapshotSha256", "manifestSha256"] as const;

test("T-12/E7: relatório público omite hashes privados tanto pronto quanto bloqueado", () => {
  for (const mode of ["rehearsal1", "final"] as const) for (const blocked of [false, true]) {
    const evidence = mode === "final" ? cutoverEvidence(finalPackage) : cutoverEvidence();
    evidence.sourceSnapshotSha256 = "123456789abcdef0".repeat(4);
    evidence.manifestSha256 = "fedcba9876543210".repeat(4);
    if (blocked) evidence.gatewayProbe.importerOldGatewayCalls = 1;
    const report = evaluateFinancialCutover(evidence, CUTOVER_CONTEXT);
    assert.equal(report.overall, blocked ? "blocked" : "ready");
    assert.equal(report.publicRunId, CUTOVER_CONTEXT.publicRunId);
    assert.equal(isValidFinancialCutoverPublicReport(report), true);
    const serialized = JSON.stringify(report);
    for (const field of PRIVATE_HASH_FIELDS) {
      assert.equal(Object.hasOwn(report, field), false, field);
      assert.equal(serialized.includes(evidence[field]), false, `${field}: hash integral`);
      assert.equal(serialized.includes(evidence[field].slice(0, 24)), false, `${field}: prefixo`);
      assert.equal(isValidFinancialCutoverPublicReport({ ...report, [field]: evidence[field] }), false);
    }
  }
});

test("T-13/E7: CLI publica diagnóstico sem hashes privados e preserva saída após falha de leitura", async () => {
  const directory = mkdtempSync(join(tmpdir(), "m0409-public-evidence-"));
  const output = join(directory, "public.json");
  const evidence = cutoverEvidence();
  const executor = { readEvidence: async () => evidence, context: () => CUTOVER_CONTEXT };
  assert.equal(await main(["synthetic-private-input", output], executor), 0);
  const previous = readFileSync(output, "utf8");
  for (const field of PRIVATE_HASH_FIELDS) {
    assert.equal(previous.includes(field), false);
    assert.equal(previous.includes(evidence[field]), false);
  }
  await assert.rejects(main(["unreadable-input", output], {
    ...executor,
    readEvidence: async () => { throw new Error("synthetic_read_failure"); },
  }), /synthetic_read_failure/);
  assert.equal(readFileSync(output, "utf8"), previous);
  evidence.gatewayProbe.importerOldGatewayCalls = 1;
  assert.equal(await main(["synthetic-blocked-input", output], executor), 1);
  const blocked = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(blocked.overall, "blocked");
  for (const field of PRIVATE_HASH_FIELDS) assert.equal(Object.hasOwn(blocked, field), false);
});

test("T-12/E7: hashes continuam obrigatórios na entrada privada", () => {
  for (const field of PRIVATE_HASH_FIELDS) {
    for (const invalid of [undefined, "", "invalid"]) {
      const report = evaluateFinancialCutover({ ...cutoverEvidence(), [field]: invalid }, CUTOVER_CONTEXT);
      assert.equal(report.overall, "blocked");
      assert.ok(report.blockers.includes("EVIDENCE_SHAPE"));
      assert.equal(Object.hasOwn(report, field), false);
    }
  }
});
