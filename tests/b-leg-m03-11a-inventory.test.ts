import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../src/modules/legacy-import/importers/m03.js";

test("M03 inventory names all fourteen financial source tables", () => {
  const csv = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8");
  const rows = csv.trim().split(/\r?\n/).slice(1).map((line) => line.split(";"));
  const tables = [...new Set(rows.filter((row) => row[2] === "M03").map((row) => row[0]))].sort();
  assert.equal(tables.length, 14);
  assert.deepEqual([...M03_ARCHIVE_FINANCIAL_SOURCES].sort(), tables);
});
