import assert from "node:assert/strict";
import test from "node:test";

import { extractNdjsonTable } from "../scripts/legacy-import/extract.mjs";

test("B-LEG-M14-05 extrator: LF e CRLF produzem o mesmo resultado determinístico", () => {
  const lf = '{"$columns":["id","name"]}\n{"id":"1","name":"Sintético"}\n';
  const crlf = lf.replaceAll("\n", "\r\n");
  const first = extractNdjsonTable(lf, ["id", "name"]);
  const second = extractNdjsonTable(crlf, ["id", "name"]);
  assert.deepEqual(first, second);
  assert.equal(first.rows.length, 1);
});

test("B-LEG-M14-05 extrator: coluna faltando ou sobrando interrompe o lote", () => {
  assert.throws(
    () => extractNdjsonTable('{"$columns":["id","name"]}\n{"id":"1"}\n', ["id", "name"]),
    /legacy_extract_columns_mismatch/,
  );
  assert.throws(
    () => extractNdjsonTable('{"$columns":["id"]}\n{"id":"1","extra":"x"}\n', ["id"]),
    /legacy_extract_columns_mismatch/,
  );
});
