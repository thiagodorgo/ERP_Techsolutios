import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { reconcileLegacyImportCounters } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import {
  applyLegacyM08People,
  type M08ProjectionTarget,
  type M08ProjectionTargetTx,
} from "../src/modules/legacy-import/importers/m08.import.js";

function inventoryRows() {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

test("T-R3 reconciliacao fecha", async () => {
  const checkpoints: Array<{ rowsRead: number; rowsWritten: number; rowsHeld: number; rowsSkippedStructureOnly: number }> = [];
  const tx: M08ProjectionTargetTx = {
    async resolveMap() { return null; },
    async putMap() {},
    async archive() {},
    async hold() {},
    async recordCounterHold() {},
    async resolveProcessId() { return null; },
    async ensureParty() { return { id: "party", created: true }; },
    async ensurePartyDocument() { return { id: "document", created: true }; },
    async ensurePartyContact() { return { id: "contact", created: true }; },
    async ensurePartyKind() { return { id: "kind", created: true }; },
    async ensureProcessPartyRole() { return { id: "role", created: true }; },
    async checkpoint(input) { checkpoints.push(input); },
  };
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) { return work(tx); },
  };

  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy",
    importBatchId: "batch-t-r3",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: {
      motoristas: [{ mt_id: "1", mt_empresa: "EMP1", mt_descricao: "Motorista Sintetico" }],
      atendimento_seguradora: [{ at_id: "2", at_seguradora: "Sem destino projetado" }],
      veiculos_emails: [{ ve_id: "3" }],
    },
    target,
  });

  assert.deepEqual(result.reconciliation, { rowsRead: 3, accounted: 3, closed: true });
  assert.equal(checkpoints.length, 3);
  for (const checkpoint of checkpoints) {
    const reconciled = reconcileLegacyImportCounters({
      rowsRead: BigInt(checkpoint.rowsRead),
      rowsWritten: BigInt(checkpoint.rowsWritten),
      rowsHeld: BigInt(checkpoint.rowsHeld),
      rowsSkippedStructureOnly: BigInt(checkpoint.rowsSkippedStructureOnly),
    });
    assert.equal(reconciled.rowsRead, reconciled.accounted);
  }
  const source = readFileSync(new URL("../src/modules/legacy-import/importers/m08.import.ts", import.meta.url), "utf8");
  assert.equal(source.match(/reconcileLegacyImportCounters\(reconciliationCounters\);/g)?.length, 1, "M16: o executor deve recusar lote incoerente");
});
