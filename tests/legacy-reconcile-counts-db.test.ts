import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M14-09 contagens: fecha chaves e equação para 88 tabelas", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.tables = Array.from({ length: 88 }, (_, index) => ({
    sourceTable: `table_${String(index + 1).padStart(2, "0")}`,
    sourceKeys: ["key-a", "key-b", "key-c"],
    preservedKeys: ["key-a"],
    heldKeys: ["key-b"],
    structureOnlyKeys: ["key-c"],
  }));

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.counts.tables.length, 88);
  assert.equal(report.counts.closedTables, 88);
  assert.equal(report.counts.missingKeys, 0);
  assert.equal(report.counts.unexpectedKeys, 0);
});

test("B-LEG-M14-09 banco: resultado é aditivo, tenant-first, transacional e FORCE RLS", () => {
  const migration = readFileSync(
    new URL("../prisma/migrations/20261202020000_add_legacy_reconciliation_results/migration.sql", import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  assert.match(migration, /^--[^\n]*\nBEGIN;\n/);
  assert.match(migration, /CREATE TABLE "legacy_reconciliation_results"/);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "import_batch_id"\)/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.equal(/\b(?:DROP|TRUNCATE|RENAME)\b/i.test(migration), false);
  assert.match(migration, /\nCOMMIT;\s*$/);
});

test("B-LEG-M14-09 contagens: chave lida sem destino acende COUNT_UNEXPLAINED com a diferença exata", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.tables[0]!.sourceKeys = ["row-1", "row-2", "row-3"];

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.status, "blocked");
  assert.equal(report.counts.tables[0]!.missingCount, 1);
  assert.equal(report.counts.tables[0]!.closed, false);
  assert.equal(report.counts.closedTables, 0);
  assert.deepEqual(report.blockers, [
    { code: "COUNT_UNEXPLAINED", dimension: "counts.synthetic_records", differenceCount: 1 },
  ]);
});
