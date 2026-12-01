import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TABLE_NAME = /^[a-z][a-z0-9_]*$/;
const SHA256 = /^[a-f0-9]{64}$/;
const COLUMN_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const HEADER_KEY = "$columns";

// Só recusas produzidas pelo validador podem ser exibidas pelo CLI.
// Erros nativos de I/O e parsing podem carregar caminhos e conteúdo privados.
class ManifestValidationError extends Error {}

function fail(message) {
  throw new ManifestValidationError(message);
}

function assertExactKeys(value, allowed, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} deve ser um objeto`);
  }
  const extras = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extras.length > 0) fail(`${label} contém campos não permitidos`);
}

// O recibo identifica um instante real, sem depender do fuso da máquina que o valida.
function assertSnapshotMetadata(snapshot) {
  const timestamp = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(snapshot.captured_at);
  const invalidTimestamp = () => fail("snapshot.captured_at deve ser um instante RFC3339 válido com offset conhecido");
  if (!timestamp) invalidTimestamp();
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, offset] = timestamp;
  const [year, month, day, hour, minute, second] = [yearText, monthText, dayText, hourText, minuteText, secondText].map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59) {
    invalidTimestamp();
  }
  // RFC3339 -00:00 declara offset desconhecido; não estabelece a proveniência temporal.
  if (offset === "-00:00" || (offset !== "Z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4)) > 59))) {
    invalidTimestamp();
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: snapshot.timezone });
  } catch {
    fail("snapshot.timezone deve ser UTC ou um identificador de fuso reconhecido");
  }
  // O arquivo de tabela documentado e lido pelo gerador é NDJSON UTF-8.
  if (!["utf8mb4", "utf8", "utf-8"].includes(snapshot.encoding.toLowerCase())) {
    fail("snapshot.encoding deve ser utf8mb4, utf8 ou utf-8");
  }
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

const MODULE_ID = /^M[0-9]{2}$/;
const EXPECTED_SCHEMA_HEADER = "table;column;module";
const CREATE_TABLE_LINE = /^CREATE TABLE (?:IF NOT EXISTS )?`([^`]+)` \($/;
const COLUMN_LINE = /^\s+`([^`]+)`\s/;
const INDEX_LINE = /^\s+(?:PRIMARY KEY|UNIQUE KEY|UNIQUE INDEX|KEY|INDEX|FULLTEXT KEY|FULLTEXT INDEX|SPATIAL KEY|CONSTRAINT|CHECK)\b/;

// Gera o esquema esperado completo (só METADADO: tabela, coluna e módulo dono) a partir das instruções
// CREATE TABLE do esquema do sistema velho. Lê só o nome da tabela e o nome de cada coluna; tudo fora de um
// bloco CREATE TABLE é ignorado, e nenhum tipo, padrão, comentário ou valor sai daqui. O módulo dono vem do
// mapa `tabela.coluna` → módulo do estudo. Coluna sem dono, dono sem coluna ou linha não reconhecida dentro
// do bloco recusam a geração (fail-closed).
export function expectedSchemaFromCreateTables(sqlText, columnModulesText) {
  const tables = new Map();
  let current = null;
  const lines = sqlText.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (current === null) {
      const created = CREATE_TABLE_LINE.exec(line);
      if (created) {
        const tableName = created[1];
        if (!TABLE_NAME.test(tableName)) fail(`CREATE TABLE com nome de tabela inválido na linha ${index + 1}`);
        if (tables.has(tableName)) fail(`CREATE TABLE duplicado: ${tableName}`);
        current = { name: tableName, columns: [] };
        tables.set(tableName, current.columns);
      } else if (/^\s*CREATE TABLE\b/i.test(line)) {
        fail(`CREATE TABLE fora do formato esperado na linha ${index + 1}`);
      }
      continue;
    }
    if (/^\)/.test(line)) {
      if (current.columns.length === 0) fail(`CREATE TABLE sem colunas: ${current.name}`);
      current = null;
      continue;
    }
    const column = COLUMN_LINE.exec(line);
    if (column) {
      if (!COLUMN_NAME.test(column[1])) fail(`coluna com nome inválido em ${current.name} na linha ${index + 1}`);
      if (current.columns.includes(column[1])) fail(`coluna duplicada: ${current.name}.${column[1]}`);
      current.columns.push(column[1]);
      continue;
    }
    if (INDEX_LINE.test(line)) continue;
    fail(`linha não reconhecida dentro de CREATE TABLE ${current.name} na linha ${index + 1}`);
  }
  if (current !== null) fail(`CREATE TABLE sem fechamento: ${current.name}`);
  if (tables.size === 0) fail("nenhuma instrução CREATE TABLE encontrada");

  const moduleByItem = new Map();
  for (const row of parseDelimited(columnModulesText)) {
    if (row.tipo !== "COL") continue;
    if (!MODULE_ID.test(row.modulo ?? "")) fail(`módulo inválido para ${row.item_id ?? ""}`);
    if (moduleByItem.has(row.item_id)) fail(`coluna com mais de um dono: ${row.item_id}`);
    moduleByItem.set(row.item_id, row.modulo);
  }

  const rows = [];
  const sqlItems = new Set();
  for (const tableName of [...tables.keys()].sort(compareCodeUnits)) {
    for (const column of tables.get(tableName)) {
      const itemId = `${tableName}.${column}`;
      const module = moduleByItem.get(itemId);
      if (!module) fail(`coluna sem módulo dono no mapa do estudo: ${itemId}`);
      sqlItems.add(itemId);
      rows.push({ table: tableName, column, module });
    }
  }
  const orphans = [...moduleByItem.keys()].filter((itemId) => !sqlItems.has(itemId));
  if (orphans.length > 0) fail(`mapa do estudo tem coluna fora do esquema: ${orphans.join(", ")}`);
  return rows;
}

export function expectedSchemaCsv(rows) {
  return `${EXPECTED_SCHEMA_HEADER}\n${rows.map((row) => `${row.table};${row.column};${row.module}\n`).join("")}`;
}

// Lê o arquivo versionado do esquema esperado completo e devolve, por tabela, as colunas com o módulo dono.
export function parseExpectedSchema(expectedSchemaText) {
  const firstLine = expectedSchemaText.split(/\r?\n/, 1)[0];
  if (firstLine !== EXPECTED_SCHEMA_HEADER) fail(`esquema esperado deve começar com o cabeçalho ${EXPECTED_SCHEMA_HEADER}`);
  const byTable = new Map();
  for (const row of parseDelimited(expectedSchemaText)) {
    if (!TABLE_NAME.test(row.table ?? "")) fail(`tabela inválida no esquema esperado: ${row.table ?? ""}`);
    if (!COLUMN_NAME.test(row.column ?? "")) fail(`coluna inválida no esquema esperado: ${row.table}.${row.column ?? ""}`);
    if (!MODULE_ID.test(row.module ?? "")) fail(`módulo inválido no esquema esperado: ${row.table}.${row.column}`);
    if (!byTable.has(row.table)) byTable.set(row.table, new Map());
    const columns = byTable.get(row.table);
    if (columns.has(row.column)) fail(`coluna duplicada no esquema esperado: ${row.table}.${row.column}`);
    columns.set(row.column, row.module);
  }
  if (byTable.size === 0) fail("esquema esperado sem colunas");
  return byTable;
}

function sortedObject(counts) {
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => compareCodeUnits(left, right)));
}

function namesSuffix(names) {
  return names.length > 0 ? ` (${names.join(", ")})` : "";
}

// O `schema_sha256` declarado no recibo tem de ser o hash do esquema RECEBIDO no pacote e também o hash do
// esquema esperado COMPLETO. Em `buildManifest` a comparação coluna a coluna já iguala os dois esquemas; esta
// conferência fica como segunda trava e é testada sozinha.
export function checkSchemaSha256({ declared, receivedSchema, expectedSchema }) {
  const computedSchemaSha256 = receivedSchemaSha256(receivedSchema);
  if (computedSchemaSha256 !== declared) {
    fail(`snapshot.schema_sha256 não confere com o esquema recebido no pacote (calculado: ${computedSchemaSha256})`);
  }
  const expectedSchemaSha256 = receivedSchemaSha256(expectedSchema);
  if (declared !== expectedSchemaSha256) {
    fail(`snapshot.schema_sha256 não confere com o esquema esperado completo (esperado: ${expectedSchemaSha256})`);
  }
  return { computedSchemaSha256, expectedSchemaSha256 };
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
  expectedSchemaText,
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
  assertSnapshotMetadata(snapshot);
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
    if (typeof table.name !== "string" || !TABLE_NAME.test(table.name)) fail(`nome de tabela inválido em tables[${index}]`);
    return table.name;
  });
  assertUnique(receivedNames, "tabela recebida");

  const missing = [...expectedNames].filter((name) => !receivedNames.includes(name)).sort(compareCodeUnits);
  const extra = receivedNames.filter((name) => !expectedNames.has(name)).sort(compareCodeUnits);
  if (missing.length > 0 || extra.length > 0) {
    fail(
      `paridade de tabelas falhou: faltam ${missing.length}${namesSuffix(missing)}; sobram ${extra.length}${namesSuffix(extra)}`,
    );
  }

  // Esquema esperado COMPLETO do sistema velho (todas as tabelas e colunas, com o módulo dono de cada coluna).
  // Ele é a régua do pacote recebido; o inventário M14 é o mapa de destino só das 330 colunas do M14.
  if (typeof expectedSchemaText !== "string") fail("expectedSchemaText (esquema esperado completo) é obrigatório");
  const expectedSchema = parseExpectedSchema(expectedSchemaText);
  const schemaMissingTables = [...expectedNames].filter((name) => !expectedSchema.has(name)).sort(compareCodeUnits);
  const schemaExtraTables = [...expectedSchema.keys()].filter((name) => !expectedNames.has(name)).sort(compareCodeUnits);
  if (schemaMissingTables.length > 0 || schemaExtraTables.length > 0) {
    fail(
      `esquema esperado e inventário de tabelas divergem: faltam ${schemaMissingTables.length}` +
        `${namesSuffix(schemaMissingTables)}; sobram ${schemaExtraTables.length}${namesSuffix(schemaExtraTables)}`,
    );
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

  // As colunas que o esquema esperado atribui ao M14 são exatamente as 330 do inventário M14.
  const m14InExpected = new Set();
  for (const [tableName, columns] of expectedSchema) {
    for (const [column, module] of columns) if (module === "M14") m14InExpected.add(`${tableName}.${column}`);
  }
  const inventoryItems = new Set(schema.map((item) => item.item_id));
  const m14Missing = [...inventoryItems].filter((itemId) => !m14InExpected.has(itemId)).sort(compareCodeUnits);
  const m14Extra = [...m14InExpected].filter((itemId) => !inventoryItems.has(itemId)).sort(compareCodeUnits);
  if (m14Missing.length > 0 || m14Extra.length > 0) {
    fail(
      `esquema esperado e inventário M14 divergem: faltam ${m14Missing.length}${namesSuffix(m14Missing)}` +
        ` como M14; sobram ${m14Extra.length}${namesSuffix(m14Extra)}`,
    );
  }

  // O esquema é medido no PACOTE RECEBIDO: as colunas vêm do cabeçalho de cada arquivo de tabela (e cada
  // registro tem de bater com ele). Para TODA tabela, as colunas recebidas são exatamente as do esquema esperado
  // completo — nem falta nem sobra. Coluna de outro módulo numa tabela compartilhada é aceita e atribuída ao
  // módulo dono. O CSV rastreado é a régua, nunca a fonte do hash.
  const tables = [];
  const receivedSchema = [];
  const receivedItems = [];
  const columnsByModule = {};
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
    const expectedColumns = expectedSchema.get(table.name);
    const missingColumns = [...expectedColumns.keys()].filter((column) => !receivedColumns.has(column));
    const extraColumns = [...receivedColumns].filter((column) => !expectedColumns.has(column));
    if (missingColumns.length > 0 || extraColumns.length > 0) {
      fail(
        `esquema recebido de ${table.name} difere do esquema esperado: faltam ${missingColumns.length}` +
          `${namesSuffix(missingColumns)}; sobram ${extraColumns.length}${namesSuffix(extraColumns)}`,
      );
    }
    const modules = {};
    for (const column of [...receivedColumns].sort(compareCodeUnits)) {
      const module = expectedColumns.get(column);
      modules[module] = (modules[module] ?? 0) + 1;
      columnsByModule[module] = (columnsByModule[module] ?? 0) + 1;
      receivedItems.push({ item_id: `${table.name}.${column}`, module });
    }
    inventoryItemsReceived += inventoryColumnsByTable.get(table.name)?.size ?? 0;
    tables.push({ name: table.name, rows, sha256, columns: receivedColumns.size, modules: sortedObject(modules) });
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

  const { expectedSchemaSha256 } = checkSchemaSha256({
    declared: snapshot.schema_sha256,
    receivedSchema,
    expectedSchema: [...expectedSchema].map(([name, columns]) => ({ name, columns: [...columns.keys()] })),
  });
  receivedItems.sort((left, right) => compareCodeUnits(left.item_id, right.item_id));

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
      expected_schema_column_count: receivedItems.length,
      expected_schema_sha256: expectedSchemaSha256,
      columns_by_module: sortedObject(columnsByModule),
      batch_sha256: batchSha256,
    },
    tables,
    schema,
    received_schema: receivedItems,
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

// Refaz o arquivo versionado do esquema esperado completo quando o esquema do velho mudar:
//   node scripts/legacy-import/manifest.mjs esquema-esperado --create-tables <esquema.sql>
//     --column-modules <itens-do-estudo.csv> --output docs/migracao-legado/esquema-esperado.csv
async function generateExpectedSchema(argv) {
  const args = parseArgs(argv);
  for (const key of ["--create-tables", "--column-modules", "--output"]) {
    if (!args.has(key)) fail(`argumento obrigatório ausente: ${key}`);
  }
  const { readFile } = await import("node:fs/promises");
  const rows = expectedSchemaFromCreateTables(
    await readFile(args.get("--create-tables"), "utf8"),
    await readFile(args.get("--column-modules"), "utf8"),
  );
  writeFileSync(args.get("--output"), expectedSchemaCsv(rows), { encoding: "utf8" });
  const tableCount = new Set(rows.map((row) => row.table)).size;
  process.stdout.write(`esquema esperado gerado: ${tableCount} tabelas, ${rows.length} colunas\n`);
}

async function main(argv) {
  if (argv[0] === "esquema-esperado") return generateExpectedSchema(argv.slice(1));
  const args = parseArgs(argv);
  const required = [
    "--receipt",
    "--table-inventory",
    "--schema-inventory",
    "--expected-schema",
    "--files-root",
    "--output",
  ];
  for (const key of required) if (!args.has(key)) fail(`argumento obrigatório ausente: ${key}`);

  const { readFile } = await import("node:fs/promises");
  let receiptText;
  try {
    receiptText = await readFile(args.get("--receipt"), "utf8");
  } catch {
    fail("não foi possível ler o recibo privado");
  }
  let receipt;
  try {
    receipt = JSON.parse(receiptText);
  } catch {
    fail("recibo privado não é JSON válido");
  }
  const tableInventoryText = await readFile(args.get("--table-inventory"), "utf8");
  const schemaInventoryText = await readFile(args.get("--schema-inventory"), "utf8");
  const expectedSchemaText = await readFile(args.get("--expected-schema"), "utf8");
  const expectedTableCount = Number(args.get("--expected-table-count") ?? 88);
  const expectedTotalRows = Number(args.get("--expected-total-rows") ?? 1_127_662);
  const manifest = await buildManifest({
    receipt,
    tableInventoryText,
    schemaInventoryText,
    expectedSchemaText,
    expectedTableCount,
    expectedTotalRows,
    hashFile: createSafeFileHasher(args.get("--files-root")),
    tableReader: createSafeTableReader(args.get("--files-root")),
  });
  writeFileSync(args.get("--output"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  process.stdout.write(
    `manifesto gerado: ${manifest.summary.table_count} tabelas, ${manifest.summary.row_count} linhas, ` +
      `${manifest.summary.schema_item_count} colunas de esquema, ` +
      `${manifest.summary.expected_schema_column_count} colunas do esquema completo\n`,
  );
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCli) {
  main(process.argv.slice(2)).catch((error) => {
    const message = error instanceof ManifestValidationError
      ? error.message
      : "falha operacional; confira os arquivos e as permissões na área privada";
    process.stderr.write(`manifesto recusado: ${message}\n`);
    process.exitCode = 1;
  });
}
