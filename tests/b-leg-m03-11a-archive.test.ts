import assert from "node:assert/strict";
import test from "node:test";

import { extractNdjsonTable } from "../scripts/legacy-import/extract.mjs";
import { sanitizeLegacyCardRow } from "../src/modules/legacy-import/card-sanitizer.js";

test("legacy extractor and runner share one card screening core", () => {
  const row = {
    id: "1",
    note: ["4111", "1111", "1111", "1111"].join(""),
    body: JSON.stringify({ security_code: 123, text: "preserve" }),
  };
  const columns = Object.keys(row);
  const ndjson = [JSON.stringify({ $columns: columns }), JSON.stringify(row)].join("\n");
  const result = extractNdjsonTable(ndjson, columns);
  assert.equal(JSON.stringify(result.rows).includes(row.note), false);
  assert.equal(JSON.stringify(result.rows).includes("123"), false);
  assert.deepEqual(result.rows[0], sanitizeLegacyCardRow(row));
});

test("M03 inventory maps all fourteen tables and 113 columns exactly once", async () => {
  const { M03_ARCHIVE_FINANCIAL_SOURCES, compileM03ColumnPlan } = await import("../src/modules/legacy-import/importers/m03.js");
  const { readFileSync } = await import("node:fs");
  const rows = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => {
      const [table, column, description, usage] = line.split(";");
      return { itemId: table + "." + column, description, usage };
    });
  const compiled = compileM03ColumnPlan(rows);
  assert.equal(compiled.length, 113);
  assert.deepEqual([...new Set(compiled.map((column) => column.table))].sort(), [...M03_ARCHIVE_FINANCIAL_SOURCES].sort());
  assert.deepEqual(compiled.map((column) => column.itemId).sort(), rows.map((column) => column.itemId).sort());
  assert.equal(compiled.find((column) => column.itemId === "conta_corrente.cc_json")?.destination, "credential_removed");
  assert.equal(compiled.find((column) => column.itemId === "conta_corrente.cc_cart_num")?.destination, "credential_removed");
  assert.throws(() => compileM03ColumnPlan(rows.slice(1)), /legacy_m03_inventory_mismatch/);
});

test("closed open dirty and credential rows choose archive work hold and removed-secret", async () => {
  const { classifyM03Row } = await import("../src/modules/legacy-import/importers/m03.js");
  assert.equal(classifyM03Row({ periodState: "closed", issues: [] }), "archive");
  assert.equal(classifyM03Row({ periodState: "open", issues: [] }), "work");
  assert.equal(classifyM03Row({ periodState: "open", issues: [{ severity: "blocking", issueCode: "MONEY_UNEXPLAINED" }] }), "hold");
  assert.equal(classifyM03Row({ periodState: "historical", issues: [{ severity: "info", issueCode: "CREDENTIAL_REMOVED" }] }), "removed-secret");
});
