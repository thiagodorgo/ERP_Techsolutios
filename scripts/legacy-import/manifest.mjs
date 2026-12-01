import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TABLE_NAME = /^[a-z][a-z0-9_]*$/;
const SHA256 = /^[a-f0-9]{64}$/;
const COLUMN_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const HEADER_KEY = "$columns";

function fail(message) {
  throw new Error(message);
}

function assertExactKeys(value, allowed, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} deve ser um objeto`);
  }
  const extras = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extras.length > 0) fail(`${label} contém campos não permitidos: ${extras.join(", ")}`);
}

export function parseDelimited(text, delimiter = ";") {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field.replace(/\r$/, ""));
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (quoted) fail("CSV inválido: aspas sem fechamento");
  row.push(field.replace(/\r$/, ""));
  if (row.some((value) => value !== "")) rows.push(row);
  if (rows.length === 0) return [];

  const headers = rows[0];
  if (new Set(headers).size !== headers.length) fail("CSV inválido: cabeçalho duplicado");
  return rows.slice(1).map((values, index) => {
    if (values.length !== headers.length) fail(`CSV inválido na linha ${index + 2}`);
    return Object.fromEntries(headers.map((header, column) => [header, values[column]]));
  });
}

function parseNonNegativeInteger(raw, label) {
  if (!/^(0|[1-9][0-9]*)$/.test(String(raw))) fail(`${label} deve ser inteiro não negativo`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) fail(`${label} excede o limite seguro`);
  return value;
}

function assertUnique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) fail(`${label} duplicado: ${value}`);
    seen.add(value);
  }
}

function assertNoSecretMaterial(serialized) {
  const forbidden = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /AKIA[0-9A-Z]{16}/,
    /"(?:password|secret|access_key|private_key|credential|token_value)"\s*:/i,
    /(?:postgres|mysql|redis):\/\/[^\s"/]+:[^\s"@]+@/i,
  ];
  if (forbidden.some((pattern) => pattern.test(serialized))) {
    fail("material sensível recusado pelo manifesto");
  }
}

export async function sha256File(filePath) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  return digest.digest("hex");
}

function compareCodeUnits(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function parseTableHeader(value, tableName) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Array.isArray(value[HEADER_KEY])
  ) {
    fail(`arquivo da tabela ${tableName}: a primeira linha deve ser o cabeçalho {"${HEADER_KEY}": [...]}`);
  }
  const columns = value[HEADER_KEY];
  if (columns.length === 0) fail(`arquivo da tabela ${tableName}: cabeçalho sem colunas`);
  for (const column of columns) {
    if (typeof column !== "string" || !COLUMN_NAME.test(column)) {
      fail(`arquivo da tabela ${tableName}: nome de coluna inválido no cabeçalho`);
    }
  }
  assertUnique(columns, `coluna do cabeçalho de ${tableName}`);
  return columns;
}

function assertRecordColumns(value, headerColumns, tableName, lineNumber) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`arquivo da tabela ${tableName}: linha ${lineNumber} não é um objeto JSON`);
  }
  const keys = Object.keys(value);
  if (keys.length === 0) fail(`arquivo da tabela ${tableName}: linha ${lineNumber} sem colunas ({})`);
  const extra = keys.filter((key) => !headerColumns.has(key)).length;
  const missing = headerColumns.size - (keys.length - extra);
  if (extra > 0 || missing > 0) {
    fail(
      `arquivo da tabela ${tableName}: linha ${lineNumber} não bate com o cabeçalho (faltam ${missing} colunas; sobram ${extra})`,
    );
  }
}

// Lê um arquivo de tabela do pacote: 1ª linha = cabeçalho {"$columns": [...]}, depois um registro JSON por
// linha física (LF ou CRLF). Devolve as colunas lidas do próprio arquivo e a contagem física de registros.
// Nenhum valor de linha sai daqui: as mensagens citam só tabela, número da linha e contagens.
export async function readTableFile(filePath, tableName = "arquivo") {
  let headerColumns = null;
  let header = null;
  let rows = 0;
  let lineNumber = 0;

  const handleLine = (bytes) => {
    lineNumber += 1;
    // O CR de um fim de linha CRLF fica no texto: para o JSON ele é espaço em branco e não muda o valor.
    let value;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      fail(`arquivo da tabela ${tableName}: linha ${lineNumber} não é JSON válido`);
    }
    if (header === null) {
      header = parseTableHeader(value, tableName);
      headerColumns = new Set(header);
      return;
    }
    assertRecordColumns(value, headerColumns, tableName, lineNumber);
    rows += 1;
  };

  let pending = [];
  for await (const chunk of createReadStream(filePath)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let offset = 0;
    for (;;) {
      const found = buffer.indexOf(0x0a, offset);
      if (found === -1) {
        if (offset < buffer.length) pending.push(buffer.subarray(offset));
        break;
      }
      pending.push(buffer.subarray(offset, found));
      handleLine(Buffer.concat(pending));
      pending = [];
      offset = found + 1;
    }
  }
  if (pending.length > 0) handleLine(Buffer.concat(pending));
  if (header === null) fail(`arquivo da tabela ${tableName}: arquivo vazio, sem cabeçalho de colunas`);
  return { columns: [...header], rows };
}

// Texto canônico do esquema RECEBIDO: uma linha `tabela.coluna` + LF por coluna, tabelas e colunas em
// ordem de unidade de código. Não depende do fim de linha do pacote nem da ordem das colunas no arquivo.
export function canonicalSchemaText(receivedTables) {
  return receivedTables
    .map((table) => ({ name: table.name, columns: [...table.columns].sort(compareCodeUnits) }))
    .sort((left, right) => compareCodeUnits(left.name, right.name))
    .flatMap((table) => table.columns.map((column) => `${table.name}.${column}\n`))
    .join("");
}

export function receivedSchemaSha256(receivedTables) {
  return createHash("sha256").update(canonicalSchemaText(receivedTables), "utf8").digest("hex");
}

export function resolveWithinRoot(root, relativeFile, tableName = "arquivo") {
  if (typeof relativeFile !== "string" || relativeFile === "" || path.isAbsolute(relativeFile)) {
    fail(`arquivo da tabela ${tableName} deve ser caminho relativo`);
  }
  const rootPrefix = `${root}${path.sep}`;
  const candidate = path.resolve(root, relativeFile);
  if (!candidate.startsWith(rootPrefix)) fail(`arquivo da tabela ${tableName} sai da área privada`);
  return candidate;
}

export function createSafeFileHasher(filesRoot) {
  const root = realpathSync(filesRoot);
  const rootPrefix = `${root}${path.sep}`;

  return async (relativeFile, tableName) => {
    const candidate = resolveWithinRoot(root, relativeFile, tableName);
    if (lstatSync(candidate).isSymbolicLink()) fail(`arquivo da tabela ${tableName} não pode ser link simbólico`);
    const real = realpathSync(candidate);
    if (!real.startsWith(rootPrefix)) fail(`arquivo da tabela ${tableName} sai da área privada`);
    return sha256File(real);
  };
}

export function createSafeTableReader(filesRoot) {
  const root = realpathSync(filesRoot);
  const rootPrefix = `${root}${path.sep}`;

  return async (relativeFile, tableName) => {
    const candidate = resolveWithinRoot(root, relativeFile, tableName);
    if (lstatSync(candidate).isSymbolicLink()) fail(`arquivo da tabela ${tableName} não pode ser link simbólico`);
    const real = realpathSync(candidate);
    if (!real.startsWith(rootPrefix)) fail(`arquivo da tabela ${tableName} sai da área privada`);
    return readTableFile(real, tableName);
  };
}

export async function buildManifest({
  receipt,
  tableInventoryText,
  schemaInventoryText,
  expectedTableCount = 88,
  expectedTotalRows = 1_127_662,
  hashFile,
  tableReader,
}) {
  assertExactKeys(receipt, ["snapshot", "tables"], "recebimento");
  assertExactKeys(
    receipt.snapshot,
    ["id", "captured_at", "encoding", "timezone", "schema_sha256"],
    "snapshot",
  );
  if (!Array.isArray(receipt.tables)) fail("tables deve ser uma lista");
  if (typeof hashFile !== "function") fail("hashFile é obrigatório");
  if (typeof tableReader !== "function") fail("tableReader é obrigatório");

  const snapshot = receipt.snapshot;
  for (const key of ["id", "captured_at", "encoding", "timezone"]) {
    if (typeof snapshot[key] !== "string" || snapshot[key].trim() === "") fail(`snapshot.${key} é obrigatório`);
  }
  if (!SHA256.test(snapshot.schema_sha256)) fail("snapshot.schema_sha256 deve ser SHA-256 em hexadecimal");

  const expectedTables = parseDelimited(tableInventoryText).map((row) => {
    if (!TABLE_NAME.test(row.table ?? "")) fail(`nome de tabela inválido no inventário: ${row.table ?? ""}`);
    parseNonNegativeInteger(row.study_rows, `study_rows de ${row.table}`);
    return { name: row.table };
  });
  assertUnique(expectedTables.map((table) => table.name), "tabela do inventário");
  if (expectedTables.length !== expectedTableCount) {
    fail(`inventário deve ter ${expectedTableCount} tabelas; recebeu ${expectedTables.length}`);
  }

  const expectedNames = new Set(expectedTables.map((table) => table.name));
  const receivedNames = receipt.tables.map((table, index) => {
    assertExactKeys(table, ["name", "rows", "file"], `tables[${index}]`);
    if (!TABLE_NAME.test(table.name ?? "")) fail(`nome de tabela inválido: ${table.name ?? ""}`);
    return table.name;
  });
  assertUnique(receivedNames, "tabela recebida");

  const missing = [...expectedNames].filter((name) => !receivedNames.includes(name));
  const extra = receivedNames.filter((name) => !expectedNames.has(name));
  if (missing.length > 0 || extra.length > 0) {
    fail(`paridade de tabelas falhou: faltam ${missing.length}; sobram ${extra.length}`);
  }

  const rawSchema = parseDelimited(schemaInventoryText);
  const inventoryColumnsByTable = new Map();
  const schema = rawSchema.map((row) => {
    const itemId = row.item_id ?? "";
    const separator = itemId.indexOf(".");
    if (separator <= 0 || separator === itemId.length - 1) fail(`item de esquema inválido: ${itemId}`);
    const sourceTable = itemId.slice(0, separator);
    const sourceColumn = itemId.slice(separator + 1);
    if (!TABLE_NAME.test(sourceTable)) fail(`tabela inválida no item de esquema: ${itemId}`);
    if (!COLUMN_NAME.test(sourceColumn)) fail(`coluna inválida no item de esquema: ${itemId}`);
    if (!expectedNames.has(sourceTable)) fail(`item de esquema aponta tabela fora do inventário: ${itemId}`);
    if (!inventoryColumnsByTable.has(sourceTable)) inventoryColumnsByTable.set(sourceTable, new Set());
    inventoryColumnsByTable.get(sourceTable).add(sourceColumn);
    return {
      item_id: itemId,
      source_table: sourceTable,
      item_type: row.tipo,
      erp_status: row.status_erp,
      usage: row.em_uso,
      always_empty: row.em_uso === "sempre_vazia",
    };
  });
  assertUnique(schema.map((item) => item.item_id), "item de esquema");
  if (schema.length !== 330) fail(`manifesto de esquema deve ter 330 colunas; recebeu ${schema.length}`);
  const alwaysEmpty = schema.filter((item) => item.always_empty).length;
  if (alwaysEmpty !== 59) fail(`manifesto de esquema deve marcar 59 colunas sempre vazias; recebeu ${alwaysEmpty}`);

  // O esquema é medido no PACOTE RECEBIDO: as colunas vêm do cabeçalho de cada arquivo de tabela (e cada
  // registro tem de bater com ele). Para toda tabela do inventário M14, as colunas recebidas são exatamente as
  // do inventário — nem falta nem sobra. O inventário rastreado é o denominador, nunca a fonte do hash.
  const tables = [];
  const receivedSchema = [];
  let inventoryItemsReceived = 0;
  for (const table of receipt.tables) {
    const rows = parseNonNegativeInteger(table.rows, `rows de ${table.name}`);
    const sha256 = await hashFile(table.file, table.name);
    const received = await tableReader(table.file, table.name);
    if (!SHA256.test(sha256)) fail(`hash inválido para ${table.name}`);
    if (received === null || typeof received !== "object" || !Array.isArray(received.columns)) {
      fail(`leitura inválida do arquivo da tabela ${table.name}`);
    }
    if (!Number.isSafeInteger(received.rows) || received.rows < 0) fail(`contagem física inválida para ${table.name}`);
    if (received.rows !== rows) {
      fail(`linhas físicas de ${table.name} (${received.rows}) diferem da contagem declarada (${rows})`);
    }
    const receivedColumns = new Set(received.columns);
    if (receivedColumns.size === 0 || receivedColumns.size !== received.columns.length) {
      fail(`colunas recebidas inválidas para ${table.name}`);
    }
    const inventoryColumns = inventoryColumnsByTable.get(table.name);
    if (inventoryColumns) {
      const missingColumns = [...inventoryColumns].filter((column) => !receivedColumns.has(column));
      const extraColumns = [...receivedColumns].filter((column) => !inventoryColumns.has(column));
      if (missingColumns.length > 0 || extraColumns.length > 0) {
        fail(
          `esquema recebido de ${table.name} difere do inventário: faltam ${missingColumns.length}` +
            `${missingColumns.length > 0 ? ` (${missingColumns.join(", ")})` : ""}; sobram ${extraColumns.length}` +
            `${extraColumns.length > 0 ? ` (${extraColumns.join(", ")})` : ""}`,
        );
      }
      inventoryItemsReceived += inventoryColumns.size;
    }
    tables.push({ name: table.name, rows, sha256 });
    receivedSchema.push({ name: table.name, columns: [...receivedColumns] });
  }
  tables.sort((left, right) => left.name.localeCompare(right.name));
  const totalRows = tables.reduce((total, table) => total + table.rows, 0);
  if (tables.length !== expectedTableCount) fail(`manifesto deve ter ${expectedTableCount} tabelas`);
  if (totalRows !== expectedTotalRows) {
    fail(`soma de linhas deve ser ${expectedTotalRows}; recebeu ${totalRows}`);
  }
  if (inventoryItemsReceived !== schema.length) {
    fail(`esquema recebido cobre ${inventoryItemsReceived} de ${schema.length} itens do inventário`);
  }

  const computedSchemaSha256 = receivedSchemaSha256(receivedSchema);
  if (computedSchemaSha256 !== snapshot.schema_sha256) {
    fail(`snapshot.schema_sha256 não confere com o esquema recebido no pacote (calculado: ${computedSchemaSha256})`);
  }

  const zeroLineTables = ["feriados_municipais", "log_navegacao", "notificacao", "veiculos_renajud"];
  for (const tableName of zeroLineTables) {
    const table = tables.find((candidate) => candidate.name === tableName);
    if (!table || table.rows !== 0) fail(`${tableName} deve constar com zero linhas`);
  }

  const batchSha256 = createHash("sha256")
    .update(
      tables
        .map((table) => `${table.name}\0${table.rows}\0${table.sha256}\n`)
        .join(""),
    )
    .digest("hex");

  const manifest = {
    manifest_version: "legacy-receipt@2026-11-30.b-leg-m14-01",
    snapshot: { ...snapshot },
    summary: {
      table_count: tables.length,
      row_count: totalRows,
      schema_item_count: schema.length,
      always_empty_schema_items: alwaysEmpty,
      batch_sha256: batchSha256,
    },
    tables,
    schema,
  };
  assertNoSecretMaterial(JSON.stringify(manifest));
  return manifest;
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) fail("argumentos devem ser pares --nome valor");
    values.set(key, value);
  }
  return values;
}

async function main(argv) {
  const args = parseArgs(argv);
  const required = ["--receipt", "--table-inventory", "--schema-inventory", "--files-root", "--output"];
  for (const key of required) if (!args.has(key)) fail(`argumento obrigatório ausente: ${key}`);

  const { readFile } = await import("node:fs/promises");
  const receipt = JSON.parse(await readFile(args.get("--receipt"), "utf8"));
  const tableInventoryText = await readFile(args.get("--table-inventory"), "utf8");
  const schemaInventoryText = await readFile(args.get("--schema-inventory"), "utf8");
  const expectedTableCount = Number(args.get("--expected-table-count") ?? 88);
  const expectedTotalRows = Number(args.get("--expected-total-rows") ?? 1_127_662);
  const manifest = await buildManifest({
    receipt,
    tableInventoryText,
    schemaInventoryText,
    expectedTableCount,
    expectedTotalRows,
    hashFile: createSafeFileHasher(args.get("--files-root")),
    tableReader: createSafeTableReader(args.get("--files-root")),
  });
  writeFileSync(args.get("--output"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  process.stdout.write(
    `manifesto gerado: ${manifest.summary.table_count} tabelas, ${manifest.summary.row_count} linhas, ${manifest.summary.schema_item_count} colunas de esquema\n`,
  );
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCli) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`manifesto recusado: ${error instanceof Error ? error.message : "erro desconhecido"}\n`);
    process.exitCode = 1;
  });
}
