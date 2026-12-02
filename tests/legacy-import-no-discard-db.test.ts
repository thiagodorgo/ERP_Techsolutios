import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { classifyLegacyImportRow, reconcileLegacyImportCounters } from "../src/modules/legacy-import/legacy-import-issues.service.js";

test("B-LEG-M14-06 C1/C6: data impossível fica preservada e entra em espera", () => {
  const result = classifyLegacyImportRow({
    sourceTable: "veiculos",
    sourceKeyRef: randomUUID(),
    businessDateValue: "1434-99-99",
    isClosedWithoutExit: false,
    isAmbiguousOpenState: false,
    isTestRow: false,
  });

  assert.equal(result.businessDate, null);
  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["DATE_IMPOSSIBLE"]);
  assert.equal(result.recordClass, "historical");
  assert.equal(result.preserveRecord, true);
});

test("B-LEG-M14-06 C1: ano fora da escala civil vira data nula com pendência", () => {
  for (const year of ["0001", "1434", "9930"]) {
    const result = classifyLegacyImportRow({
      sourceTable: "veiculos",
      sourceKeyRef: randomUUID(),
      businessDateValue: `${year}-01-01`,
      isClosedWithoutExit: false,
      isAmbiguousOpenState: false,
      isTestRow: false,
    });
    assert.equal(result.businessDate, null, `ano ${year} devia ficar sem data de negócio`);
    assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["DATE_IMPOSSIBLE"], `ano ${year}`);
    assert.equal(result.preserveRecord, true, `ano ${year}`);
  }
});

test("B-LEG-M14-06 C1: encerrado sem saída e aberto ambíguo geram códigos independentes", () => {
  const result = classifyLegacyImportRow({
    sourceTable: "veiculos",
    sourceKeyRef: randomUUID(),
    businessDateValue: "2026-01-31",
    isClosedWithoutExit: true,
    isAmbiguousOpenState: true,
    isTestRow: false,
  });

  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE"]);
  assert.equal(result.preserveRecord, true);
});

test("B-LEG-M14-06 C1: data impossível, linha de teste e encerrado sem saída coexistem sem descarte", () => {
  const result = classifyLegacyImportRow({
    sourceTable: "teste",
    sourceKeyRef: "opaque-synthetic-ref",
    businessDateValue: "2026-02-31",
    isClosedWithoutExit: true,
    isAmbiguousOpenState: false,
    isTestRow: true,
  });
  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["DATE_IMPOSSIBLE", "TEST_ROW", "NO_EXIT_DATE"]);
  assert.equal(result.preserveRecord, true);
});

test("B-LEG-M14-06 C6: lidas = escritas + em espera + structure_only", () => {
  assert.deepEqual(
    reconcileLegacyImportCounters({ rowsRead: 8n, rowsWritten: 5n, rowsHeld: 2n, rowsSkippedStructureOnly: 1n }),
    { rowsRead: 8n, accounted: 8n },
  );
  assert.throws(
    () => reconcileLegacyImportCounters({ rowsRead: 8n, rowsWritten: 6n, rowsHeld: 2n, rowsSkippedStructureOnly: 1n }),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "legacy_import_rows_not_reconciled",
  );
});
