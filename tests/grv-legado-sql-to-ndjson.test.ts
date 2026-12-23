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

test("T-02b texto de INSERT dentro de um valor não fabrica linha (A1)", () => {
  const text = "obs: INSERT INTO `veiculos` VALUES (9,9,9,9,9); fim";
  const converted = convertMysqlTableDump(dump(`(1,_binary '${text}','S','3','0')`), COLUMNS);
  const extracted = extractNdjsonTable(converted.ndjson, COLUMNS);
  assert.equal(extracted.rows.length, 1);
  assert.equal(extracted.rows[0]!.ve_blob, text);
});

test("T-02c INSERT com lista de colunas, INSERT IGNORE e REPLACE falham fechado (A2)", () => {
  const tail = (statement: string) => dump("(1,_binary 'abc','S','3','0')").replace(/INSERT INTO `veiculos` VALUES .*;$/u, statement);
  for (const statement of [
    "INSERT INTO `veiculos` (`ve_id`,`ve_blob`,`ve_tem_procurador`,`ve_qnt_foto_reparo`,`ve_qnt_foto_docto`) VALUES (1,'a','S','3','0');",
    "INSERT IGNORE INTO `veiculos` VALUES (1,'a','S','3','0');",
    "REPLACE INTO `veiculos` VALUES (1,'a','S','3','0');",
  ]) {
    assert.throws(() => convertMysqlTableDump(tail(statement), COLUMNS), /legacy_convert_insert_form_unsupported:1/, statement);
  }
});

test("T-02d literais X'..', b'..' e 0b.. falham fechado como o 0x.. (A3)", () => {
  assert.throws(() => convertMysqlTableDump(dump("(1,X'41','S','3','0')"), COLUMNS), /legacy_convert_hex_literal_unsupported:ve_blob/);
  assert.throws(() => convertMysqlTableDump(dump("(1,x'41','S','3','0')"), COLUMNS), /legacy_convert_hex_literal_unsupported:ve_blob/);
  assert.throws(() => convertMysqlTableDump(dump("(1,b'1','S','3','0')"), COLUMNS), /legacy_convert_bit_literal_unsupported:ve_blob/);
  assert.throws(() => convertMysqlTableDump(dump("(1,0b1,'S','3','0')"), COLUMNS), /legacy_convert_bit_literal_unsupported:ve_blob/);
});

test("T-02e comentários e comandos de controle do mysqldump não mudam as linhas", () => {
  const sql = [
    "-- MySQL dump; com ponto e vírgula no comentário",
    "/*!40101 SET NAMES utf8mb4 */;",
    dump("(1,_binary 'a;b','S','3','0')").replace("INSERT", "LOCK TABLES `veiculos` WRITE;\n/*!40000 ALTER TABLE `veiculos` DISABLE KEYS */;\nINSERT"),
    "# fim; comentário",
    "UNLOCK TABLES;",
  ].join("\n");
  const extracted = extractNdjsonTable(convertMysqlTableDump(sql, COLUMNS).ndjson, COLUMNS);
  assert.deepEqual(extracted.rows.map((row) => row.ve_blob), ["a;b"]);
});
