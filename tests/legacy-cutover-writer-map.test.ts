import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// X7 tracks entry points, independently of whether the operational lock is active.
const writers = {
  "charging/charge-prisma.repository": [
    "settleProcess", "reopenSettledCharges", "reverseDailyCharges", "accrueDailyCharge",
  ],
  "impound-payments/impound-payment.service": ["create", "applyHeld"],
  "release/release-prisma.repository": [
    "startReleaseAtomic", "consumeReleaseAtomic", "startForRepairDossier",
    "exitForRepairAtomic", "returnFromRepairAtomic",
  ],
  "fiscal/fiscal-document-prisma.repository": [
    "executeIssue", "reserve", "leaseNextPending", "leaseForResolution", "markSent", "markNationalConfirmed",
  ],
  "legacy-import/legacy-import-prisma.repository": [
    "commitTable", "projectM03Archive", "projectM04Archive", "projectM04Batch", "projectM03Work",
    "projectDepartmentTeams", "projectBranches", "projectTermTemplates", "projectGeographicCatalog",
    "projectM06Archive", "projectM03ConferenceEvidence", "projectM05Archive", "projectM05Presentations",
    "projectM09Foundation", "projectM02Inspections", "projectM08People", "projectM01Processes",
  ],
};

for (const [file, methods] of Object.entries(writers)) {
  test(`T-X7-MAPA: ${file}`, () => {
    const source = readFileSync(`src/modules/${file}.ts`, "utf8");
    const declarations = [...source.matchAll(/^  (?:async )?(\w+)\(/gm)].map(match => match[1]);
    for (const method of methods) {
      assert.ok(declarations.includes(method), `Revisar unidade de escrita: ${method}`);
    }
    if (file.startsWith("legacy-import/")) {
      const projections = declarations.filter(name => name.startsWith("project"));
      assert.deepEqual([...new Set(projections)].sort(), methods.slice(1).sort());
    }
  });
}
