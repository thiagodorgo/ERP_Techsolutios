import assert from "node:assert/strict";
import test from "node:test";

import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M14-09 relatório contém só agregados e não carrega chaves nem PII da fonte", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.tables[0]!.sourceKeys = ["cpf:11111111111", "placa:ABC1D23"];
  snapshot.tables[0]!.preservedKeys = ["cpf:11111111111"];
  snapshot.tables[0]!.heldKeys = ["placa:ABC1D23"];
  snapshot.money[0]!.settlementKey = "person@example.invalid";
  snapshot.media[0]!.referenceKey = "private-storage/path/file.pdf";

  const serialized = JSON.stringify(reconcileLegacySnapshot(snapshot));

  for (const forbidden of ["11111111111", "ABC1D23", "person@example.invalid", "private-storage", "tenant_id", "storage_key", "base64"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});
