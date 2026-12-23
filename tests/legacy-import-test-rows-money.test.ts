import assert from "node:assert/strict";
import test from "node:test";

import { classifyLegacyImportRow, sumLegacyMoneyCents } from "../src/modules/legacy-import/legacy-import-issues.service.js";

test("B-LEG-M14-06 C1/C3: linha de teste continua consultável e sai do total", () => {
  const classified = classifyLegacyImportRow({
    sourceTable: "teste",
    sourceKeyRef: "synthetic-test-row",
    businessDateValue: null,
    isClosedWithoutExit: false,
    isAmbiguousOpenState: false,
    isTestRow: true,
  });
  assert.equal(classified.recordClass, "test");
  assert.equal(classified.preserveRecord, true);
  assert.deepEqual(classified.issues.map((issue) => issue.issueCode), ["TEST_ROW"]);

  const total = sumLegacyMoneyCents([
    { recordClass: "historical", cents: "1000" },
    { recordClass: "test", cents: "99900" },
    { recordClass: "historical", cents: "250" },
  ]);
  assert.deepEqual(total, {
    includedCents: "1250",
    excludedTestRows: 1,
    note: "1 linha de teste preservada e excluída do total.",
  });
});
