const LEGACY_SQL_INTRODUCERS = new Set(["_binary", "_utf8mb4", "_latin1", "_utf8"]);

/**
 * Converte o dump MySQL de uma tabela já recebida na área privada para o
 * contrato NDJSON do extrator. Não abre arquivo, banco ou rede.
 */
export function convertMysqlTableDump(sqlText, expectedColumns) {
  const schema = parseCreateTable(sqlText);
  assertColumns(schema.columns, expectedColumns);

  const rows = [];
  const insertPattern = /INSERT\s+INTO\s+`([^`]+)`\s+VALUES\s*/giu;
  for (const match of sqlText.matchAll(insertPattern)) {
    if (match[1] !== schema.table) continue;
    const start = match.index + match[0].length;
    const parsed = parseInsertRows(sqlText, start, schema.columns, rows.length);
    rows.push(...parsed.rows);
    insertPattern.lastIndex = parsed.end;
  }

  const lines = [
    JSON.stringify({ $columns: schema.columns }),
    ...rows.map((row) => JSON.stringify(row)),
  ];
  return Object.freeze({
    table: schema.table,
    columns: Object.freeze([...schema.columns]),
    ndjson: `${lines.join("\n")}\n`,
  });
}

function parseCreateTable(sqlText) {
  const match = /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+`([^`]+)`\s*\(([\s\S]*?)\)\s*ENGINE\b/iu.exec(sqlText);
  if (!match) throw new Error("legacy_convert_create_table_missing");
  const columns = [...match[2].matchAll(/^\s*`([^`]+)`\s+/gmu)].map((column) => column[1]);
  if (columns.length === 0) throw new Error("legacy_convert_columns_missing");
  return { table: match[1], columns };
}

function assertColumns(actual, expected) {
  if (
    actual.length !== expected.length
    || actual.some((column, index) => column !== expected[index])
  ) {
    throw new Error(`legacy_convert_columns_mismatch:${actual.join(",")}:${expected.join(",")}`);
  }
}

function parseInsertRows(sqlText, start, columns, rowOffset) {
  const rows = [];
  let cursor = start;
  while (cursor < sqlText.length) {
    cursor = skipWhitespace(sqlText, cursor);
    if (sqlText[cursor] === ";") return { rows, end: cursor + 1 };
    if (sqlText[cursor] !== "(") throw new Error(`legacy_convert_tuple_expected:${rowOffset + rows.length + 1}`);
    cursor += 1;

    const values = [];
    while (cursor < sqlText.length) {
      cursor = skipWhitespace(sqlText, cursor);
      if (sqlText[cursor] === ")") {
        cursor += 1;
        break;
      }

      const parsed = parseValue(sqlText, cursor, columns[values.length]);
      values.push(parsed.value);
      cursor = skipWhitespace(sqlText, parsed.end);
      if (sqlText[cursor] === ",") {
        cursor += 1;
        continue;
      }
      if (sqlText[cursor] !== ")") throw new Error(`legacy_convert_tuple_invalid:${rowOffset + rows.length + 1}`);
    }

    const rowNumber = rowOffset + rows.length + 1;
    if (values.length !== columns.length) throw new Error(`legacy_convert_arity_mismatch:${rowNumber}`);
    rows.push(Object.fromEntries(columns.map((column, index) => [column, values[index]])));

    cursor = skipWhitespace(sqlText, cursor);
    if (sqlText[cursor] === ",") {
      cursor += 1;
      continue;
    }
    if (sqlText[cursor] === ";") return { rows, end: cursor + 1 };
    throw new Error(`legacy_convert_insert_terminator_invalid:${rowNumber}`);
  }
  throw new Error("legacy_convert_insert_unterminated");
}

function parseValue(sqlText, start, column) {
  let cursor = start;
  const introducer = /^_[a-z0-9]+/iu.exec(sqlText.slice(cursor));
  if (introducer && LEGACY_SQL_INTRODUCERS.has(introducer[0].toLowerCase())) {
    cursor = skipWhitespace(sqlText, cursor + introducer[0].length);
    if (sqlText[cursor] !== "'") throw new Error(`legacy_convert_introducer_literal_expected:${column ?? "extra"}`);
  }
  if (sqlText[cursor] === "'") return parseQuotedString(sqlText, cursor);

  let end = cursor;
  while (end < sqlText.length && !/[\s,)]/u.test(sqlText[end])) end += 1;
  const token = sqlText.slice(cursor, end);
  if (/^0x/iu.test(token)) throw new Error(`legacy_convert_hex_literal_unsupported:${column ?? "extra"}`);
  if (/^null$/iu.test(token)) return { value: null, end };
  if (token.length === 0) throw new Error(`legacy_convert_value_missing:${column ?? "extra"}`);
  return { value: token, end };
}

function parseQuotedString(sqlText, start) {
  let value = "";
  let cursor = start + 1;
  while (cursor < sqlText.length) {
    const char = sqlText[cursor];
    if (char === "\\") {
      if (cursor + 1 >= sqlText.length) break;
      const escaped = sqlText[cursor + 1];
      value += ({ "0": "\0", b: "\b", n: "\n", r: "\r", t: "\t", Z: "\x1a" })[escaped] ?? escaped;
      cursor += 2;
      continue;
    }
    if (char === "'" && sqlText[cursor + 1] === "'") {
      value += "'";
      cursor += 2;
      continue;
    }
    if (char === "'") return { value, end: cursor + 1 };
    value += char;
    cursor += 1;
  }
  throw new Error("legacy_convert_string_unterminated");
}

function skipWhitespace(text, start) {
  let cursor = start;
  while (cursor < text.length && /\s/u.test(text[cursor])) cursor += 1;
  return cursor;
}
