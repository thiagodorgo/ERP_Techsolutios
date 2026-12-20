const LEGACY_SQL_INTRODUCERS = new Set(["_binary", "_utf8mb4", "_latin1", "_utf8"]);

/**
 * Converte o dump MySQL de uma tabela já recebida na área privada para o
 * contrato NDJSON do extrator. Não abre arquivo, banco ou rede.
 */
export function convertMysqlTableDump(sqlText, expectedColumns) {
  const statements = splitSqlStatements(sqlText);
  const schema = parseCreateTable(statements);
  assertColumns(schema.columns, expectedColumns);

  const rows = [];
  for (const statement of statements) {
    if (!/^(?:INSERT|REPLACE)\b/iu.test(statement)) continue;
    const plain = /^INSERT\s+INTO\s+`([^`]+)`\s+VALUES\s*/iu.exec(statement);
    if (!plain) throw new Error(`legacy_convert_insert_form_unsupported:${rows.length + 1}`);
    if (plain[1] !== schema.table) continue;
    const terminated = `${statement};`;
    const parsed = parseInsertRows(terminated, plain[0].length, schema.columns, rows.length);
    if (parsed.end !== terminated.length) {
      throw new Error(`legacy_convert_insert_terminator_invalid:${rows.length + parsed.rows.length}`);
    }
    rows.push(...parsed.rows);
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

/**
 * Separa o dump em instruções terminadas por `;` FORA de literal e de comentário. Literais ('…', "…", `…`)
 * passam intactos; comentários (`-- `, `#`, `/* … *\/`) viram um espaço. Texto de INSERT dentro de um valor
 * nunca é lido como instrução, e o que sobra sem `;` no fim falha fechado.
 */
function splitSqlStatements(sqlText) {
  const statements = [];
  let parts = [];
  let segment = 0;
  let cursor = 0;
  while (cursor < sqlText.length) {
    const char = sqlText[cursor];
    if (char === "'" || char === "\"" || char === "`") {
      cursor = skipQuoted(sqlText, cursor, char);
      continue;
    }
    const commentEnd = commentEndAt(sqlText, cursor);
    if (commentEnd !== -1) {
      parts.push(sqlText.slice(segment, cursor), " ");
      cursor = commentEnd;
      segment = cursor;
      continue;
    }
    if (char === ";") {
      parts.push(sqlText.slice(segment, cursor));
      const statement = parts.join("").trim();
      if (statement.length > 0) statements.push(statement);
      parts = [];
      cursor += 1;
      segment = cursor;
      continue;
    }
    cursor += 1;
  }
  parts.push(sqlText.slice(segment));
  if (parts.join("").trim().length > 0) throw new Error("legacy_convert_statement_unterminated");
  return statements;
}

function skipQuoted(sqlText, start, quote) {
  let cursor = start + 1;
  while (cursor < sqlText.length) {
    const char = sqlText[cursor];
    if (char === "\\" && quote !== "`") {
      cursor += 2;
      continue;
    }
    if (char === quote) {
      if (sqlText[cursor + 1] === quote) {
        cursor += 2;
        continue;
      }
      return cursor + 1;
    }
    cursor += 1;
  }
  throw new Error("legacy_convert_string_unterminated");
}

function commentEndAt(sqlText, cursor) {
  const char = sqlText[cursor];
  if (char === "#" || (char === "-" && sqlText[cursor + 1] === "-" && /\s/u.test(sqlText[cursor + 2] ?? "\n"))) {
    const newline = sqlText.indexOf("\n", cursor);
    return newline === -1 ? sqlText.length : newline + 1;
  }
  if (char === "/" && sqlText[cursor + 1] === "*") {
    const close = sqlText.indexOf("*/", cursor + 2);
    if (close === -1) throw new Error("legacy_convert_comment_unterminated");
    return close + 2;
  }
  return -1;
}

function parseCreateTable(statements) {
  const statement = statements.find((candidate) => /^CREATE\s+TABLE\b/iu.test(candidate));
  const match = statement
    ? /^CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+`([^`]+)`\s*\(([\s\S]*)\)\s*ENGINE\b/iu.exec(statement)
    : null;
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
  if (/^0x/iu.test(token) || /^x'/iu.test(token)) throw new Error(`legacy_convert_hex_literal_unsupported:${column ?? "extra"}`);
  if (/^0b/iu.test(token) || /^b'/iu.test(token)) throw new Error(`legacy_convert_bit_literal_unsupported:${column ?? "extra"}`);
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
