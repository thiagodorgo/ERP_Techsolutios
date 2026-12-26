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

import { assertM03Inventory } from "../src/modules/legacy-import/importers/m03.js";

test("M03 contract rejects missing extra and duplicate source columns", () => {
  const rows = readFileSync("docs/migracao-legado/inventario-esquema-m03.csv", "utf8").trim().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"))
    .map((row) => `${row[0]}.${row[1]}`);
  assert.doesNotThrow(() => assertM03Inventory(rows));
  assert.throws(() => assertM03Inventory(rows.slice(1)));
  assert.throws(() => assertM03Inventory([...rows, "contas.campo_novo"]));
  assert.throws(() => assertM03Inventory([...rows.slice(1), "contas.campo_novo"]));
  assert.throws(() => assertM03Inventory([...rows.slice(1), rows[1]!]));
});

test("physical slices compose disjoint fields and reject conflicting values", async () => {
  const { composePhysicalPayload } = await import("../src/modules/legacy-import/importers/m03.js");
  assert.deepEqual(composePhysicalPayload([{ a: 1 }, { b: 2 }, { a: 1 }]), { a: 1, b: 2 });
  assert.throws(() => composePhysicalPayload([{ a: 1 }, { a: 2 }]));
});

test("physical slice conflicts include nested values", async () => {
  const { composePhysicalPayload } = await import("../src/modules/legacy-import/importers/m03.js");
  assert.throws(() => composePhysicalPayload([{ data: { amount: 1 } }, { data: { amount: 2 } }]));
  assert.deepEqual(composePhysicalPayload([{ data: { amount: 1 } }, { data: { amount: 1 } }]), { data: { amount: 1 } });
});
