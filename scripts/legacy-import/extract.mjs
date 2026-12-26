import { createHash } from "node:crypto";
import { sanitizeLegacyCardRow } from "../../src/modules/legacy-import/card-screening.mjs";

/**
 * Extrator determinístico de uma tabela já recebida na área privada.
 * Não abre banco, rede ou provedor externo e não escreve arquivo por conta própria.
 */
export function extractNdjsonTable(text, expectedColumns, table = "") {
  const lines = text.replaceAll("\r\n", "\n").split("\n").filter((line) => line.length > 0);
  if (lines.length === 0) throw new Error("legacy_extract_empty");
  const header = parseLine(lines[0], 1);
  if (!header || !Array.isArray(header.$columns) || Object.keys(header).length !== 1) {
    throw new Error("legacy_extract_header_invalid");
  }
  const columns = [...header.$columns];
  if (columns.some((column) => typeof column !== "string" || column.length === 0)) {
    throw new Error("legacy_extract_header_invalid");
  }
  assertSameColumns(columns, expectedColumns);
  const rows = lines.slice(1).map((line, index) => {
    const row = parseLine(line, index + 2);
    if (!row || Array.isArray(row) || typeof row !== "object") throw new Error(`legacy_extract_row_invalid:${index + 2}`);
    assertSameColumns(Object.keys(row), columns);
    return Object.freeze(sanitizeLegacyCardRow(row, table));
  });
  const canonical = `${rows.map((row) => JSON.stringify(sortObject(row))).join("\n")}${rows.length > 0 ? "\n" : ""}`;
  return Object.freeze({ columns: Object.freeze(columns), rows: Object.freeze(rows), sha256: createHash("sha256").update(canonical, "utf8").digest("hex") });
}

function parseLine(line, number) {
  try { return JSON.parse(line); }
  catch { throw new Error(`legacy_extract_json_invalid:${number}`); }
}

function assertSameColumns(actual, expected) {
  const left = [...actual].sort();
  const right = [...expected].sort();
  if (left.length !== right.length || left.some((value, index) => value !== right[index])) {
    throw new Error("legacy_extract_columns_mismatch");
  }
}

function sortObject(value) {
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
}
