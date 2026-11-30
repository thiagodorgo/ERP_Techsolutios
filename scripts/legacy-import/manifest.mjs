import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TABLE_NAME = /^[a-z][a-z0-9_]*$/;
const SHA256 = /^[a-f0-9]{64}$/;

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

export async function countFileLines(filePath) {
  let newlines = 0;
  let lastByte = null;
  for await (const chunk of createReadStream(filePath)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    for (let offset = 0; offset < buffer.length; ) {
      const found = buffer.indexOf(0x0a, offset);
      if (found === -1) break;
      newlines += 1;
      offset = found + 1;
    }
    if (buffer.length > 0) lastByte = buffer[buffer.length - 1];
  }
  if (lastByte !== null && lastByte !== 0x0a) newlines += 1;
  return newlines;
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

export function createSafeFileLineCounter(filesRoot) {
  const root = realpathSync(filesRoot);
  const rootPrefix = `${root}${path.sep}`;

  return async (relativeFile, tableName) => {
    const candidate = resolveWithinRoot(root, relativeFile, tableName);
    if (lstatSync(candidate).isSymbolicLink()) fail(`arquivo da tabela ${tableName} não pode ser link simbólico`);
    const real = realpathSync(candidate);
    if (!real.startsWith(rootPrefix)) fail(`arquivo da tabela ${tableName} sai da área privada`);
    return countFileLines(real);
  };
}

export async function buildManifest({
  receipt,
  tableInventoryText,
  schemaInventoryText,
  expectedTableCount = 88,
  expectedTotalRows = 1_127_662,
  hashFile,
  lineCounter,
}) {
  assertExactKeys(receipt, ["snapshot", "tables"], "recebimento");
  assertExactKeys(
    receipt.snapshot,
    ["id", "captured_at", "encoding", "timezone", "schema_sha256"],
    "snapshot",
  );
  if (!Array.isArray(receipt.tables)) fail("tables deve ser uma lista");
  if (typeof hashFile !== "function") fail("hashFile é obrigatório");
  if (typeof lineCounter !== "function") fail("lineCounter é obrigatório");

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

  const tables = [];
  for (const table of receipt.tables) {
    const rows = parseNonNegativeInteger(table.rows, `rows de ${table.name}`);
    const sha256 = await hashFile(table.file, table.name);
    const lines = await lineCounter(table.file, table.name);
    if (!SHA256.test(sha256)) fail(`hash inválido para ${table.name}`);
    if (!Number.isSafeInteger(lines) || lines < 0) fail(`contagem física inválida para ${table.name}`);
    if (lines !== rows) fail(`linhas físicas de ${table.name} (${lines}) diferem da contagem declarada (${rows})`);
    tables.push({ name: table.name, rows, sha256 });
  }
  tables.sort((left, right) => left.name.localeCompare(right.name));
  const totalRows = tables.reduce((total, table) => total + table.rows, 0);
  if (tables.length !== expectedTableCount) fail(`manifesto deve ter ${expectedTableCount} tabelas`);
  if (totalRows !== expectedTotalRows) {
    fail(`soma de linhas deve ser ${expectedTotalRows}; recebeu ${totalRows}`);
  }

  const rawSchema = parseDelimited(schemaInventoryText);
  const schema = rawSchema.map((row) => {
    const itemId = row.item_id ?? "";
    const separator = itemId.indexOf(".");
    if (separator <= 0 || separator === itemId.length - 1) fail(`item de esquema inválido: ${itemId}`);
    const sourceTable = itemId.slice(0, separator);
    if (!TABLE_NAME.test(sourceTable)) fail(`tabela inválida no item de esquema: ${itemId}`);
    if (!expectedNames.has(sourceTable)) fail(`item de esquema aponta tabela fora do inventário: ${itemId}`);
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

  const certifiedSchemaSha256 = createHash("sha256").update(schemaInventoryText, "utf8").digest("hex");
  if (certifiedSchemaSha256 !== snapshot.schema_sha256) {
    fail("snapshot.schema_sha256 não confere com o manifesto de esquema");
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
    lineCounter: createSafeFileLineCounter(args.get("--files-root")),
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
