import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("M03 independent inventory covers the exact schema pairs once", () => {
  const schema = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").trim().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"))
    .filter((row) => row[2] === "M03")
    .map((row) => `${row[0]}.${row[1]}`).sort();
  const inventory = readFileSync("docs/migracao-legado/inventario-esquema-m03.csv", "utf8").trim().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"));
  const ids = inventory.map((row) => `${row[0]}.${row[1]}`).sort();
  assert.equal(inventory.length, 113);
  assert.equal(new Set(ids).size, 113);
  assert.deepEqual(ids, schema);
  assert.ok(inventory.every((row) => row.length === 4 && row[2] && row[3]));
});
