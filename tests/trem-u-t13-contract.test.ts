import assert from "node:assert/strict";
import test from "node:test";
import { buildT13Contract, contractPaths } from "../scripts/census-contracts.mjs";

test("T13: os registros dos trens S e T compõem um único contrato de acessos", () => {
  const keys = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes);
  assert.equal(new Set(keys).size, keys.length);
  for (const [site, operation, table] of [
    ["-.listIssues", "RAW-SQL($queryRaw)", "historical_records"],
    ["-.listIssues", "RAW-SQL($queryRaw)", "legacy_import_issues"],
    ["-.summarize", "legacyImportBatch.findFirst", "legacy_import_batches"],
  ]) {
    assert.equal(keys.filter((key) => {
      const fields = key.split("\t");
      return fields[1] === "src/modules/legacy-import/legacy-import-issues-prisma.repository.ts"
        && fields[2] === site && fields[4] === operation && fields[5] === table;
    }).length, 1, table);
  }
});
