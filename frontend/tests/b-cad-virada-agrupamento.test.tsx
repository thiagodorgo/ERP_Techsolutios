import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom } from "./helpers/mini-dom";
import type { LegacyImportIssue } from "../src/modules/legacy-archive/legacy-archive.types";

installMiniDom();
const { groupCompletableLegacyHolds } = await import("../src/modules/legacy-archive/components/LegacyCriteriaWindowModal");

function issue(id: string, importBatchId: string, yardId: string): LegacyImportIssue {
  return {
    id, importBatchId, sourceTable: "usuarios", issueCode: "hold_missing_criteria",
    archiveRecordId: null, state: "open", severity: "review", reason: "permission_mapping_unresolved",
    createdAt: "2026-12-30T00:00:00Z", resolvedAt: null, resolvedBy: null, resolutionNote: null,
    completion: {
      label: id, kind: "user", fields: ["legacyProfileKey"], yardRef: yardId, yardName: "Pátio " + yardId,
      profileOptions: [{ id: "P1", name: "Perfil P1" }],
    },
  };
}

test("CA-F10-3: critérios iguais só agrupam pendências do mesmo pátio e lote", () => {
  const groups = groupCompletableLegacyHolds([
    issue("a", "1", "7"), issue("b", "1", "7"), issue("c", "1", "8"),
    issue("d", "2", "7"), issue("e", "2", "7"), issue("f", "1", ""), issue("g", "1", ""),
  ]);
  assert.deepEqual(groups.map((group) => group.map(({ id }) => id)), [["a", "b"], ["c"], ["d", "e"], ["f"], ["g"]]);
});