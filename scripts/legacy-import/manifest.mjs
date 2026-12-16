import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TABLE_NAME = /^[a-z][a-z0-9_]*$/;
const SHA256 = /^[a-f0-9]{64}$/;
const COLUMN_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const HEADER_KEY = "$columns";

// ---------------------------------------------------------------------------
// Saída de erro em UM ponto único (emenda E-M14-01, CLAUDE.md §2.8).
//
// Toda recusa produzida pelo validador carrega um código estável e, no máximo, o número da linha e o campo
// estrutural (posição). Nenhum valor, caminho, hash, nome de arquivo, nome de tabela/coluna ou conteúdo entra
// na mensagem. Erros nativos de I/O e parsing podem carregar caminhos e conteúdo privados; por isso o CLI os
// troca por uma mensagem genérica no formatador único.
// ---------------------------------------------------------------------------

const ERROR_CODES = Object.freeze({
  OBJETO_ESPERADO: true,
  CAMPOS_NAO_PERMITIDOS: true,
  DUPLICADO: true,
  INTEIRO_INVALIDO: true,
  INTEIRO_EXCEDE_LIMITE: true,
  MATERIAL_SENSIVEL: true,
  CSV_ASPA_SEM_FECHAMENTO: true,
  CSV_CABECALHO_DUPLICADO: true,
  CSV_LINHA_IRREGULAR: true,
  SNAPSHOT_CAPTURED_AT_INVALIDO: true,
  SNAPSHOT_TIMEZONE_INVALIDO: true,
  SNAPSHOT_ENCODING_INVALIDO: true,
  SNAPSHOT_CAMPO_OBRIGATORIO: true,
  SNAPSHOT_SCHEMA_SHA256_INVALIDO: true,
  ARQUIVO_CABECALHO_INVALIDO: true,
  ARQUIVO_CABECALHO_SEM_COLUNAS: true,
  ARQUIVO_CABECALHO_COLUNA_INVALIDA: true,
  ARQUIVO_CABECALHO_COLUNA_DUPLICADA: true,
  ARQUIVO_LINHA_NAO_OBJETO: true,
  ARQUIVO_LINHA_SEM_COLUNAS: true,
  ARQUIVO_LINHA_COLUNAS_DIVERGENTES: true,
  ARQUIVO_JSON_INVALIDO: true,
  ARQUIVO_UTF8_INVALIDO: true,
  ARQUIVO_VAZIO: true,
  CREATE_TABLE_NOME_INVALIDO: true,
  CREATE_TABLE_DUPLICADO: true,
  CREATE_TABLE_FORMATO_INVALIDO: true,
  CREATE_TABLE_SEM_COLUNAS: true,
  CREATE_TABLE_COLUNA_NOME_INVALIDO: true,
  CREATE_TABLE_COLUNA_DUPLICADA: true,
  CREATE_TABLE_LINHA_NAO_RECONHECIDA: true,
  CREATE_TABLE_SEM_FECHAMENTO: true,
  NENHUM_CREATE_TABLE: true,
  MODULO_INVALIDO: true,
  COLUNA_MULTIPLOS_DONOS: true,
  COLUNA_SEM_DONO: true,
  COLUNA_FORA_DO_ESQUEMA: true,
  ESQUEMA_ESPERADO_CABECALHO: true,
  ESQUEMA_ESPERADO_TABELA_INVALIDA: true,
  ESQUEMA_ESPERADO_COLUNA_INVALIDA: true,
  ESQUEMA_ESPERADO_MODULO_INVALIDO: true,
  ESQUEMA_ESPERADO_COLUNA_DUPLICADA: true,
  ESQUEMA_ESPERADO_SEM_COLUNAS: true,
  SCHEMA_SHA256_DIVERGE_RECEBIDO: true,
  SCHEMA_SHA256_DIVERGE_ESPERADO: true,
  CAMINHO_ABSOLUTO: true,
  CAMINHO_ESCAPA_AREA_PRIVADA: true,
  SYMLINK_NAO_PERMITIDO: true,
  RECEIPT_TABLES_LISTA: true,
  HASH_FILE_OBRIGATORIO: true,
  TABLE_READER_OBRIGATORIO: true,
  INVENTARIO_TABELA_INVALIDA: true,
  INVENTARIO_CONTAGEM_DIVERGENTE: true,
  TABELA_NOME_INVALIDO: true,
  TABELA_PARIDADE_FALHOU: true,
  ESQUEMA_ESPERADO_OBRIGATORIO: true,
  ESQUEMA_ESPERADO_TABELAS_DIVERGENTES: true,
  ITEM_ESQUEMA_INVALIDO: true,
  ITEM_ESQUEMA_CONTAGEM_DIVERGENTE: true,
  ITEM_ESQUEMA_SEMPRE_VAZIAS_DIVERGENTE: true,
  ESQUEMA_ESPERADO_M14_DIVERGENTE: true,
  HASH_INVALIDO: true,
  LEITURA_INVALIDA: true,
  CONTAGEM_FISICA_INVALIDA: true,
  LINHAS_FISICAS_DIVERGENTES: true,
  COLUNAS_RECEBIDAS_INVALIDAS: true,
  ESQUEMA_RECEBIDO_DIVERGE: true,
  SOMA_LINHAS_DIVERGENTE: true,
  TABELA_ZERO_LINHAS_DIVERGENTE: true,
  ARGUMENTOS_PARES: true,
  ARGUMENTO_OBRIGATORIO: true,
  RECIBO_ILEGIVEL: true,
  RECIBO_JSON_INVALIDO: true,
  MEDIA_LISTA_ESPERADA: true,
  MEDIA_REFERENCIA_INVALIDA: true,
  MEDIA_TIPO_INVALIDO: true,
  MEDIA_SHA256_INVALIDO: true,
  MEDIA_TRANSFORM_INVALIDO: true,
  MEDIA_DUPLICADA: true,
  MEDIA_LEITURA_INVALIDA: true,
  MEDIA_BYTES_DIVERGENTES: true,
  MEDIA_SHA256_DIVERGENTE: true,
  MEDIA_PARIDADE_FALHOU: true,
  MEDIA_LEITOR_OBRIGATORIO: true,
  DATABASE_LISTA_ESPERADA: true,
  DATABASE_REFERENCIA_INVALIDA: true,
  DATABASE_TIPO_INVALIDO: true,
  DATABASE_SHA256_INVALIDO: true,
  DATABASE_DUPLICADA: true,
  DATABASE_LEITURA_INVALIDA: true,
  DATABASE_BYTES_DIVERGENTES: true,
  DATABASE_SHA256_DIVERGENTE: true,
  DATABASE_PARIDADE_FALHOU: true,
});

export const MANIFEST_ERROR_CODES = Object.freeze(Object.keys(ERROR_CODES));

const FIELD_PATTERN = /^[a-z0-9_.\[\]]+$/;

export class ManifestValidationError extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.name = "ManifestValidationError";
    this.code = code;
    this.line = Number.isSafeInteger(detail.line) && detail.line >= 1 ? detail.line : null;
    this.field = typeof detail.field === "string" && FIELD_PATTERN.test(detail.field) ? detail.field : null;
  }
}

function fail(code, detail = {}) {
  if (!Object.hasOwn(ERROR_CODES, code)) throw new Error(`código de erro desconhecido do manifesto: ${code}`);
  throw new ManifestValidationError(code, detail);
}

// O ÚNICO ponto que transforma um erro do M14 em texto para stderr/stdout/log. Só emite código, linha e campo.
export function formatManifestError(error) {
  if (error instanceof ManifestValidationError) {
    const parts = [`ERRO-M14:${error.code}`];
    if (error.line !== null) parts.push(`linha ${error.line}`);
    if (error.field !== null) parts.push(`campo ${error.field}`);
    return parts.join("; ");
  }
  return "falha operacional; confira os arquivos e as permissões na área privada";
}

// O ÚNICO ponto que publica erro do M14 em stderr: troca o erro pelo texto do formatador único.
function writeCliError(error) {
  process.stderr.write(`manifesto recusado: ${formatManifestError(error)}\n`);
}

function assertExactKeys(value, allowed, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("OBJETO_ESPERADO", { field: label });
  }
  const extras = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extras.length > 0) fail("CAMPOS_NAO_PERMITIDOS", { field: label });
}

// O recibo identifica um instante real, sem depender do fuso da máquina que o valida.
function assertSnapshotMetadata(snapshot) {
  const timestamp = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(snapshot.captured_at);
  const invalidTimestamp = () => fail("SNAPSHOT_CAPTURED_AT_INVALIDO", { field: "snapshot.captured_at" });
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
    fail("SNAPSHOT_TIMEZONE_INVALIDO", { field: "snapshot.timezone" });
  }
  // O arquivo de tabela documentado e lido pelo gerador é NDJSON UTF-8.
  if (!["utf8mb4", "utf8", "utf-8"].includes(snapshot.encoding.toLowerCase())) {
    fail("SNAPSHOT_ENCODING_INVALIDO", { field: "snapshot.encoding" });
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

  if (quoted) fail("CSV_ASPA_SEM_FECHAMENTO");
  row.push(field.replace(/\r$/, ""));
  if (row.some((value) => value !== "")) rows.push(row);
  if (rows.length === 0) return [];

  const headers = rows[0];
  if (new Set(headers).size !== headers.length) fail("CSV_CABECALHO_DUPLICADO");
  return rows.slice(1).map((values, index) => {
    if (values.length !== headers.length) fail("CSV_LINHA_IRREGULAR", { line: index + 2 });
    return Object.fromEntries(headers.map((header, column) => [header, values[column]]));
  });
}

function parseNonNegativeInteger(raw, label) {
  if (!/^(0|[1-9][0-9]*)$/.test(String(raw))) fail("INTEIRO_INVALIDO", { field: label });
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) fail("INTEIRO_EXCEDE_LIMITE", { field: label });
  return value;
}

function assertUnique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) fail("DUPLICADO", { field: label });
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
    fail("MATERIAL_SENSIVEL");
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

function parseTableHeader(value, lineNumber) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Array.isArray(value[HEADER_KEY])
  ) {
    fail("ARQUIVO_CABECALHO_INVALIDO", { line: lineNumber });
  }
  const columns = value[HEADER_KEY];
  if (columns.length === 0) fail("ARQUIVO_CABECALHO_SEM_COLUNAS", { line: lineNumber });
  for (const column of columns) {
    if (typeof column !== "string" || !COLUMN_NAME.test(column)) {
      fail("ARQUIVO_CABECALHO_COLUNA_INVALIDA", { line: lineNumber });
    }
  }
  const seenColumns = new Set();
  for (const column of columns) {
    if (seenColumns.has(column)) fail("ARQUIVO_CABECALHO_COLUNA_DUPLICADA", { line: lineNumber, field: "header" });
    seenColumns.add(column);
  }
  return columns;
}

function assertRecordColumns(value, headerColumns, lineNumber) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("ARQUIVO_LINHA_NAO_OBJETO", { line: lineNumber });
  }
  const keys = Object.keys(value);
  if (keys.length === 0) fail("ARQUIVO_LINHA_SEM_COLUNAS", { line: lineNumber });
  const extra = keys.filter((key) => !headerColumns.has(key)).length;
  const missing = headerColumns.size - (keys.length - extra);
  if (extra > 0 || missing > 0) {
    fail("ARQUIVO_LINHA_COLUNAS_DIVERGENTES", { line: lineNumber });
  }
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

// Lê um arquivo de tabela do pacote: 1ª linha = cabeçalho {"$columns": [...]}, depois um registro JSON por
// linha física (LF ou CRLF). Devolve as colunas lidas do próprio arquivo e a contagem física de registros.
// Nenhum valor de linha sai daqui: as mensagens citam só o código do erro e o número da linha.
// A-01: byte que não é UTF-8 RECUSA o arquivo (erro tipado), sem aceitar parcial.
export async function readTableFile(filePath) {
  const { readFile } = await import("node:fs/promises");
  const bytes = await readFile(filePath);
  let headerColumns = null;
  let header = null;
  let rows = 0;
  let lineNumber = 0;

  const handleLine = (lineBytes) => {
    lineNumber += 1;
    let text;
    try {
      text = utf8Decoder.decode(lineBytes);
    } catch {
      fail("ARQUIVO_UTF8_INVALIDO", { line: lineNumber });
    }
    // O CR de um fim de linha CRLF fica no texto: para o JSON ele é espaço em branco e não muda o valor.
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      fail("ARQUIVO_JSON_INVALIDO", { line: lineNumber });
    }
    if (header === null) {
      header = parseTableHeader(value, lineNumber);
      headerColumns = new Set(header);
      return;
    }
    assertRecordColumns(value, headerColumns, lineNumber);
    rows += 1;
  };

  let start = 0;
  for (let index = 0; index <= bytes.length; index += 1) {
    if (index === bytes.length) {
      if (start < bytes.length) handleLine(bytes.subarray(start));
      break;
    }
    if (bytes[index] === 0x0a) {
      handleLine(bytes.subarray(start, index));
      start = index + 1;
    }
  }
  if (header === null) fail("ARQUIVO_VAZIO");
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
        if (!TABLE_NAME.test(tableName)) fail("CREATE_TABLE_NOME_INVALIDO", { line: index + 1 });
        if (tables.has(tableName)) fail("CREATE_TABLE_DUPLICADO", { line: index + 1 });
        current = { name: tableName, columns: [] };
        tables.set(tableName, current.columns);
      } else if (/^\s*CREATE TABLE\b/i.test(line)) {
        fail("CREATE_TABLE_FORMATO_INVALIDO", { line: index + 1 });
      }
      continue;
    }
    if (/^\)/.test(line)) {
      if (current.columns.length === 0) fail("CREATE_TABLE_SEM_COLUNAS", { line: index + 1 });
      current = null;
      continue;
    }
    const column = COLUMN_LINE.exec(line);
    if (column) {
      if (!COLUMN_NAME.test(column[1])) fail("CREATE_TABLE_COLUNA_NOME_INVALIDO", { line: index + 1 });
      if (current.columns.includes(column[1])) fail("CREATE_TABLE_COLUNA_DUPLICADA", { line: index + 1 });
      current.columns.push(column[1]);
      continue;
    }
    if (INDEX_LINE.test(line)) continue;
    fail("CREATE_TABLE_LINHA_NAO_RECONHECIDA", { line: index + 1 });
  }
  if (current !== null) fail("CREATE_TABLE_SEM_FECHAMENTO");
  if (tables.size === 0) fail("NENHUM_CREATE_TABLE");

  const moduleByItem = new Map();
  for (const row of parseDelimited(columnModulesText)) {
    if (row.tipo !== "COL") continue;
    if (!MODULE_ID.test(row.modulo ?? "")) fail("MODULO_INVALIDO");
    if (moduleByItem.has(row.item_id)) fail("COLUNA_MULTIPLOS_DONOS");
    moduleByItem.set(row.item_id, row.modulo);
  }

  const rows = [];
  const sqlItems = new Set();
  for (const tableName of [...tables.keys()].sort(compareCodeUnits)) {
    for (const column of tables.get(tableName)) {
      const itemId = `${tableName}.${column}`;
      const module = moduleByItem.get(itemId);
      if (!module) fail("COLUNA_SEM_DONO");
      sqlItems.add(itemId);
      rows.push({ table: tableName, column, module });
    }
  }
  const orphans = [...moduleByItem.keys()].filter((itemId) => !sqlItems.has(itemId));
  if (orphans.length > 0) fail("COLUNA_FORA_DO_ESQUEMA");
  return rows;
}

export function expectedSchemaCsv(rows) {
  return `${EXPECTED_SCHEMA_HEADER}\n${rows.map((row) => `${row.table};${row.column};${row.module}\n`).join("")}`;
}

// Lê o arquivo versionado do esquema esperado completo e devolve, por tabela, as colunas com o módulo dono.
export function parseExpectedSchema(expectedSchemaText) {
  const firstLine = expectedSchemaText.split(/\r?\n/, 1)[0];
  if (firstLine !== EXPECTED_SCHEMA_HEADER) fail("ESQUEMA_ESPERADO_CABECALHO");
  const byTable = new Map();
  for (const row of parseDelimited(expectedSchemaText)) {
    if (!TABLE_NAME.test(row.table ?? "")) fail("ESQUEMA_ESPERADO_TABELA_INVALIDA");
    if (!COLUMN_NAME.test(row.column ?? "")) fail("ESQUEMA_ESPERADO_COLUNA_INVALIDA");
    if (!MODULE_ID.test(row.module ?? "")) fail("ESQUEMA_ESPERADO_MODULO_INVALIDO");
    if (!byTable.has(row.table)) byTable.set(row.table, new Map());
    const columns = byTable.get(row.table);
    if (columns.has(row.column)) fail("ESQUEMA_ESPERADO_COLUNA_DUPLICADA");
    columns.set(row.column, row.module);
  }
  if (byTable.size === 0) fail("ESQUEMA_ESPERADO_SEM_COLUNAS");
  return byTable;
}

function sortedObject(counts) {
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => compareCodeUnits(left, right)));
}

// O `schema_sha256` declarado no recibo tem de ser o hash do esquema RECEBIDO no pacote e também o hash do
// esquema esperado COMPLETO. Em `buildManifest` a comparação coluna a coluna já iguala os dois esquemas; esta
// conferência fica como segunda trava e é testada sozinha.
export function checkSchemaSha256({ declared, receivedSchema, expectedSchema }) {
  const computedSchemaSha256 = receivedSchemaSha256(receivedSchema);
  if (computedSchemaSha256 !== declared) {
    fail("SCHEMA_SHA256_DIVERGE_RECEBIDO", { field: "snapshot.schema_sha256" });
  }
  const expectedSchemaSha256 = receivedSchemaSha256(expectedSchema);
  if (declared !== expectedSchemaSha256) {
    fail("SCHEMA_SHA256_DIVERGE_ESPERADO", { field: "snapshot.schema_sha256" });
  }
  return { computedSchemaSha256, expectedSchemaSha256 };
}

export function resolveWithinRoot(root, relativeFile) {
  if (typeof relativeFile !== "string" || relativeFile === "" || path.isAbsolute(relativeFile)) {
    fail("CAMINHO_ABSOLUTO");
  }
  const rootPrefix = `${root}${path.sep}`;
  const candidate = path.resolve(root, relativeFile);
  if (!candidate.startsWith(rootPrefix)) fail("CAMINHO_ESCAPA_AREA_PRIVADA");
  return candidate;
}

export function createSafeFileHasher(filesRoot) {
  const root = realpathSync(filesRoot);
  const rootPrefix = `${root}${path.sep}`;

  return async (relativeFile) => {
    const candidate = resolveWithinRoot(root, relativeFile);
    if (lstatSync(candidate).isSymbolicLink()) fail("SYMLINK_NAO_PERMITIDO");
    const real = realpathSync(candidate);
    if (!real.startsWith(rootPrefix)) fail("CAMINHO_ESCAPA_AREA_PRIVADA");
    return sha256File(real);
  };
}

export function createSafeTableReader(filesRoot) {
  const root = realpathSync(filesRoot);
  const rootPrefix = `${root}${path.sep}`;

  return async (relativeFile) => {
    const candidate = resolveWithinRoot(root, relativeFile);
    if (lstatSync(candidate).isSymbolicLink()) fail("SYMLINK_NAO_PERMITIDO");
    const real = realpathSync(candidate);
    if (!real.startsWith(rootPrefix)) fail("CAMINHO_ESCAPA_AREA_PRIVADA");
    return readTableFile(real);
  };
}

// Leitor seguro de peças opacas (database/media): devolve os bytes físicos e o SHA-256 dos bytes reais, sem
// publicar nenhum valor. As mesmas travas de caminho absoluto, travessia e symlink do leitor de tabelas.
export function createSafeMediaReader(filesRoot) {
  const root = realpathSync(filesRoot);
  const rootPrefix = `${root}${path.sep}`;

  return async (relativeFile) => {
    const candidate = resolveWithinRoot(root, relativeFile);
    if (lstatSync(candidate).isSymbolicLink()) fail("SYMLINK_NAO_PERMITIDO");
    const real = realpathSync(candidate);
    if (!real.startsWith(rootPrefix)) fail("CAMINHO_ESCAPA_AREA_PRIVADA");
    return { bytes: lstatSync(real).size, sha256: await sha256File(real) };
  };
}

// CA-10: campos que uma representação PÚBLICA/auditoria de peça pode carregar. `storageKey` (chave física do
// objeto no armazenamento privado) só existe no canal privado autenticado da F4 e NUNCA entra aqui.
export const PUBLIC_RECEIPT_ALLOWED_FIELDS = Object.freeze([
  "reference",
  "type",
  "bytes",
  "sha256",
  "transform",
]);

// Projeta uma peça do canal privado para a superfície pública/auditoria usando a allowlist positiva: tudo fora
// (storageKey, token, bucket, path físico, base64, PII, tenant_id) é descartado, nunca vazado.
export function toPublicReceiptPiece(piece) {
  return Object.fromEntries(
    PUBLIC_RECEIPT_ALLOWED_FIELDS.filter((field) => Object.hasOwn(piece, field)).map((field) => [field, piece[field]]),
  );
}

const MEDIA_TRANSFORMS = new Set(["none", "jpeg"]);

// Valida a forma de uma peça (database ou media): campos exatos, referência opaca não vazia, tipo não vazio,
// bytes inteiro não negativo e SHA-256 hexadecimal. Nenhum valor sai na mensagem. O prefixo `MEDIA`/`DATABASE`
// escolhe o código de recusa da peça correspondente (CA-02: erro citado nunca vaza valor). Cada código é lançado
// como literal para a varredura de fonte do E-M14-01 item 4.
function assertPieceFields(piece, label, { transformRequired, prefix }) {
  assertExactKeys(piece, ["reference", "type", "bytes", "sha256", ...(transformRequired ? ["transform"] : [])], label);
  if (typeof piece.reference !== "string" || piece.reference.trim() === "") {
    if (prefix === "MEDIA") fail("MEDIA_REFERENCIA_INVALIDA", { field: `${label}.reference` });
    fail("DATABASE_REFERENCIA_INVALIDA", { field: `${label}.reference` });
  }
  if (typeof piece.type !== "string" || piece.type.trim() === "") {
    if (prefix === "MEDIA") fail("MEDIA_TIPO_INVALIDO", { field: `${label}.type` });
    fail("DATABASE_TIPO_INVALIDO", { field: `${label}.type` });
  }
  parseNonNegativeInteger(piece.bytes, `${label}.bytes`);
  if (!SHA256.test(piece.sha256)) {
    if (prefix === "MEDIA") fail("MEDIA_SHA256_INVALIDO", { field: `${label}.sha256` });
    fail("DATABASE_SHA256_INVALIDO", { field: `${label}.sha256` });
  }
  if (transformRequired && !MEDIA_TRANSFORMS.has(piece.transform)) {
    fail("MEDIA_TRANSFORM_INVALIDO", { field: `${label}.transform` });
  }
}

// CA-02: paridade entre o que o recibo declara e o que foi efetivamente lido da área privada. Peça ausente, extra,
// duplicada ou com bytes/sha divergente recusa o lote antes de persistir READY. Falha sem a regra: manifesto fecha
// lote inválido. Mensagens citam código, linha e campo; nunca referência, hash, tamanho ou conteúdo.
function assertPieceParity(prefix, declared, received) {
  if (!Array.isArray(declared)) {
    if (prefix === "MEDIA") fail("MEDIA_LISTA_ESPERADA");
    fail("DATABASE_LISTA_ESPERADA");
  }
  const receivedByReference = new Map((received ?? []).map((entry) => [entry.reference, entry]));
  const seen = new Set();
  for (const [index, piece] of declared.entries()) {
    const label = `${prefix.toLowerCase()}[${index}]`;
    if (seen.has(piece.reference)) {
      if (prefix === "MEDIA") fail("MEDIA_DUPLICADA", { field: `${label}.reference` });
      fail("DATABASE_DUPLICADA", { field: `${label}.reference` });
    }
    seen.add(piece.reference);
    const read = receivedByReference.get(piece.reference);
    if (!read) {
      if (prefix === "MEDIA") fail("MEDIA_PARIDADE_FALHOU");
      fail("DATABASE_PARIDADE_FALHOU");
    }
    if (Number(read.bytes) !== Number(piece.bytes)) {
      if (prefix === "MEDIA") fail("MEDIA_BYTES_DIVERGENTES", { field: `${label}.bytes` });
      fail("DATABASE_BYTES_DIVERGENTES", { field: `${label}.bytes` });
    }
    if (read.sha256 !== piece.sha256) {
      if (prefix === "MEDIA") fail("MEDIA_SHA256_DIVERGENTE", { field: `${label}.sha256` });
      fail("DATABASE_SHA256_DIVERGENTE", { field: `${label}.sha256` });
    }
  }
  const extra = [...receivedByReference.keys()].filter((reference) => !seen.has(reference));
  if (extra.length > 0) {
    if (prefix === "MEDIA") fail("MEDIA_PARIDADE_FALHOU");
    fail("DATABASE_PARIDADE_FALHOU");
  }
  return declared;
}

export function assertMediaParity(declaredMedia, receivedMedia) {
  return assertPieceParity("MEDIA", declaredMedia, receivedMedia);
}

export function assertDatabaseParity(declaredDatabase, receivedDatabase) {
  return assertPieceParity("DATABASE", declaredDatabase, receivedDatabase);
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
  mediaReader,
}) {
  assertExactKeys(receipt, ["snapshot", "tables", "database", "media"], "recebimento");
  assertExactKeys(
    receipt.snapshot,
    ["id", "captured_at", "encoding", "timezone", "schema_sha256"],
    "snapshot",
  );
  if (!Array.isArray(receipt.tables)) fail("RECEIPT_TABLES_LISTA");
  if (typeof hashFile !== "function") fail("HASH_FILE_OBRIGATORIO");
  if (typeof tableReader !== "function") fail("TABLE_READER_OBRIGATORIO");

  const snapshot = receipt.snapshot;
  for (const key of ["id", "captured_at", "encoding", "timezone"]) {
    if (typeof snapshot[key] !== "string" || snapshot[key].trim() === "") {
      fail("SNAPSHOT_CAMPO_OBRIGATORIO", { field: `snapshot.${key}` });
    }
  }
  assertSnapshotMetadata(snapshot);
  if (!SHA256.test(snapshot.schema_sha256)) fail("SNAPSHOT_SCHEMA_SHA256_INVALIDO", { field: "snapshot.schema_sha256" });

  const expectedTables = parseDelimited(tableInventoryText).map((row) => {
    if (!TABLE_NAME.test(row.table ?? "")) fail("INVENTARIO_TABELA_INVALIDA");
    parseNonNegativeInteger(row.study_rows, "study_rows");
    return { name: row.table };
  });
  assertUnique(expectedTables.map((table) => table.name), "inventory");
  if (expectedTables.length !== expectedTableCount) {
    fail("INVENTARIO_CONTAGEM_DIVERGENTE");
  }

  const expectedNames = new Set(expectedTables.map((table) => table.name));
  const receivedNames = receipt.tables.map((table, index) => {
    assertExactKeys(table, ["name", "rows", "file"], `tables[${index}]`);
    if (typeof table.name !== "string" || !TABLE_NAME.test(table.name)) {
      fail("TABELA_NOME_INVALIDO", { field: `tables[${index}].name` });
    }
    return table.name;
  });
  assertUnique(receivedNames, "receipt");

  const missing = [...expectedNames].filter((name) => !receivedNames.includes(name)).sort(compareCodeUnits);
  const extra = receivedNames.filter((name) => !expectedNames.has(name)).sort(compareCodeUnits);
  if (missing.length > 0 || extra.length > 0) {
    fail("TABELA_PARIDADE_FALHOU");
  }

  // Esquema esperado COMPLETO do sistema velho (todas as tabelas e colunas, com o módulo dono de cada coluna).
  // Ele é a régua do pacote recebido; o inventário M14 é o mapa de destino só das 330 colunas do M14.
  if (typeof expectedSchemaText !== "string") fail("ESQUEMA_ESPERADO_OBRIGATORIO");
  const expectedSchema = parseExpectedSchema(expectedSchemaText);
  const schemaMissingTables = [...expectedNames].filter((name) => !expectedSchema.has(name)).sort(compareCodeUnits);
  const schemaExtraTables = [...expectedSchema.keys()].filter((name) => !expectedNames.has(name)).sort(compareCodeUnits);
  if (schemaMissingTables.length > 0 || schemaExtraTables.length > 0) {
    fail("ESQUEMA_ESPERADO_TABELAS_DIVERGENTES");
  }

  const rawSchema = parseDelimited(schemaInventoryText);
  const schema = rawSchema.map((row) => {
    const itemId = row.item_id ?? "";
    const separator = itemId.indexOf(".");
    if (separator <= 0 || separator === itemId.length - 1) fail("ITEM_ESQUEMA_INVALIDO");
    const sourceTable = itemId.slice(0, separator);
    const sourceColumn = itemId.slice(separator + 1);
    if (!TABLE_NAME.test(sourceTable)) fail("ITEM_ESQUEMA_INVALIDO");
    if (!COLUMN_NAME.test(sourceColumn)) fail("ITEM_ESQUEMA_INVALIDO");
    if (!expectedNames.has(sourceTable)) fail("ITEM_ESQUEMA_INVALIDO");
    return {
      item_id: itemId,
      source_table: sourceTable,
      item_type: row.tipo,
      erp_status: row.status_erp,
      usage: row.em_uso,
      always_empty: row.em_uso === "sempre_vazia",
    };
  });
  assertUnique(schema.map((item) => item.item_id), "schema");
  if (schema.length !== 330) fail("ITEM_ESQUEMA_CONTAGEM_DIVERGENTE");
  const alwaysEmpty = schema.filter((item) => item.always_empty).length;
  if (alwaysEmpty !== 59) fail("ITEM_ESQUEMA_SEMPRE_VAZIAS_DIVERGENTE");

  // As colunas que o esquema esperado atribui ao M14 são exatamente as 330 do inventário M14.
  const m14InExpected = new Set();
  for (const [tableName, columns] of expectedSchema) {
    for (const [column, module] of columns) if (module === "M14") m14InExpected.add(`${tableName}.${column}`);
  }
  const inventoryItems = new Set(schema.map((item) => item.item_id));
  const m14Missing = [...inventoryItems].filter((itemId) => !m14InExpected.has(itemId)).sort(compareCodeUnits);
  const m14Extra = [...m14InExpected].filter((itemId) => !inventoryItems.has(itemId)).sort(compareCodeUnits);
  if (m14Missing.length > 0 || m14Extra.length > 0) {
    fail("ESQUEMA_ESPERADO_M14_DIVERGENTE");
  }

  // O esquema é medido no PACOTE RECEBIDO: as colunas vêm do cabeçalho de cada arquivo de tabela (e cada
  // registro tem de bater com ele). Para TODA tabela, as colunas recebidas são exatamente as do esquema esperado
  // completo — nem falta nem sobra. Coluna de outro módulo numa tabela compartilhada é aceita e atribuída ao
  // módulo dono. O CSV rastreado é a régua, nunca a fonte do hash.
  const tables = [];
  const receivedSchema = [];
  const receivedItems = [];
  const columnsByModule = {};
  for (const [tableIndex, table] of receipt.tables.entries()) {
    const rows = parseNonNegativeInteger(table.rows, `tables[${tableIndex}].rows`);
    const sha256 = await hashFile(table.file);
    const received = await tableReader(table.file);
    if (!SHA256.test(sha256)) fail("HASH_INVALIDO", { field: `tables[${tableIndex}]` });
    if (received === null || typeof received !== "object" || !Array.isArray(received.columns)) {
      fail("LEITURA_INVALIDA", { field: `tables[${tableIndex}]` });
    }
    if (!Number.isSafeInteger(received.rows) || received.rows < 0) {
      fail("CONTAGEM_FISICA_INVALIDA", { field: `tables[${tableIndex}].rows` });
    }
    if (received.rows !== rows) {
      fail("LINHAS_FISICAS_DIVERGENTES", { field: `tables[${tableIndex}].rows` });
    }
    const receivedColumns = new Set(received.columns);
    if (receivedColumns.size === 0 || receivedColumns.size !== received.columns.length) {
      fail("COLUNAS_RECEBIDAS_INVALIDAS", { field: `tables[${tableIndex}]` });
    }
    const expectedColumns = expectedSchema.get(table.name);
    const missingColumns = [...expectedColumns.keys()].filter((column) => !receivedColumns.has(column));
    const extraColumns = [...receivedColumns].filter((column) => !expectedColumns.has(column));
    if (missingColumns.length > 0 || extraColumns.length > 0) {
      fail("ESQUEMA_RECEBIDO_DIVERGE", { field: `tables[${tableIndex}]` });
    }
    const modules = {};
    for (const column of [...receivedColumns].sort(compareCodeUnits)) {
      const module = expectedColumns.get(column);
      modules[module] = (modules[module] ?? 0) + 1;
      columnsByModule[module] = (columnsByModule[module] ?? 0) + 1;
      receivedItems.push({ item_id: `${table.name}.${column}`, module });
    }
    tables.push({ name: table.name, rows, sha256, columns: receivedColumns.size, modules: sortedObject(modules) });
    receivedSchema.push({ name: table.name, columns: [...receivedColumns] });
  }
  tables.sort((left, right) => left.name.localeCompare(right.name));
  const totalRows = tables.reduce((total, table) => total + table.rows, 0);
  if (totalRows !== expectedTotalRows) {
    fail("SOMA_LINHAS_DIVERGENTE");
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
    if (!table || table.rows !== 0) fail("TABELA_ZERO_LINHAS_DIVERGENTE");
  }

  const batchSha256 = createHash("sha256")
    .update(
      tables
        .map((table) => `${table.name}\0${table.rows}\0${table.sha256}\n`)
        .join(""),
    )
    .digest("hex");

  // F1: seções database e media do recibo unificado. Recibo antigo (PR #672) não as traz e vale vazio (CA-01),
  // então nenhuma asserção anterior é afrouxada. Cada peça tem referência opaca, tipo, bytes e SHA-256; os bytes e o
  // hash são medidos dos arquivos da área privada — nunca confiados do recibo.
  if (receipt.database !== undefined && !Array.isArray(receipt.database)) fail("DATABASE_LISTA_ESPERADA");
  if (receipt.media !== undefined && !Array.isArray(receipt.media)) fail("MEDIA_LISTA_ESPERADA");
  const database = receipt.database ?? [];
  const media = receipt.media ?? [];
  if ((database.length > 0 || media.length > 0) && typeof mediaReader !== "function") {
    fail("MEDIA_LEITOR_OBRIGATORIO");
  }

  const receivedDatabase = [];
  for (const [index, piece] of database.entries()) {
    assertPieceFields(piece, `database[${index}]`, { transformRequired: false, prefix: "DATABASE" });
    const read = await mediaReader(piece.reference);
    if (!read || typeof read.bytes !== "number" || typeof read.sha256 !== "string") {
      fail("DATABASE_LEITURA_INVALIDA", { field: `database[${index}].reference` });
    }
    receivedDatabase.push({ reference: piece.reference, bytes: read.bytes, sha256: read.sha256 });
  }
  assertDatabaseParity(database, receivedDatabase);

  const receivedMedia = [];
  for (const [index, piece] of media.entries()) {
    assertPieceFields(piece, `media[${index}]`, { transformRequired: true, prefix: "MEDIA" });
    const read = await mediaReader(piece.reference);
    if (!read || typeof read.bytes !== "number" || typeof read.sha256 !== "string") {
      fail("MEDIA_LEITURA_INVALIDA", { field: `media[${index}].reference` });
    }
    receivedMedia.push({ reference: piece.reference, bytes: read.bytes, sha256: read.sha256 });
  }
  assertMediaParity(media, receivedMedia);

  const manifest = {
    contract_version: "legacy-receipt-v2",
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
    database: database.map((piece) => ({
      reference: piece.reference,
      type: piece.type,
      bytes: piece.bytes,
      sha256: piece.sha256,
      transform: "none",
    })),
    media: media.map((piece) => ({
      reference: piece.reference,
      type: piece.type,
      bytes: piece.bytes,
      sha256: piece.sha256,
      transform: piece.transform,
    })),
  };
  assertNoSecretMaterial(JSON.stringify(manifest));
  return manifest;
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) fail("ARGUMENTOS_PARES");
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
    if (!args.has(key)) fail("ARGUMENTO_OBRIGATORIO");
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
  for (const key of required) if (!args.has(key)) fail("ARGUMENTO_OBRIGATORIO");

  const { readFile } = await import("node:fs/promises");
  let receiptText;
  try {
    receiptText = await readFile(args.get("--receipt"), "utf8");
  } catch {
    fail("RECIBO_ILEGIVEL");
  }
  let receipt;
  try {
    receipt = JSON.parse(receiptText);
  } catch {
    fail("RECIBO_JSON_INVALIDO");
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
    mediaReader: createSafeMediaReader(args.get("--files-root")),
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
    writeCliError(error);
    process.exitCode = 1;
  });
}
