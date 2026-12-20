import assert from "node:assert/strict";
import test from "node:test";

import { extractNdjsonTable } from "../scripts/legacy-import/extract.mjs";
import { convertMysqlTableDump } from "../scripts/legacy-import/sql-to-ndjson.mjs";

const COLUMNS = [
  "ve_id",
  "ve_blob",
  "ve_tem_procurador",
  "ve_qnt_foto_reparo",
  "ve_qnt_foto_docto",
] as const;

function dump(values: string): string {
  return [
    "CREATE TABLE `veiculos` (",
    "  `ve_id` int NOT NULL,",
    "  `ve_blob` blob,",
    "  `ve_tem_procurador` varchar(1),",
    "  `ve_qnt_foto_reparo` int,",
    "  `ve_qnt_foto_docto` int",
    ") ENGINE=InnoDB;",
    `INSERT INTO \`veiculos\` VALUES ${values};`,
  ].join("\n");
}

test("T-01 conversor não desloca colunas com literal _binary", () => {
  const converted = convertMysqlTableDump(dump("(1,_binary 'abc','S','3','0')"), COLUMNS);
  assert.equal(converted.table, "veiculos");
  assert.deepEqual(converted.columns, COLUMNS);

  const extracted = extractNdjsonTable(converted.ndjson, COLUMNS);
  assert.deepEqual(extracted.rows, [{
    ve_id: "1",
    ve_blob: "abc",
    ve_tem_procurador: "S",
    ve_qnt_foto_reparo: "3",
    ve_qnt_foto_docto: "0",
  }]);
});

test("T-02 conversor preserva strings/NULL e recusa aridade ou hexadecimal", () => {
  const converted = convertMysqlTableDump(
    dump("(1,_utf8mb4 'dado \\'citado\\'','S',NULL,'0'),(2,_latin1 'dado ''duplo''','N','4','1')"),
    COLUMNS,
  );
  const extracted = extractNdjsonTable(converted.ndjson, COLUMNS);
  assert.equal(extracted.rows[0]!.ve_blob, "dado 'citado'");
  assert.equal(extracted.rows[0]!.ve_qnt_foto_reparo, null);
  assert.equal(extracted.rows[1]!.ve_blob, "dado 'duplo'");

  assert.throws(
    () => convertMysqlTableDump(dump("(1,_binary 'abc','S','3','0','extra')"), COLUMNS),
    /legacy_convert_arity_mismatch:1/,
  );
  assert.throws(
    () => convertMysqlTableDump(dump("(1,_binary 'abc','S','3')"), COLUMNS),
    /legacy_convert_arity_mismatch:1/,
  );
  assert.throws(
    () => convertMysqlTableDump(dump("(1,0x4142,'S','3','0')"), COLUMNS),
    /legacy_convert_hex_literal_unsupported:ve_blob/,
  );
});
