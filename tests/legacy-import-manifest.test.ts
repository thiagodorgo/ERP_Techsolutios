import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertDatabaseParity,
  assertMediaParity,
  buildManifest,
  checkSchemaSha256,
  createSafeFileHasher,
  createSafeTableReader,
  expectedSchemaCsv,
  expectedSchemaFromCreateTables,
  formatManifestError,
  MANIFEST_ERROR_CODES,
  ManifestValidationError,
  parseDelimited,
  parseExpectedSchema,
  readTableFile,
  resolveWithinRoot,
  sha256File,
} from "../scripts/legacy-import/manifest.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestScript = path.join(repoRoot, "scripts/legacy-import/manifest.mjs");
const tableInventoryPath = path.join(repoRoot, "docs/migracao-legado/inventario-tabelas-estudo.csv");
const schemaInventoryPath = path.join(repoRoot, "docs/migracao-legado/inventario-esquema-m14.csv");
const expectedSchemaPath = path.join(repoRoot, "docs/migracao-legado/esquema-esperado.csv");

// Pasta fixa ao lado deste arquivo. É apagada pelo caminho literal (URL relativa a este arquivo, nunca uma
// variável) antes e depois da suíte, para que nenhuma execução deixe resíduo dentro do repositório.
const staging = fileURLToPath(new URL("./tmp-legacy-import-manifest/", import.meta.url));
before(() => {
  rmSync(new URL("./tmp-legacy-import-manifest/", import.meta.url), { recursive: true, force: true });
});
after(() => {
  rmSync(new URL("./tmp-legacy-import-manifest/", import.meta.url), { recursive: true, force: true });
});

const DRIVE = "C:";
const USERS = "Users";
// Montado por partes (nunca literal): o guarda tests/repo-sem-caminho-local.test.ts varre o
// texto-fonte rastreado e reprova caminho de home escrito por extenso, inclusive neste arquivo.
const RE_CAMINHO_DE_HOME_LOCAL = new RegExp(
  [DRIVE, USERS, ""].join("\\\\") + "|" + [DRIVE, USERS, ""].join("/"),
  "i",
);
const tableInventoryText = readFileSync(tableInventoryPath, "utf8");
const schemaInventoryText = readFileSync(schemaInventoryPath, "utf8");
const expectedSchemaText = readFileSync(expectedSchemaPath, "utf8");
const tables = parseDelimited(tableInventoryText);
const ZERO_LINE_TABLES = new Set(["feriados_municipais", "log_navegacao", "notificacao", "veiculos_renajud"]);

const inventoryColumnsByTable = new Map<string, string[]>();
for (const row of parseDelimited(schemaInventoryText)) {
  const separator = row.item_id.indexOf(".");
  const tableName = row.item_id.slice(0, separator);
  const column = row.item_id.slice(separator + 1);
  inventoryColumnsByTable.set(tableName, [...(inventoryColumnsByTable.get(tableName) ?? []), column]);
}

// Esquema esperado completo (metadado versionado): por tabela, as colunas na ordem do arquivo e o módulo dono.
const expectedRows = parseDelimited(expectedSchemaText);
const expectedColumnsByTable = new Map<string, string[]>();
const moduleByItem = new Map<string, string>();
for (const row of expectedRows) {
  expectedColumnsByTable.set(row.table, [...(expectedColumnsByTable.get(row.table) ?? []), row.column]);
  moduleByItem.set(`${row.table}.${row.column}`, row.module);
}

// Colunas do pacote sintético: as do esquema esperado completo, inclusive as de outros módulos nas tabelas
// compartilhadas com o M14 (o dump real traz a tabela inteira).
function syntheticColumns(tableName: string): string[] {
  return expectedColumnsByTable.get(tableName) ?? [];
}

type ReceivedTable = { name: string; columns: string[] };

// Regra documentada em manifesto-entrada.md, reimplementada aqui de forma independente do gerador:
// uma linha `tabela.coluna` + LF por coluna, tabelas e colunas em ordem de unidade de código.
function expectedSchemaSha256(received: ReceivedTable[]): string {
  const byCodeUnit = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  const text = [...received]
    .sort((left, right) => byCodeUnit(left.name, right.name))
    .map((table) => [...table.columns].sort(byCodeUnit).map((column) => `${table.name}.${column}\n`).join(""))
    .join("");
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const syntheticSchema: ReceivedTable[] = tables.map((table) => ({ name: table.table, columns: syntheticColumns(table.table) }));

function syntheticHash(relativeFile: string): Promise<string> {
  return Promise.resolve(createHash("sha256").update(`fixture:${relativeFile}`).digest("hex"));
}

function syntheticTableReader(receipt: { tables: Array<{ name: string; rows: number }> }) {
  const rowsByName = new Map(receipt.tables.map((table) => [table.name, table.rows]));
  return (_file: string) => {
    const tableName = _file.replace(/^tables\//, "").replace(/\.ndjson$/, "");
    return Promise.resolve({ rows: rowsByName.get(tableName) ?? 0, columns: syntheticColumns(tableName) });
  };
}

function validReceipt() {
  return {
    snapshot: {
      id: "synthetic-study-snapshot",
      captured_at: "2026-11-30T00:00:00Z",
      encoding: "utf8mb4",
      timezone: "UTC",
      schema_sha256: expectedSchemaSha256(syntheticSchema),
    },
    tables: tables.map((table) => ({
      name: table.table,
      rows: Number(table.study_rows),
      file: `tables/${table.table}.ndjson`,
    })),
  };
}

type PackageOptions = {
  lineEnding?: string;
  rowsFor?: (tableName: string) => number;
  headerFor?: (tableName: string) => string[];
  recordFor?: (tableName: string, columns: string[], index: number) => Record<string, unknown>;
  reverseHeader?: boolean;
};

// Pacote sintético em disco (dado 100% inventado): 1ª linha = cabeçalho {"$columns": [...]}, depois um
// registro JSON por linha física. Contagens pequenas: 1 registro por tabela, 0 nas quatro tabelas sem linhas.
function writePackage(name: string, options: PackageOptions = {}) {
  const lineEnding = options.lineEnding ?? "\n";
  const rowsFor = options.rowsFor ?? ((tableName: string) => (ZERO_LINE_TABLES.has(tableName) ? 0 : 1));
  const headerFor = options.headerFor ?? syntheticColumns;
  const recordFor =
    options.recordFor ??
    ((_tableName: string, columns: string[], index: number) =>
      Object.fromEntries(columns.map((column) => [column, `sintetico-${index}`])));
  const dir = path.join(staging, name);
  mkdirSync(path.join(dir, "files", "tables"), { recursive: true });
  const received: ReceivedTable[] = [];
  const receiptTables = tables.map((table) => {
    const header = headerFor(table.table);
    const rows = rowsFor(table.table);
    const writtenHeader = options.reverseHeader ? [...header].reverse() : header;
    const lines = [JSON.stringify({ $columns: writtenHeader })];
    for (let index = 0; index < rows; index += 1) lines.push(JSON.stringify(recordFor(table.table, header, index)));
    writeFileSync(path.join(dir, "files", "tables", `${table.table}.ndjson`), `${lines.join(lineEnding)}${lineEnding}`, "utf8");
    received.push({ name: table.table, columns: header });
    return { name: table.table, rows, file: `tables/${table.table}.ndjson` };
  });
  const receipt = {
    snapshot: {
      id: `snapshot-sintetico-${name}`,
      captured_at: "2026-11-30T00:00:00Z",
      encoding: "utf8mb4",
      timezone: "UTC",
      schema_sha256: expectedSchemaSha256(received),
    },
    tables: receiptTables,
  };
  const totalRows = receiptTables.reduce((total, table) => total + table.rows, 0);
  return { dir, filesRoot: path.join(dir, "files"), receipt, totalRows };
}

type SyntheticPackage = ReturnType<typeof writePackage>;

function buildFromPackage(pkg: SyntheticPackage, receipt = pkg.receipt, totalRows = pkg.totalRows) {
  return buildManifest({
    receipt,
    tableInventoryText,
    schemaInventoryText,
    expectedSchemaText,
    expectedTotalRows: totalRows,
    hashFile: createSafeFileHasher(pkg.filesRoot),
    tableReader: createSafeTableReader(pkg.filesRoot),
  });
}

// O comando documentado em manifesto-entrada.md, executado como processo de verdade.
function runManifestCli(pkg: SyntheticPackage, receipt: unknown, totalRows: number) {
  const receiptPath = path.join(pkg.dir, "recibo.json");
  const outputPath = path.join(pkg.dir, "manifesto.json");
  writeFileSync(receiptPath, JSON.stringify(receipt), "utf8");
  const result = spawnSync(
    process.execPath,
    [
      manifestScript,
      "--receipt",
      receiptPath,
      "--table-inventory",
      tableInventoryPath,
      "--schema-inventory",
      schemaInventoryPath,
      "--expected-schema",
      expectedSchemaPath,
      "--files-root",
      pkg.filesRoot,
      "--expected-table-count",
      "88",
      "--expected-total-rows",
      String(totalRows),
      "--output",
      outputPath,
    ],
    { cwd: repoRoot, encoding: "utf8", timeout: 120_000 },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, outputPath };
}

test("B-LEG-M14-01: manifesto sintético fecha 88 tabelas, 1.127.662 linhas e hashes", async () => {
  const receipt = validReceipt();
  const manifest = await buildManifest({
    receipt,
    tableInventoryText,
    schemaInventoryText,
    expectedSchemaText,
    hashFile: syntheticHash,
    tableReader: syntheticTableReader(receipt),
  });

  assert.equal(manifest.summary.table_count, 88);
  assert.equal(manifest.summary.row_count, 1_127_662);
  assert.match(manifest.summary.batch_sha256, /^[a-f0-9]{64}$/);
  assert.equal(manifest.tables.length, 88);
  assert.ok(manifest.tables.every((table) => /^[a-f0-9]{64}$/.test(table.sha256)));
});

test("B-LEG-M14-01 (T-01): contrato v2 declara legacy-receipt-v2 e preserva o manifesto do PR 672", async () => {
  const receipt = validReceipt();
  const manifest = await buildManifest({
    receipt,
    tableInventoryText,
    schemaInventoryText,
    expectedSchemaText,
    hashFile: syntheticHash,
    tableReader: syntheticTableReader(receipt),
  });
  // Novidade F1 sem tocar no contrato antigo: recibo antigo sem database/media vale vazio.
  assert.equal(manifest.contract_version, "legacy-receipt-v2");
  assert.deepEqual(manifest.database, []);
  assert.deepEqual(manifest.media, []);
  // Números do PR 672 preservados integralmente.
  assert.equal(manifest.summary.table_count, 88);
  assert.equal(manifest.summary.row_count, 1_127_662);
  assert.equal(manifest.summary.expected_schema_column_count, 1674);
  assert.match(manifest.summary.batch_sha256, /^[a-f0-9]{64}$/);
  assert.equal(manifest.tables.length, 88);
});

test("B-LEG-M14-01: paridade recusa tabela ausente e soma divergente", async () => {
  const missingTable = validReceipt();
  const removed = missingTable.tables.pop();
  assert.ok(removed);
  await assert.rejects(
    buildManifest({
      receipt: missingTable,
      tableInventoryText,
      schemaInventoryText,
      expectedSchemaText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(missingTable),
    }),
    /TABELA_PARIDADE_FALHOU/,
  );

  const wrongTotal = validReceipt();
  wrongTotal.tables[0].rows += 1;
  await assert.rejects(
    buildManifest({
      receipt: wrongTotal,
      tableInventoryText,
      schemaInventoryText,
      expectedSchemaText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(wrongTotal),
    }),
    /SOMA_LINHAS_DIVERGENTE/,
  );
});

test("B-LEG-M14-01: snapshot da virada com contagem nova por tabela é aceito quando o total confere", async () => {
  const cutoverReceipt = validReceipt();
  const atendimento = cutoverReceipt.tables.find((table) => table.name === "atendimento");
  assert.ok(atendimento);
  atendimento.rows += 1;

  const manifest = await buildManifest({
    receipt: cutoverReceipt,
    tableInventoryText,
    schemaInventoryText,
    expectedSchemaText,
    expectedTotalRows: 1_127_663,
    hashFile: syntheticHash,
    tableReader: syntheticTableReader(cutoverReceipt),
  });

  assert.equal(manifest.summary.row_count, 1_127_663);
  assert.equal(manifest.tables.find((table) => table.name === "atendimento")?.rows, 20);
});

test("B-LEG-M14-01: esquema cobre 330/330 itens, 59 vazios e quatro tabelas sem linhas", async () => {
  const receipt = validReceipt();
  const manifest = await buildManifest({
    receipt,
    tableInventoryText,
    schemaInventoryText,
    expectedSchemaText,
    hashFile: syntheticHash,
    tableReader: syntheticTableReader(receipt),
  });
  assert.equal(manifest.summary.schema_item_count, 330);
  assert.equal(manifest.summary.always_empty_schema_items, 59);
  assert.equal(new Set(manifest.schema.map((item) => item.item_id)).size, 330);
  for (const tableName of ZERO_LINE_TABLES) {
    assert.equal(manifest.tables.find((table) => table.name === tableName)?.rows, 0);
  }
});

test("B-LEG-M14-01: uma das quatro tabelas formais com linha reprova mesmo com soma preservada", async () => {
  const wrongZeroLineTable = validReceipt();
  const zeroLineTable = wrongZeroLineTable.tables.find((table) => table.name === "feriados_municipais");
  const positiveTable = wrongZeroLineTable.tables.find((table) => table.name === "atendimento");
  assert.ok(zeroLineTable);
  assert.ok(positiveTable);
  zeroLineTable.rows = 1;
  positiveTable.rows -= 1;
  const inventoryWithSameCounts = tableInventoryText
    .replace(/^feriados_municipais;0$/m, "feriados_municipais;1")
    .replace(/^atendimento;19$/m, "atendimento;18");
  await assert.rejects(
    buildManifest({
      receipt: wrongZeroLineTable,
      tableInventoryText: inventoryWithSameCounts,
      schemaInventoryText,
      expectedSchemaText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(wrongZeroLineTable),
    }),
    /TABELA_ZERO_LINHAS_DIVERGENTE/,
  );
});

test("B-LEG-M14-01: coluna do inventário sem manifesto reprova", async () => {
  const schemaLines = schemaInventoryText.trimEnd().split(/\r?\n/);
  const incompleteSchema = `${[schemaLines[0], ...schemaLines.slice(2)].join("\n")}\n`;
  const receipt = validReceipt();
  await assert.rejects(
    buildManifest({
      receipt,
      tableInventoryText,
      schemaInventoryText: incompleteSchema,
      expectedSchemaText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receipt),
    }),
    /ITEM_ESQUEMA_CONTAGEM_DIVERGENTE/,
  );
});

test("B-LEG-M14-01: allowlist e varredura recusam segredo antes de gerar saída", async () => {
  const receiptWithSecretField = {
    ...validReceipt(),
    snapshot: { ...validReceipt().snapshot, access_key: "valor-proibido" },
  };
  await assert.rejects(
    buildManifest({
      receipt: receiptWithSecretField,
      tableInventoryText,
      schemaInventoryText,
      expectedSchemaText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receiptWithSecretField),
    }),
    { message: "CAMPOS_NAO_PERMITIDOS" },
  );

  const receiptWithPrivateKey = validReceipt();
  receiptWithPrivateKey.snapshot.id = "-----BEGIN PRIVATE KEY-----";
  await assert.rejects(
    buildManifest({
      receipt: receiptWithPrivateKey,
      tableInventoryText,
      schemaInventoryText,
      expectedSchemaText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receiptWithPrivateKey),
    }),
    /MATERIAL_SENSIVEL/,
  );
});

test("B-LEG-M14-01: arquivo de tabela não aceita caminho absoluto nem travessia", () => {
  const privateRoot = path.resolve(repoRoot, "private-staging-fixture");
  assert.throws(() => resolveWithinRoot(privateRoot, "../fora.ndjson", "exemplo"), /CAMINHO_ESCAPA_AREA_PRIVADA/);
  assert.throws(() => resolveWithinRoot(privateRoot, path.resolve(repoRoot, "fora.ndjson"), "exemplo"), /CAMINHO_ABSOLUTO/);
  assert.equal(
    resolveWithinRoot(privateRoot, "tables/exemplo.ndjson", "exemplo"),
    path.resolve(privateRoot, "tables/exemplo.ndjson"),
  );
});

test("B-LEG-M14-01: hasher real calcula SHA-256 do conteudo do arquivo", async () => {
  const content = "fixture-sintetico-do-hasher-real";
  const expected = createHash("sha256").update(content).digest("hex");
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "tabela.ndjson");
  await writeFile(tableFile, content, "utf8");
  assert.equal(await sha256File(tableFile), expected);
});

test("B-LEG-M14-01: hasher seguro resolve o arquivo real e recusa travessia", async () => {
  const content = "fixture-sintetico-do-hasher-seguro";
  const expected = createHash("sha256").update(content).digest("hex");
  mkdirSync(staging, { recursive: true });
  await writeFile(path.join(staging, "tabela.ndjson"), content, "utf8");
  const hashFile = createSafeFileHasher(staging);
  assert.equal(await hashFile("tabela.ndjson", "tabela"), expected);
  await assert.rejects(hashFile("../fora.ndjson", "tabela"), /CAMINHO_ESCAPA_AREA_PRIVADA/);
});

test("B-LEG-M14-01: leitor de tabela conta registros físicos de NDJSON real (LF, CRLF e última linha sem quebra)", async () => {
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "contagem.ndjson");
  const header = JSON.stringify({ $columns: ["a"] });
  await writeFile(tableFile, `${header}\n{"a":1}\n{"a":2}\n`, "utf8");
  assert.deepEqual(await readTableFile(tableFile), { columns: ["a"], rows: 2 });
  await writeFile(tableFile, `${header}\r\n{"a":1}\r\n{"a":2}\r\n`, "utf8");
  assert.deepEqual(await readTableFile(tableFile), { columns: ["a"], rows: 2 });
  await writeFile(tableFile, `${header}\n{"a":1}`, "utf8");
  assert.deepEqual(await readTableFile(tableFile), { columns: ["a"], rows: 1 });
  await writeFile(tableFile, `${header}\n`, "utf8");
  assert.deepEqual(await readTableFile(tableFile), { columns: ["a"], rows: 0 });
});

test("B-LEG-M14-01: pacote fisicamente truncado reprova pela contagem de linhas", async () => {
  const pkg = writePackage("truncado");
  const receipt = structuredClone(pkg.receipt);
  const atendimento = receipt.tables.find((table) => table.name === "atendimento");
  assert.ok(atendimento);
  atendimento.rows = 42;
  await assert.rejects(
    buildFromPackage(pkg, receipt, pkg.totalRows + 41),
    /LINHAS_FISICAS_DIVERGENTES/,
  );
});

test("B-LEG-M14-01 (B1): arquivo com linhas sem colunas ({}) é recusado", async () => {
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "vazio.ndjson");
  await writeFile(tableFile, `${JSON.stringify({ $columns: ["a"] })}\n{}\n`, "utf8");
  await assert.rejects(readTableFile(tableFile), /ARQUIVO_LINHA_SEM_COLUNAS/);
  await writeFile(tableFile, "{}\n{}\n", "utf8");
  await assert.rejects(readTableFile(tableFile), /ARQUIVO_CABECALHO_INVALIDO/);

  const pkg = writePackage("registros-vazios", { recordFor: () => ({}) });
  await assert.rejects(buildFromPackage(pkg), /ARQUIVO_LINHA_SEM_COLUNAS/);
});

test("B-LEG-M14-01 (B1): coluna do inventário faltando no arquivo recebido é recusada", async () => {
  const perfilColumns = syntheticColumns("perfil");
  const dropped = perfilColumns[perfilColumns.length - 1];
  const pkg = writePackage("coluna-faltando", {
    headerFor: (tableName) => (tableName === "perfil" ? perfilColumns.slice(0, -1) : syntheticColumns(tableName)),
  });
  await assert.rejects(
    buildFromPackage(pkg),
    /ESQUEMA_RECEBIDO_DIVERGE/,
  );
});

test("B-LEG-M14-01 (B1): coluna sobrando no arquivo recebido é recusada", async () => {
  const pkg = writePackage("coluna-sobrando", {
    headerFor: (tableName) => (tableName === "token" ? [...syntheticColumns("token"), "coluna_extra"] : syntheticColumns(tableName)),
  });
  await assert.rejects(
    buildFromPackage(pkg),
    /ESQUEMA_RECEBIDO_DIVERGE/,
  );
});

test("B-LEG-M14-01 (B1): registro com coluna a menos ou a mais que o cabeçalho é recusado", async () => {
  const missing = writePackage("registro-curto", {
    recordFor: (tableName, columns, index) =>
      Object.fromEntries(columns.slice(tableName === "log" ? 1 : 0).map((column) => [column, `sintetico-${index}`])),
  });
  await assert.rejects(buildFromPackage(missing), /ARQUIVO_LINHA_COLUNAS_DIVERGENTES/);

  const extra = writePackage("registro-longo", {
    recordFor: (tableName, columns, index) => ({
      ...Object.fromEntries(columns.map((column) => [column, `sintetico-${index}`])),
      ...(tableName === "log" ? { fora_do_cabecalho: "x" } : {}),
    }),
  });
  await assert.rejects(buildFromPackage(extra), /ARQUIVO_LINHA_COLUNAS_DIVERGENTES/);
});

test("B-LEG-M14-01 (B1): schema_sha256 é calculado sobre o esquema recebido, nunca sobre o CSV do repositório", async () => {
  const pkg = writePackage("hash-do-pacote");
  const manifest = await buildFromPackage(pkg);
  assert.equal(manifest.snapshot.schema_sha256, expectedSchemaSha256(syntheticSchema));
  assert.equal(manifest.summary.schema_item_count, 330);

  const receiptWithRepositoryCsvHash = structuredClone(pkg.receipt);
  receiptWithRepositoryCsvHash.snapshot.schema_sha256 = createHash("sha256").update(schemaInventoryText, "utf8").digest("hex");
  await assert.rejects(
    buildFromPackage(pkg, receiptWithRepositoryCsvHash),
    /SCHEMA_SHA256_DIVERGE_RECEBIDO/,
  );
});

test("B-LEG-M14-01 (B1): CRLF e LF (e a ordem das colunas no arquivo) dão o mesmo schema_sha256", async () => {
  const lf = writePackage("fim-de-linha-lf");
  const crlf = writePackage("fim-de-linha-crlf", { lineEnding: "\r\n", reverseHeader: true });
  assert.equal(lf.receipt.snapshot.schema_sha256, crlf.receipt.snapshot.schema_sha256);
  const fromLf = await buildFromPackage(lf);
  const fromCrlf = await buildFromPackage(crlf, {
    ...crlf.receipt,
    snapshot: { ...crlf.receipt.snapshot, schema_sha256: lf.receipt.snapshot.schema_sha256 },
  });
  assert.equal(fromLf.snapshot.schema_sha256, fromCrlf.snapshot.schema_sha256);
  // O hash de cada arquivo continua sendo dos bytes: fim de linha diferente é arquivo diferente.
  const atendimentoLf = fromLf.tables.find((table) => table.name === "atendimento");
  const atendimentoCrlf = fromCrlf.tables.find((table) => table.name === "atendimento");
  assert.ok(atendimentoLf && atendimentoCrlf);
  assert.notEqual(atendimentoLf.sha256, atendimentoCrlf.sha256);
});

test("B-LEG-M14-01: schema_sha256 divergente do esquema recebido reprova", async () => {
  const receipt = validReceipt();
  receipt.snapshot.schema_sha256 = createHash("sha256").update("esquema-trocado").digest("hex");
  await assert.rejects(
    buildManifest({
      receipt,
      tableInventoryText,
      schemaInventoryText,
      expectedSchemaText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receipt),
    }),
    /SCHEMA_SHA256_DIVERGE_RECEBIDO/,
  );
});

test("B-LEG-M14-01 (B2): o comando da virada usa o hash real dos bytes e a contagem física", () => {
  const pkg = writePackage("cli-valido");
  const run = runManifestCli(pkg, pkg.receipt, pkg.totalRows);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /manifesto gerado: 88 tabelas, 84 linhas, 330 colunas de esquema, 1674 colunas do esquema completo/);
  const manifest = JSON.parse(readFileSync(run.outputPath, "utf8"));
  assert.equal(manifest.snapshot.schema_sha256, expectedSchemaSha256(syntheticSchema));
  assert.equal(manifest.tables.length, 88);
  for (const table of manifest.tables) {
    const bytes = readFileSync(path.join(pkg.filesRoot, "tables", `${table.name}.ndjson`));
    assert.equal(table.sha256, createHash("sha256").update(bytes).digest("hex"), `hash de ${table.name}`);
  }
});

test("B-LEG-M14-01 (B2): o comando da virada recusa contagem declarada diferente da física", () => {
  const pkg = writePackage("cli-contagem");
  const receipt = structuredClone(pkg.receipt);
  const atendimento = receipt.tables.find((table) => table.name === "atendimento");
  assert.ok(atendimento);
  atendimento.rows = 2;
  const run = runManifestCli(pkg, receipt, pkg.totalRows + 1);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /manifesto recusado: ERRO-M14:LINHAS_FISICAS_DIVERGENTES/);
  assert.equal(existsSync(run.outputPath), false);
});

test("B-LEG-M14-01 (B1 + B2): o comando da virada recusa pacote com registros sem colunas", () => {
  const pkg = writePackage("cli-registros-vazios", { recordFor: () => ({}) });
  const run = runManifestCli(pkg, pkg.receipt, pkg.totalRows);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /manifesto recusado: ERRO-M14:ARQUIVO_LINHA_SEM_COLUNAS; linha 2/);
  assert.equal(existsSync(run.outputPath), false);
});

// ---- Régua corrigida (diário do orquestrador, 30/11 23:00): o pacote é conferido contra o esquema COMPLETO ----

function columnsOfModule(tableName: string, wanted: (module: string) => boolean): string[] {
  return syntheticColumns(tableName).filter((column) => wanted(moduleByItem.get(`${tableName}.${column}`) ?? ""));
}

function moduleCounts(tableName: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const column of [...syntheticColumns(tableName)].sort()) {
    const module = moduleByItem.get(`${tableName}.${column}`) ?? "";
    counts[module] = (counts[module] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}

test("B-LEG-M14-01 (régua completa): coluna de outro módulo numa tabela compartilhada é ACEITA e atribuída ao módulo dono", async () => {
  const pkg = writePackage("tabela-compartilhada");
  const manifest = await buildFromPackage(pkg);
  for (const tableName of ["itens_planilha", "conta_corrente"]) {
    const otherModules = columnsOfModule(tableName, (module) => module !== "M14");
    const m14 = columnsOfModule(tableName, (module) => module === "M14");
    assert.ok(otherModules.length > 0 && m14.length > 0, `${tableName} é compartilhada com outros módulos`);
    assert.deepEqual(new Set(m14), new Set(inventoryColumnsByTable.get(tableName)), `${tableName}: colunas M14 = inventário`);
    const table = manifest.tables.find((candidate: { name: string }) => candidate.name === tableName);
    assert.ok(table, tableName);
    assert.equal(table.columns, syntheticColumns(tableName).length, tableName);
    assert.deepEqual(table.modules, moduleCounts(tableName), tableName);
    for (const column of otherModules) {
      const item = manifest.received_schema.find((candidate: { item_id: string }) => candidate.item_id === `${tableName}.${column}`);
      assert.equal(item?.module, moduleByItem.get(`${tableName}.${column}`), `${tableName}.${column}`);
      assert.notEqual(item?.module, "M14");
    }
  }
  assert.equal(manifest.summary.expected_schema_column_count, 1674);
  assert.equal(manifest.received_schema.length, 1674);
  assert.equal(manifest.summary.columns_by_module.M14, 330);
  const total = Object.values(manifest.summary.columns_by_module as Record<string, number>).reduce((sum, count) => sum + count, 0);
  assert.equal(total, 1674);
  assert.equal(manifest.summary.schema_item_count, 330);
});

test("B-LEG-M14-01 (régua completa): coluna que não existe no esquema completo é recusada com o nome", async () => {
  const pkg = writePackage("fora-do-esquema", {
    headerFor: (tableName) =>
      tableName === "itens_planilha" ? [...syntheticColumns(tableName), "coluna_fora_do_esquema"] : syntheticColumns(tableName),
  });
  await assert.rejects(
    buildFromPackage(pkg),
    /ESQUEMA_RECEBIDO_DIVERGE/,
  );
});

test("B-LEG-M14-01 (régua completa): coluna de outro módulo faltando é recusada, também em tabela sem coluna do M14", async () => {
  const [droppedShared] = columnsOfModule("conta_corrente", (module) => module !== "M14");
  const shared = writePackage("compartilhada-faltando", {
    headerFor: (tableName) =>
      tableName === "conta_corrente"
        ? syntheticColumns(tableName).filter((column) => column !== droppedShared)
        : syntheticColumns(tableName),
  });
  await assert.rejects(
    buildFromPackage(shared),
    /ESQUEMA_RECEBIDO_DIVERGE/,
  );

  assert.equal(inventoryColumnsByTable.has("uop"), false, "uop não tem coluna do M14");
  const droppedOther = syntheticColumns("uop").at(-1);
  const other = writePackage("outra-tabela-faltando", {
    headerFor: (tableName) => (tableName === "uop" ? syntheticColumns(tableName).slice(0, -1) : syntheticColumns(tableName)),
  });
  await assert.rejects(
    buildFromPackage(other),
    /ESQUEMA_RECEBIDO_DIVERGE/,
  );
});

test("B-LEG-M14-01 (régua completa): tabela inteira faltando ou não esperada é recusada com o nome", async () => {
  const pkg = writePackage("tabela-faltando");
  const withoutTable = structuredClone(pkg.receipt);
  withoutTable.tables = withoutTable.tables.filter((table) => table.name !== "itens_planilha");
  const rowsOfRemoved = pkg.receipt.tables.find((table) => table.name === "itens_planilha")?.rows ?? 0;
  await assert.rejects(
    buildFromPackage(pkg, withoutTable, pkg.totalRows - rowsOfRemoved),
    /TABELA_PARIDADE_FALHOU/,
  );

  const withExtra = structuredClone(pkg.receipt);
  withExtra.tables.push({ name: "tabela_inesperada", rows: 0, file: "tables/tabela_inesperada.ndjson" });
  await assert.rejects(buildFromPackage(pkg, withExtra), /TABELA_PARIDADE_FALHOU/);

  const run = runManifestCli(pkg, withoutTable, pkg.totalRows - rowsOfRemoved);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /manifesto recusado: ERRO-M14:TABELA_PARIDADE_FALHOU/);
  assert.equal(existsSync(run.outputPath), false);
});

test("B-LEG-M14-01 (régua completa): schema_sha256 bate com o hash do esquema esperado completo", async () => {
  const pkg = writePackage("hash-esquema-completo");
  const manifest = await buildFromPackage(pkg);
  const fullExpected = [...expectedColumnsByTable].map(([name, columns]) => ({ name, columns }));
  assert.equal(fullExpected.length, 88);
  assert.equal(manifest.summary.expected_schema_sha256, expectedSchemaSha256(fullExpected));
  assert.equal(manifest.snapshot.schema_sha256, manifest.summary.expected_schema_sha256);
  // O esquema só do M14 (régua antiga) não é mais o hash do pacote.
  const m14Only = [...inventoryColumnsByTable].map(([name, columns]) => ({ name, columns }));
  assert.notEqual(manifest.snapshot.schema_sha256, expectedSchemaSha256(m14Only));
});

test("B-LEG-M14-01 (régua completa): a 2ª trava recusa recibo coerente com o pacote mas não com o esquema esperado", () => {
  const expected = [{ name: "tabela_a", columns: ["a_id", "a_nome"] }];
  const received = [{ name: "tabela_a", columns: ["a_id", "a_nome", "a_extra"] }];
  const declaredFromPackage = expectedSchemaSha256(received);
  assert.throws(
    () => checkSchemaSha256({ declared: declaredFromPackage, receivedSchema: received, expectedSchema: expected }),
    /SCHEMA_SHA256_DIVERGE_ESPERADO/,
  );
  assert.throws(
    () => checkSchemaSha256({ declared: expectedSchemaSha256(expected), receivedSchema: received, expectedSchema: expected }),
    /SCHEMA_SHA256_DIVERGE_RECEBIDO/,
  );
  assert.deepEqual(
    checkSchemaSha256({ declared: expectedSchemaSha256(expected), receivedSchema: [...expected].reverse(), expectedSchema: expected }),
    { computedSchemaSha256: expectedSchemaSha256(expected), expectedSchemaSha256: expectedSchemaSha256(expected) },
  );
});

test("B-LEG-M14-01 (régua completa): esquema esperado que diverge do inventário M14 ou das 88 tabelas é recusado", async () => {
  const receipt = validReceipt();
  const args = { receipt, tableInventoryText, schemaInventoryText, hashFile: syntheticHash, tableReader: syntheticTableReader(receipt) };
  assert.match(expectedSchemaText, /^token;token;M14$/m);
  await assert.rejects(
    buildManifest({ ...args, expectedSchemaText: expectedSchemaText.replace(/^token;token;M14$/m, "token;token;M01") }),
    /ESQUEMA_ESPERADO_M14_DIVERGENTE/,
  );
  await assert.rejects(
    buildManifest({ ...args, expectedSchemaText: expectedSchemaText.replace(/^uop;.*\n/gm, "") }),
    /ESQUEMA_ESPERADO_TABELAS_DIVERGENTES/,
  );
  await assert.rejects(buildManifest({ ...args, expectedSchemaText: undefined }), /ESQUEMA_ESPERADO_OBRIGATORIO/);
});

test("B-LEG-M14-01 (régua completa): esquema-esperado.csv é só metadado e fecha 88 tabelas, 1674 colunas e as 330 do M14", () => {
  const lines = expectedSchemaText.split("\n");
  assert.equal(lines[0], "table;column;module");
  assert.equal(lines.at(-1), "", "termina em LF");
  assert.equal(expectedSchemaText.includes("\r"), false, "LF, sem CR");
  for (const line of lines.slice(1, -1)) {
    assert.match(line, /^[a-z][a-z0-9_]*;[\p{L}_][\p{L}\p{N}_]*;M[0-9]{2}$/u, line);
  }
  assert.equal(expectedRows.length, 1674);
  assert.equal(new Set(expectedRows.map((row) => `${row.table}.${row.column}`)).size, 1674);
  assert.deepEqual(new Set(expectedColumnsByTable.keys()), new Set(tables.map((table) => table.table)));
  const m14 = new Set(expectedRows.filter((row) => row.module === "M14").map((row) => `${row.table}.${row.column}`));
  assert.deepEqual(m14, new Set(parseDelimited(schemaInventoryText).map((row) => row.item_id)));
});

const SYNTHETIC_CREATE_TABLES = [
  "-- arquivo: sintetico.sql",
  "CREATE TABLE `tabela_b` (",
  "  `b_id` int NOT NULL AUTO_INCREMENT,",
  "  `b_nome` varchar(20) DEFAULT 'padrao-sintetico',",
  "  PRIMARY KEY (`b_id`),",
  "  KEY `idx_b_nome` (`b_nome`)",
  ") ENGINE=InnoDB AUTO_INCREMENT=7 DEFAULT CHARSET=utf8mb4;",
  "INSERT INTO `tabela_b` VALUES (1,'VALOR-SINTETICO-QUE-NAO-PODE-SAIR');",
  "",
  "CREATE TABLE `tabela_a` (",
  "  `a_id` int NOT NULL,",
  "  `a_descrição` text,",
  "  UNIQUE KEY `a_UNIQUE` (`a_id`)",
  ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;",
  "",
].join("\r\n");
const SYNTHETIC_COLUMN_MODULES = [
  "item_id;tipo;origem;descricao;status_erp;em_uso;modulo",
  "tabela_a.a_id;COL;sintetico;texto;nao;ativo;M14",
  "tabela_a.a_descrição;COL;sintetico;texto;nao;ativo;M03",
  "tabela_b.b_id;COL;sintetico;texto;nao;ativo;M01",
  "tabela_b.b_nome;COL;sintetico;texto;nao;ativo;M01",
  "fluxo-001;FLUXO;sintetico;texto;nao;ativo;M01",
  "",
].join("\n");

test("B-LEG-M14-01 (régua completa): o gerador lê só CREATE TABLE e emite tabela, coluna e módulo dono", () => {
  const rows = expectedSchemaFromCreateTables(SYNTHETIC_CREATE_TABLES, SYNTHETIC_COLUMN_MODULES);
  assert.deepEqual(rows, [
    { table: "tabela_a", column: "a_id", module: "M14" },
    { table: "tabela_a", column: "a_descrição", module: "M03" },
    { table: "tabela_b", column: "b_id", module: "M01" },
    { table: "tabela_b", column: "b_nome", module: "M01" },
  ]);
  const csv = expectedSchemaCsv(rows);
  assert.equal(csv, "table;column;module\ntabela_a;a_id;M14\ntabela_a;a_descrição;M03\ntabela_b;b_id;M01\ntabela_b;b_nome;M01\n");
  assert.doesNotMatch(csv, /VALOR-SINTETICO|padrao-sintetico|AUTO_INCREMENT|varchar/);

  assert.throws(
    () => expectedSchemaFromCreateTables(SYNTHETIC_CREATE_TABLES, SYNTHETIC_COLUMN_MODULES.replace(/^tabela_b\.b_nome;.*\n/m, "")),
    /COLUNA_SEM_DONO/,
  );
  assert.throws(
    () => expectedSchemaFromCreateTables(SYNTHETIC_CREATE_TABLES, `${SYNTHETIC_COLUMN_MODULES}tabela_c.c_id;COL;s;t;nao;ativo;M01\n`),
    /COLUNA_FORA_DO_ESQUEMA/,
  );
  assert.throws(
    () => expectedSchemaFromCreateTables(SYNTHETIC_CREATE_TABLES.replace("  KEY `idx_b_nome`", "  ALGO `idx_b_nome`"), SYNTHETIC_COLUMN_MODULES),
    /CREATE_TABLE_LINHA_NAO_RECONHECIDA/,
  );
  assert.throws(
    () => expectedSchemaFromCreateTables("CREATE TABLE `tabela_a` (\n  `a_id` int,", SYNTHETIC_COLUMN_MODULES),
    /CREATE_TABLE_SEM_FECHAMENTO/,
  );
});

test("B-LEG-M14-01 (régua completa): o comando do gerador refaz o arquivo do esquema esperado", () => {
  const dir = path.join(staging, "gerador");
  mkdirSync(dir, { recursive: true });
  const sqlPath = path.join(dir, "esquema.sql");
  const modulesPath = path.join(dir, "itens.csv");
  const outputPath = path.join(dir, "esquema-esperado.csv");
  writeFileSync(sqlPath, SYNTHETIC_CREATE_TABLES, "utf8");
  writeFileSync(modulesPath, SYNTHETIC_COLUMN_MODULES, "utf8");
  const result = spawnSync(
    process.execPath,
    [manifestScript, "esquema-esperado", "--create-tables", sqlPath, "--column-modules", modulesPath, "--output", outputPath],
    { cwd: repoRoot, encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /esquema esperado gerado: 2 tabelas, 4 colunas/);
  assert.equal(
    readFileSync(outputPath, "utf8"),
    expectedSchemaCsv(expectedSchemaFromCreateTables(SYNTHETIC_CREATE_TABLES, SYNTHETIC_COLUMN_MODULES)),
  );
});

test("B-LEG-M14-01 (B4): manifesto-entrada.md documenta o formato do arquivo, a regra do schema_sha256 e as recusas novas", () => {
  const doc = readFileSync(path.join(repoRoot, "docs/migracao-legado/manifesto-entrada.md"), "utf8");
  assert.match(doc, /\{"\$columns": \[/);
  assert.match(doc, /`tabela\.coluna`/);
  const failures = doc.slice(doc.indexOf("## Falhas que interrompem o lote"));
  assert.match(failures, /linhas físicas .*diferente da contagem declarada/);
  assert.match(failures, /`schema_sha256` diferente do calculado sobre o esquema recebido/);
  assert.match(failures, /coluna faltando ou sobrando/);
  assert.match(failures, /linha sem colunas \(`\{\}`\)/);
  // Régua corrigida: o esquema esperado COMPLETO, as recusas com o nome e o aceite das colunas de outros módulos.
  assert.match(doc, /`esquema-esperado\.csv`/);
  assert.match(failures, /coluna faltando ou sobrando em relação ao esquema esperado completo/);
  assert.match(failures, /tabela esperada ausente ou tabela não esperada/);
  assert.match(failures, /`schema_sha256` diferente do hash do esquema esperado completo/);
  assert.match(doc, /coluna de outro módulo numa tabela compartilhada é aceita/i);
  assert.match(doc, /--expected-schema docs\/migracao-legado\/esquema-esperado\.csv/);
  assert.match(doc, /esquema-esperado --create-tables/);
});

test("B-LEG-M14-01: inventário marca token.token e config.token_check_tudo como credencial removida (cofre segregado)", () => {
  const rows = parseDelimited(schemaInventoryText);
  for (const itemId of ["token.token", "config.token_check_tudo"]) {
    const row = rows.find((candidate) => candidate.item_id === itemId);
    assert.ok(row, itemId);
    assert.equal(row.descricao, "credencial removida (cofre segregado)", itemId);
  }
});

test("B-LEG-M14-01: contrato registra quatro pedidos datados como pendentes, sem afirmar envio", () => {
  const contract = readFileSync(path.join(repoRoot, "docs/migracao-legado/contrato.md"), "utf8");
  const requestRows = contract.match(/^\| `REQ-M14-[^\n]+$/gm) ?? [];
  assert.equal(requestRows.length, 4);
  assert.ok(requestRows.every((row) => row.includes("2026-11-30")));
  assert.ok(requestRows.every((row) => row.includes("PENDENTE_DE_ENVIO_E_RESPOSTA")));
  assert.match(contract, /Não afirmam envio nem resposta que não ocorreu\./);
});

test("B-LEG-M14-01: artefatos rastreados não carregam caminho local nem padrão de segredo", () => {
  const paths = [
    "docs/migracao-legado/contrato.md",
    "docs/migracao-legado/manifesto-entrada.md",
    "docs/migracao-legado/inventario-tabelas-estudo.csv",
    "docs/migracao-legado/inventario-esquema-m14.csv",
    "docs/migracao-legado/esquema-esperado.csv",
    "scripts/legacy-import/manifest.mjs",
    "scripts/legacy-import/README.md",
  ];
  const text = paths.map((relativePath) => readFileSync(path.join(repoRoot, relativePath), "utf8")).join("\n");
  assert.doesNotMatch(text, RE_CAMINHO_DE_HOME_LOCAL);
  assert.doesNotMatch(text, /-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}/);
  assert.doesNotMatch(text, /(?:postgres|mysql|redis):\/\/[^\s"/]+:[^\s"@]+@/i);
});

// SEG-01: chama o comando real; só marcadores fictícios entram no recibo privado.
for (const scenario of ["ausente", "json-invalido"] as const) {
  test(`B-LEG-M14-01 (SEG-01): CLI não publica caminho ou conteúdo do recibo ${scenario}`, () => {
    const dir = path.join(staging, `CANARIO_CAMINHO_M14-${scenario}`);
    mkdirSync(dir, { recursive: true });
    const receiptPath = path.join(dir, "recibo.json");
    const outputPath = path.join(dir, "manifesto.json");
    if (scenario === "json-invalido") writeFileSync(receiptPath, "CANARIO_PRIVADO_M14", "utf8");
    const result = spawnSync(
      process.execPath,
      [
        manifestScript, "--receipt", receiptPath,
        "--table-inventory", tableInventoryPath, "--schema-inventory", schemaInventoryPath,
        "--expected-schema", expectedSchemaPath, "--files-root", dir, "--output", outputPath,
      ],
      { cwd: repoRoot, encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /CANARIO_CAMINHO_M14|CANARIO_PRIVADO_M14/);
    assert.ok(!result.stderr.includes(receiptPath), "caminho privado não deve sair em stderr");
    assert.equal(
      result.stderr,
      scenario === "ausente"
        ? "manifesto recusado: ERRO-M14:RECIBO_ILEGIVEL\n"
        : "manifesto recusado: ERRO-M14:RECIBO_JSON_INVALIDO\n",
    );
    assert.equal(existsSync(outputPath), false);
  });
}

test("B-LEG-M14-01 (SEG-01): erro nativo do gerador não publica caminho privado", () => {
  const missing = path.join(staging, "CANARIO_CAMINHO_M14-gerador", "ausente.sql");
  const result = spawnSync(
    process.execPath,
    [manifestScript, "esquema-esperado", "--create-tables", missing,
      "--column-modules", schemaInventoryPath, "--output", path.join(staging, "esquema-nao-gerado.csv")],
    { cwd: repoRoot, encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /CANARIO_CAMINHO_M14/);
  assert.equal(result.stderr, "manifesto recusado: falha operacional; confira os arquivos e as permissões na área privada\n");
  assert.equal(existsSync(path.join(staging, "esquema-nao-gerado.csv")), false);
});

// Regressões dos achados SEG-02 e REC-01: sempre passam pelo CLI real.
for (const scenario of ["nome-invalido", "chave-recibo", "chave-snapshot", "chave-tabela"] as const) {
  test(`B-LEG-M14-01 (SEG-02): CLI recusa ${scenario} sem ecoar conteúdo privado`, () => {
    const pkg = writePackage(`seg02-${scenario}`);
    const receipt = structuredClone(pkg.receipt);
    const marker = "CANARIO_PRIVADO_SINTETICO";
    if (scenario === "nome-invalido") receipt.tables[0].name = marker;
    if (scenario === "chave-recibo") Object.assign(receipt, { [marker]: "sintetico" });
    if (scenario === "chave-snapshot") Object.assign(receipt.snapshot, { [marker]: "sintetico" });
    if (scenario === "chave-tabela") Object.assign(receipt.tables[0], { [marker]: "sintetico" });
    const result = runManifestCli(pkg, receipt, pkg.totalRows);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /CANARIO_PRIVADO_SINTETICO/);
    assert.match(result.stderr, scenario === "nome-invalido" ? /ERRO-M14:TABELA_NOME_INVALIDO/ : /ERRO-M14:CAMPOS_NAO_PERMITIDOS/);
    assert.equal(existsSync(result.outputPath), false);
  });
}

const invalidSnapshotMetadata = [
  ["captured_at", "ISTO_NAO_E_DATA"],
  ["captured_at", "2026-11-30"],
  ["captured_at", "2026-11-30T00:00:00"],
  ["captured_at", "2026-02-29T00:00:00Z"],
  ["captured_at", "2026-04-31T00:00:00Z"],
  ["captured_at", "2026-11-30T24:00:00Z"],
  ["captured_at", "2026-11-30T00:00:00+25:00"],
  ["captured_at", "2026-11-30T00:00:00-00:00"],
  ["timezone", "ISTO_NAO_E_FUSO"],
  ["encoding", "ISTO_NAO_E_ENCODING"],
  ["encoding", "latin1"],
] as const;
for (const [index, [field, value]] of invalidSnapshotMetadata.entries()) {
  test(`B-LEG-M14-01 (REC-01): CLI recusa ${field} inválido caso ${index}`, () => {
    const pkg = writePackage(`rec01-invalid-${index}`);
    const receipt = structuredClone(pkg.receipt);
    receipt.snapshot[field] = value;
    const result = runManifestCli(pkg, receipt, pkg.totalRows);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, new RegExp(`snapshot\\.${field}`));
    assert.ok(!result.stderr.includes(value), "metadado privado inválido não sai no erro");
    assert.equal(existsSync(result.outputPath), false);
  });
}

for (const [index, metadata] of [
  { captured_at: "2024-02-29T23:59:59.123Z", timezone: "UTC", encoding: "utf8mb4" },
  { captured_at: "2026-11-30T01:00:00-03:00", timezone: "America/Sao_Paulo", encoding: "utf-8" },
  { captured_at: "2026-11-30T01:00:00+05:30", timezone: "Asia/Kolkata", encoding: "utf8" },
].entries()) {
  test(`B-LEG-M14-01 (REC-01): CLI preserva metadados válidos caso ${index}`, () => {
    const pkg = writePackage(`rec01-valid-${index}`);
    const receipt = structuredClone(pkg.receipt);
    Object.assign(receipt.snapshot, metadata);
    const result = runManifestCli(pkg, receipt, pkg.totalRows);
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(readFileSync(result.outputPath, "utf8"));
    assert.deepEqual(manifest.snapshot, receipt.snapshot);
  });
}

// A-01 (emenda E-M14-01 item 3): byte que não é UTF-8 no NDJSON é RECUSADO com erro tipado, sem aceitar parcial.
test("B-LEG-M14-01 (A-01): arquivo de tabela com byte fora do UTF-8 é recusado com erro tipado", async () => {
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "utf8-invalido.ndjson");
  const header = Buffer.from(`${JSON.stringify({ $columns: ["a"] })}\n`, "utf8");
  const invalidLine = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d, 0x0a]);
  writeFileSync(tableFile, Buffer.concat([header, invalidLine]));
  await assert.rejects(readTableFile(tableFile), (error) => {
    assert.equal(error instanceof ManifestValidationError, true);
    assert.equal(error.code, "ARQUIVO_UTF8_INVALIDO");
    assert.equal(error.line, 2);
    return true;
  });
});

test("B-LEG-M14-01 (A-01): o comando da virada recusa o lote inteiro quando um arquivo tem byte fora do UTF-8", () => {
  const pkg = writePackage("a01-cli");
  const corruptPath = path.join(pkg.filesRoot, "tables", "atendimento.ndjson");
  const header = readFileSync(corruptPath, "utf8").split(/\r?\n/)[0];
  const invalidLine = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d, 0x0a]);
  writeFileSync(corruptPath, Buffer.concat([Buffer.from(`${header}\n`, "utf8"), invalidLine]));
  const run = runManifestCli(pkg, pkg.receipt, pkg.totalRows);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /manifesto recusado: ERRO-M14:ARQUIVO_UTF8_INVALIDO; linha 2/);
  assert.equal(existsSync(run.outputPath), false);
});

// E-M14-01 item 2: teste de propriedade. Parte 1 — o formatador ÚNICO só emite código, linha e campo para todos
// os códigos de erro (catálogo gerado dos tipos de erro, não de uma lista à mão de mensagens).
test("B-LEG-M14-01 (E-M14-01): o formatador único não ecoa sentinela em nenhum código de erro", () => {
  const sentinel = "SENTINELA_PRIVADA_E_M14";
  for (const code of MANIFEST_ERROR_CODES) {
    const formatted = formatManifestError(new ManifestValidationError(code, { line: 7, field: sentinel }));
    assert.match(formatted, new RegExp(`^ERRO-M14:${code}; linha 7$`), code);
    assert.doesNotMatch(formatted, new RegExp(sentinel), code);
    const withField = formatManifestError(new ManifestValidationError(code, { field: "snapshot.schema_sha256" }));
    assert.match(withField, /campo snapshot\.schema_sha256/, code);
  }
  assert.equal(
    formatManifestError(new Error(`nativo ${sentinel}`)),
    "falha operacional; confira os arquivos e as permissões na área privada",
  );
});

// E-M14-01 item 2: teste de propriedade. Parte 2 — o CLI/leitor reais nunca ecoam sentinela de valor, caminho ou
// hash em stderr, stdout ou log.
test("B-LEG-M14-01 (E-M14-01): o CLI nunca ecoa sentinela de valor, caminho ou hash", () => {
  const sentinel = "SENTINELA_PRIVADA_E_M14";

  const value = writePackage("prop-valor", {
    recordFor: (_tableName, columns, index) => Object.fromEntries(columns.map((column) => [column, `${sentinel}-${index}`])),
  });
  const valueRun = runManifestCli(value, value.receipt, value.totalRows);
  assert.equal(valueRun.status, 0, valueRun.stderr);
  assert.doesNotMatch(valueRun.stdout, new RegExp(sentinel));
  assert.doesNotMatch(valueRun.stderr, new RegExp(sentinel));

  const pathPkg = writePackage("prop-caminho");
  const pathReceipt = structuredClone(pathPkg.receipt);
  pathReceipt.tables[0].file = path.resolve(repoRoot, sentinel, "fora.ndjson");
  const pathRun = runManifestCli(pathPkg, pathReceipt, pathPkg.totalRows);
  assert.equal(pathRun.status, 1, pathRun.stdout);
  assert.doesNotMatch(pathRun.stderr, new RegExp(sentinel));
  assert.match(pathRun.stderr, /ERRO-M14:CAMINHO_ABSOLUTO/);

  const hashPkg = writePackage("prop-hash");
  const hashReceipt = structuredClone(hashPkg.receipt);
  hashReceipt.snapshot.schema_sha256 = sentinel;
  const hashRun = runManifestCli(hashPkg, hashReceipt, hashPkg.totalRows);
  assert.equal(hashRun.status, 1, hashRun.stdout);
  assert.doesNotMatch(hashRun.stderr, new RegExp(sentinel));
  assert.match(hashRun.stderr, /ERRO-M14:SNAPSHOT_SCHEMA_SHA256_INVALIDO/);

  // HASH-LOG-01: divergência real de hash não pode publicar o hash calculado nem o esperado no stderr.
  const hashMismatch = writePackage("prop-hash-divergente");
  const mismatchReceipt = structuredClone(hashMismatch.receipt);
  mismatchReceipt.snapshot.schema_sha256 = createHash("sha256").update("outro-esquema").digest("hex");
  const mismatchRun = runManifestCli(hashMismatch, mismatchReceipt, hashMismatch.totalRows);
  assert.equal(mismatchRun.status, 1, mismatchRun.stdout);
  assert.doesNotMatch(mismatchRun.stderr, /[a-f0-9]{64}/);
  assert.match(mismatchRun.stderr, /ERRO-M14:SCHEMA_SHA256_DIVERGE_RECEBIDO/);
});
// E-M14-01 itens 2 e 4 (adendo): o conjunto de caminhos de erro é GERADO do código.
// P3 — varredura do fonte: todo fail() está no registro e não há emissor fora do ponto único.
const manifestSource = readFileSync(manifestScript, "utf8");

test("B-LEG-M14-01 (E-M14-01 item 4): o código declara e lança exatamente os códigos do registro e só o ponto único emite erro", () => {
  const usedCodes = [...manifestSource.matchAll(/\bfail\("([A-Z0-9_]+)"/g)].map((match) => match[1]);
  assert.ok(usedCodes.length > 0, "nenhum fail() encontrado no módulo");
  const usedSet = new Set(usedCodes);
  for (const code of usedSet) {
    assert.ok(MANIFEST_ERROR_CODES.includes(code), `fail("${code}") fora de ERROR_CODES`);
  }
  for (const code of MANIFEST_ERROR_CODES) {
    assert.ok(usedSet.has(code), `${code} declarado em ERROR_CODES mas nunca lançado`);
  }
  assert.doesNotMatch(manifestSource, /console\.(error|log|warn|info|debug|trace)/);
  assert.doesNotMatch(manifestSource, /\blogger\b/);
  const stderrWrites = manifestSource.match(/process\.stderr\.write/g) ?? [];
  assert.equal(stderrWrites.length, 1, "process.stderr.write deve existir só no ponto único de erro");
  const stderrIndex = manifestSource.indexOf("process.stderr.write");
  const stderrWindow = manifestSource.slice(Math.max(0, stderrIndex - 150), stderrIndex + 150);
  assert.match(stderrWindow, /writeCliError/);
  assert.match(stderrWindow, /formatManifestError/);
  const stdoutWrites = [...manifestSource.matchAll(/process\.stdout\.write/g)].map((match) => match.index ?? 0);
  assert.equal(stdoutWrites.length, 2, "process.stdout.write só nas duas mensagens de sucesso");
  for (const index of stdoutWrites) {
    const window = manifestSource.slice(index, index + 300);
    assert.match(window, /manifesto gerado:|esquema esperado gerado:/);
    assert.doesNotMatch(window, /formatManifestError/);
  }
});

// P4 — percurso em runtime: UM cenário por código, gerado do registro (completo), sem sentinela vazada.
const TRAVERSAL_SENTINEL = "CANARIO_PER_CURSO_M14";

function buildArgs(receipt: unknown) {
  return {
    receipt,
    tableInventoryText,
    schemaInventoryText,
    expectedSchemaText,
    hashFile: syntheticHash,
    tableReader: syntheticTableReader(receipt as { tables: Array<{ name: string; rows: number }> }),
  };
}

function readerFile(name: string, content: string | Buffer) {
  const dir = path.join(staging, `percurso-${name}`);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "tabela.ndjson");
  writeFileSync(file, content);
  return file;
}

function assertRejectedCode(code: string, trigger: () => unknown | Promise<unknown>) {
  return assert.rejects(
    async () => {
      await trigger();
    },
    (error: unknown) => {
      assert.ok(error instanceof ManifestValidationError, `${code}: não é ManifestValidationError — ${String(error)}`);
      assert.equal((error as ManifestValidationError).code, code);
      assert.doesNotMatch(formatManifestError(error as ManifestValidationError), new RegExp(TRAVERSAL_SENTINEL));
      return true;
    },
    code,
  );
}

function assertCliError(code: string, argv: string[]) {
  const result = spawnSync(process.execPath, [manifestScript, ...argv], { cwd: repoRoot, encoding: "utf8", timeout: 120_000 });
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, new RegExp(TRAVERSAL_SENTINEL));
  assert.match(result.stderr, new RegExp(`ERRO-M14:${code}`));
}

const PIECE_SHA = "0".repeat(64);
// mediaReader sintético citado pelos cenários de peça: só é chamado quando a peça já passou na validação de forma.
const pieceMediaReader = async (_reference: string) => ({ bytes: 0, sha256: PIECE_SHA });

const errorPathScenarios: Record<string, () => void | Promise<void>> = {
  // Estrutura do recibo / argumentos de buildManifest
  OBJETO_ESPERADO: () => assertRejectedCode("OBJETO_ESPERADO", () => buildManifest({ ...buildArgs(validReceipt()), receipt: 42 })),
  CAMPOS_NAO_PERMITIDOS: () =>
    assertRejectedCode("CAMPOS_NAO_PERMITIDOS", () => buildManifest({ ...buildArgs(validReceipt()), receipt: { ...validReceipt(), [TRAVERSAL_SENTINEL]: 1 } })),
  RECEIPT_TABLES_LISTA: () =>
    assertRejectedCode("RECEIPT_TABLES_LISTA", () => buildManifest({ ...buildArgs(validReceipt()), receipt: { ...validReceipt(), tables: TRAVERSAL_SENTINEL } })),
  HASH_FILE_OBRIGATORIO: () =>
    assertRejectedCode("HASH_FILE_OBRIGATORIO", () => buildManifest({ ...buildArgs(validReceipt()), hashFile: undefined })),
  TABLE_READER_OBRIGATORIO: () =>
    assertRejectedCode("TABLE_READER_OBRIGATORIO", () => buildManifest({ ...buildArgs(validReceipt()), tableReader: undefined })),
  TABELA_NOME_INVALIDO: () => {
    const receipt = validReceipt();
    receipt.tables[0].name = TRAVERSAL_SENTINEL;
    return assertRejectedCode("TABELA_NOME_INVALIDO", () => buildManifest(buildArgs(receipt)));
  },
  DUPLICADO: () => {
    const receipt = validReceipt();
    receipt.tables[1] = { ...receipt.tables[0] };
    return assertRejectedCode("DUPLICADO", () => buildManifest(buildArgs(receipt)));
  },
  TABELA_PARIDADE_FALHOU: () => {
    const receipt = validReceipt();
    receipt.tables.pop();
    return assertRejectedCode("TABELA_PARIDADE_FALHOU", () => buildManifest(buildArgs(receipt)));
  },
  // Snapshot
  SNAPSHOT_CAMPO_OBRIGATORIO: () => {
    const receipt = validReceipt();
    receipt.snapshot.id = "";
    return assertRejectedCode("SNAPSHOT_CAMPO_OBRIGATORIO", () => buildManifest(buildArgs(receipt)));
  },
  SNAPSHOT_CAPTURED_AT_INVALIDO: () => {
    const receipt = validReceipt();
    receipt.snapshot.captured_at = TRAVERSAL_SENTINEL;
    return assertRejectedCode("SNAPSHOT_CAPTURED_AT_INVALIDO", () => buildManifest(buildArgs(receipt)));
  },
  SNAPSHOT_TIMEZONE_INVALIDO: () => {
    const receipt = validReceipt();
    receipt.snapshot.timezone = TRAVERSAL_SENTINEL;
    return assertRejectedCode("SNAPSHOT_TIMEZONE_INVALIDO", () => buildManifest(buildArgs(receipt)));
  },
  SNAPSHOT_ENCODING_INVALIDO: () => {
    const receipt = validReceipt();
    receipt.snapshot.encoding = TRAVERSAL_SENTINEL;
    return assertRejectedCode("SNAPSHOT_ENCODING_INVALIDO", () => buildManifest(buildArgs(receipt)));
  },
  SNAPSHOT_SCHEMA_SHA256_INVALIDO: () => {
    const receipt = validReceipt();
    receipt.snapshot.schema_sha256 = TRAVERSAL_SENTINEL;
    return assertRejectedCode("SNAPSHOT_SCHEMA_SHA256_INVALIDO", () => buildManifest(buildArgs(receipt)));
  },
  MATERIAL_SENSIVEL: () => {
    const receipt = validReceipt();
    receipt.snapshot.id = "-----BEGIN PRIVATE KEY-----";
    return assertRejectedCode("MATERIAL_SENSIVEL", () => buildManifest(buildArgs(receipt)));
  },
  // Inventário / esquema esperado
  INVENTARIO_TABELA_INVALIDA: () =>
    assertRejectedCode("INVENTARIO_TABELA_INVALIDA", () =>
      buildManifest({ ...buildArgs(validReceipt()), tableInventoryText: `table;study_rows\n${TRAVERSAL_SENTINEL};0\n` }),
    ),
  INVENTARIO_CONTAGEM_DIVERGENTE: () =>
    assertRejectedCode("INVENTARIO_CONTAGEM_DIVERGENTE", () =>
      buildManifest({ ...buildArgs(validReceipt()), tableInventoryText: "table;study_rows\ntabela_a;0\n" }),
    ),
  ESQUEMA_ESPERADO_OBRIGATORIO: () =>
    assertRejectedCode("ESQUEMA_ESPERADO_OBRIGATORIO", () => buildManifest({ ...buildArgs(validReceipt()), expectedSchemaText: undefined })),
  ESQUEMA_ESPERADO_TABELAS_DIVERGENTES: () =>
    assertRejectedCode("ESQUEMA_ESPERADO_TABELAS_DIVERGENTES", () =>
      buildManifest({ ...buildArgs(validReceipt()), expectedSchemaText: expectedSchemaText.replace(/^uop;.*\n/gm, "") }),
    ),
  ESQUEMA_ESPERADO_M14_DIVERGENTE: () =>
    assertRejectedCode("ESQUEMA_ESPERADO_M14_DIVERGENTE", () =>
      buildManifest({ ...buildArgs(validReceipt()), expectedSchemaText: expectedSchemaText.replace(/^token;token;M14$/m, "token;token;M01") }),
    ),
  ITEM_ESQUEMA_INVALIDO: () =>
    assertRejectedCode("ITEM_ESQUEMA_INVALIDO", () =>
      buildManifest({
        ...buildArgs(validReceipt()),
        schemaInventoryText: `item_id;tipo;origem;descricao;status_erp;em_uso\n${TRAVERSAL_SENTINEL};COL;s;t;nao;ativo\n`,
      }),
    ),
  ITEM_ESQUEMA_CONTAGEM_DIVERGENTE: () => {
    const lines = schemaInventoryText.trimEnd().split(/\r?\n/);
    return assertRejectedCode("ITEM_ESQUEMA_CONTAGEM_DIVERGENTE", () =>
      buildManifest({ ...buildArgs(validReceipt()), schemaInventoryText: `${[lines[0], ...lines.slice(2)].join("\n")}\n` }),
    );
  },
  ITEM_ESQUEMA_SEMPRE_VAZIAS_DIVERGENTE: () =>
    assertRejectedCode("ITEM_ESQUEMA_SEMPRE_VAZIAS_DIVERGENTE", () =>
      buildManifest({ ...buildArgs(validReceipt()), schemaInventoryText: schemaInventoryText.replace(/;sempre_vazia;/, ";ativo;") }),
    ),
  // Esquema esperado (parse)
  ESQUEMA_ESPERADO_CABECALHO: () => assertRejectedCode("ESQUEMA_ESPERADO_CABECALHO", () => parseExpectedSchema("tabela;coluna\n")),
  ESQUEMA_ESPERADO_TABELA_INVALIDA: () =>
    assertRejectedCode("ESQUEMA_ESPERADO_TABELA_INVALIDA", () => parseExpectedSchema(`table;column;module\n${TRAVERSAL_SENTINEL};x;M14\n`)),
  ESQUEMA_ESPERADO_COLUNA_INVALIDA: () =>
    assertRejectedCode("ESQUEMA_ESPERADO_COLUNA_INVALIDA", () => parseExpectedSchema(`table;column;module\na;1${TRAVERSAL_SENTINEL};M14\n`)),
  ESQUEMA_ESPERADO_MODULO_INVALIDO: () =>
    assertRejectedCode("ESQUEMA_ESPERADO_MODULO_INVALIDO", () => parseExpectedSchema(`table;column;module\na;x;${TRAVERSAL_SENTINEL}\n`)),
  ESQUEMA_ESPERADO_COLUNA_DUPLICADA: () =>
    assertRejectedCode("ESQUEMA_ESPERADO_COLUNA_DUPLICADA", () => parseExpectedSchema("table;column;module\na;x;M14\na;x;M01\n")),
  ESQUEMA_ESPERADO_SEM_COLUNAS: () => assertRejectedCode("ESQUEMA_ESPERADO_SEM_COLUNAS", () => parseExpectedSchema("table;column;module\n")),
  // hash de esquema
  SCHEMA_SHA256_DIVERGE_RECEBIDO: () =>
    assertRejectedCode("SCHEMA_SHA256_DIVERGE_RECEBIDO", () =>
      checkSchemaSha256({ declared: TRAVERSAL_SENTINEL, receivedSchema: [{ name: "a", columns: ["x"] }], expectedSchema: [{ name: "a", columns: ["x"] }] }),
    ),
  SCHEMA_SHA256_DIVERGE_ESPERADO: () =>
    assertRejectedCode("SCHEMA_SHA256_DIVERGE_ESPERADO", () => {
      const received = [{ name: "a", columns: ["x", "y"] }];
      const expected = [{ name: "a", columns: ["x"] }];
      return checkSchemaSha256({ declared: expectedSchemaSha256(received), receivedSchema: received, expectedSchema: expected });
    }),
  // caminho
  CAMINHO_ABSOLUTO: () => assertRejectedCode("CAMINHO_ABSOLUTO", () => resolveWithinRoot(path.resolve("raiz"), path.resolve("absoluto"))),
  CAMINHO_ESCAPA_AREA_PRIVADA: () =>
    assertRejectedCode("CAMINHO_ESCAPA_AREA_PRIVADA", () => resolveWithinRoot(path.resolve("raiz"), `..${path.sep}fora`)),
  SYMLINK_NAO_PERMITIDO: async () => {
    const dir = path.join(staging, "percurso-symlink");
    mkdirSync(path.join(dir, "files"), { recursive: true });
    const targetDir = path.join(dir, "real");
    mkdirSync(targetDir);
    const link = path.join(dir, "files", "tabela.ndjson");
    symlinkSync(targetDir, link, process.platform === "win32" ? "junction" : "dir");
    await assertRejectedCode("SYMLINK_NAO_PERMITIDO", () => createSafeFileHasher(path.join(dir, "files"))("tabela.ndjson"));
  },
  // CSV
  CSV_ASPA_SEM_FECHAMENTO: () => assertRejectedCode("CSV_ASPA_SEM_FECHAMENTO", () => parseDelimited(`"${TRAVERSAL_SENTINEL}`)),
  CSV_CABECALHO_DUPLICADO: () => assertRejectedCode("CSV_CABECALHO_DUPLICADO", () => parseDelimited("a;a\n1;2\n")),
  CSV_LINHA_IRREGULAR: () => assertRejectedCode("CSV_LINHA_IRREGULAR", () => parseDelimited(`a;b\n${TRAVERSAL_SENTINEL}\n`)),
  // inteiros
  INTEIRO_INVALIDO: () => {
    const receipt = validReceipt();
    receipt.tables[0].rows = TRAVERSAL_SENTINEL;
    return assertRejectedCode("INTEIRO_INVALIDO", () => buildManifest(buildArgs(receipt)));
  },
  INTEIRO_EXCEDE_LIMITE: () => {
    const receipt = validReceipt();
    receipt.tables[0].rows = "999999999999999999999999";
    return assertRejectedCode("INTEIRO_EXCEDE_LIMITE", () => buildManifest(buildArgs(receipt)));
  },
  // arquivo de tabela (leitor)
  ARQUIVO_CABECALHO_INVALIDO: () => assertRejectedCode("ARQUIVO_CABECALHO_INVALIDO", () => readTableFile(readerFile("cab-invalido", `${JSON.stringify([1, 2])}\n`))),
  ARQUIVO_CABECALHO_SEM_COLUNAS: () => assertRejectedCode("ARQUIVO_CABECALHO_SEM_COLUNAS", () => readTableFile(readerFile("cab-vazio", '{"$columns":[]}\n'))),
  ARQUIVO_CABECALHO_COLUNA_INVALIDA: () =>
    assertRejectedCode("ARQUIVO_CABECALHO_COLUNA_INVALIDA", () => readTableFile(readerFile("cab-col-invalida", `${JSON.stringify({ $columns: [`1${TRAVERSAL_SENTINEL}`] })}\n`))),
  ARQUIVO_CABECALHO_COLUNA_DUPLICADA: () =>
    assertRejectedCode("ARQUIVO_CABECALHO_COLUNA_DUPLICADA", () => readTableFile(readerFile("cab-col-dup", `${JSON.stringify({ $columns: ["a", "a"] })}\n`))),
  ARQUIVO_LINHA_NAO_OBJETO: () => assertRejectedCode("ARQUIVO_LINHA_NAO_OBJETO", () => readTableFile(readerFile("linha-nao-objeto", '{"$columns":["a"]}\n42\n'))),
  ARQUIVO_LINHA_SEM_COLUNAS: () => assertRejectedCode("ARQUIVO_LINHA_SEM_COLUNAS", () => readTableFile(readerFile("linha-vazia", '{"$columns":["a"]}\n{}\n'))),
  ARQUIVO_LINHA_COLUNAS_DIVERGENTES: () =>
    assertRejectedCode("ARQUIVO_LINHA_COLUNAS_DIVERGENTES", () => readTableFile(readerFile("linha-divergente", '{"$columns":["a"]}\n{"b":1}\n'))),
  ARQUIVO_JSON_INVALIDO: () =>
    assertRejectedCode("ARQUIVO_JSON_INVALIDO", () => readTableFile(readerFile("json-invalido", `{"$columns":["a"]}\n${TRAVERSAL_SENTINEL}\n`))),
  ARQUIVO_UTF8_INVALIDO: () =>
    assertRejectedCode("ARQUIVO_UTF8_INVALIDO", () =>
      readTableFile(readerFile("utf8-invalido", Buffer.concat([Buffer.from('{"$columns":["a"]}\n'), Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d, 0x0a])]))),
    ),
  ARQUIVO_VAZIO: () => assertRejectedCode("ARQUIVO_VAZIO", () => readTableFile(readerFile("vazio", ""))),
  // gerador do esquema esperado
  CREATE_TABLE_NOME_INVALIDO: () =>
    assertRejectedCode("CREATE_TABLE_NOME_INVALIDO", () => expectedSchemaFromCreateTables(`CREATE TABLE \`${TRAVERSAL_SENTINEL}\` (\n`, "")),
  CREATE_TABLE_DUPLICADO: () =>
    assertRejectedCode("CREATE_TABLE_DUPLICADO", () =>
      expectedSchemaFromCreateTables("CREATE TABLE `a` (\n  `x` int\n)\nCREATE TABLE `a` (\n  `y` int\n)\n", ""),
    ),
  CREATE_TABLE_FORMATO_INVALIDO: () =>
    assertRejectedCode("CREATE_TABLE_FORMATO_INVALIDO", () => expectedSchemaFromCreateTables("CREATE TABLE sem_backtick (\n", "")),
  CREATE_TABLE_SEM_COLUNAS: () =>
    assertRejectedCode("CREATE_TABLE_SEM_COLUNAS", () => expectedSchemaFromCreateTables("CREATE TABLE `a` (\n)\n", "")),
  CREATE_TABLE_COLUNA_NOME_INVALIDO: () =>
    assertRejectedCode("CREATE_TABLE_COLUNA_NOME_INVALIDO", () => expectedSchemaFromCreateTables(`CREATE TABLE \`a\` (\n  \`1${TRAVERSAL_SENTINEL}\` int\n)\n`, "")),
  CREATE_TABLE_COLUNA_DUPLICADA: () =>
    assertRejectedCode("CREATE_TABLE_COLUNA_DUPLICADA", () => expectedSchemaFromCreateTables("CREATE TABLE `a` (\n  `x` int,\n  `x` int\n)\n", "")),
  CREATE_TABLE_LINHA_NAO_RECONHECIDA: () =>
    assertRejectedCode("CREATE_TABLE_LINHA_NAO_RECONHECIDA", () => expectedSchemaFromCreateTables(`CREATE TABLE \`a\` (\n  ALGO ${TRAVERSAL_SENTINEL}\n)\n`, "")),
  CREATE_TABLE_SEM_FECHAMENTO: () =>
    assertRejectedCode("CREATE_TABLE_SEM_FECHAMENTO", () => expectedSchemaFromCreateTables("CREATE TABLE `a` (\n  `x` int", "")),
  NENHUM_CREATE_TABLE: () => assertRejectedCode("NENHUM_CREATE_TABLE", () => expectedSchemaFromCreateTables("SELECT 1;\n", "")),
  MODULO_INVALIDO: () =>
    assertRejectedCode("MODULO_INVALIDO", () =>
      expectedSchemaFromCreateTables("CREATE TABLE `a` (\n  `x` int\n)\n", `item_id;tipo;origem;descricao;status_erp;em_uso;modulo\na.x;COL;s;t;nao;ativo;${TRAVERSAL_SENTINEL}\n`),
    ),
  COLUNA_MULTIPLOS_DONOS: () =>
    assertRejectedCode("COLUNA_MULTIPLOS_DONOS", () =>
      expectedSchemaFromCreateTables(
        "CREATE TABLE `a` (\n  `x` int\n)\n",
        "item_id;tipo;origem;descricao;status_erp;em_uso;modulo\na.x;COL;s;t;nao;ativo;M01\na.x;COL;s;t;nao;ativo;M01\n",
      ),
    ),
  COLUNA_SEM_DONO: () => assertRejectedCode("COLUNA_SEM_DONO", () => expectedSchemaFromCreateTables("CREATE TABLE `a` (\n  `x` int\n)\n", "")),
  COLUNA_FORA_DO_ESQUEMA: () =>
    assertRejectedCode("COLUNA_FORA_DO_ESQUEMA", () =>
      expectedSchemaFromCreateTables(
        "CREATE TABLE `a` (\n  `x` int\n)\n",
        "item_id;tipo;origem;descricao;status_erp;em_uso;modulo\na.x;COL;s;t;nao;ativo;M01\nb.y;COL;s;t;nao;ativo;M01\n",
      ),
    ),
  // hash/leitor dentro de buildManifest
  HASH_INVALIDO: () => assertRejectedCode("HASH_INVALIDO", () => buildManifest({ ...buildArgs(validReceipt()), hashFile: async () => TRAVERSAL_SENTINEL })),
  LEITURA_INVALIDA: () => assertRejectedCode("LEITURA_INVALIDA", () => buildManifest({ ...buildArgs(validReceipt()), tableReader: async () => null })),
  CONTAGEM_FISICA_INVALIDA: () =>
    assertRejectedCode("CONTAGEM_FISICA_INVALIDA", () =>
      buildManifest({ ...buildArgs(validReceipt()), tableReader: async () => ({ rows: -1, columns: syntheticColumns("atendimento") }) }),
    ),
  LINHAS_FISICAS_DIVERGENTES: () =>
    assertRejectedCode("LINHAS_FISICAS_DIVERGENTES", () =>
      buildManifest({
        ...buildArgs(validReceipt()),
        tableReader: async (file: string) => ({ rows: 999999, columns: syntheticColumns(file.replace(/^tables\//, "").replace(/\.ndjson$/, "")) }),
      }),
    ),
  COLUNAS_RECEBIDAS_INVALIDAS: () => {
    const receipt = validReceipt();
    return assertRejectedCode("COLUNAS_RECEBIDAS_INVALIDAS", () =>
      buildManifest({
        ...buildArgs(receipt),
        tableReader: async (file: string) => {
          const name = file.replace(/^tables\//, "").replace(/\.ndjson$/, "");
          return { rows: receipt.tables.find((table) => table.name === name)?.rows ?? 0, columns: ["a", "a"] };
        },
      }),
    );
  },
  ESQUEMA_RECEBIDO_DIVERGE: () => {
    const receipt = validReceipt();
    return assertRejectedCode("ESQUEMA_RECEBIDO_DIVERGE", () =>
      buildManifest({
        ...buildArgs(receipt),
        tableReader: async (file: string) => {
          const name = file.replace(/^tables\//, "").replace(/\.ndjson$/, "");
          return { rows: receipt.tables.find((table) => table.name === name)?.rows ?? 0, columns: syntheticColumns(name).slice(1) };
        },
      }),
    );
  },
  SOMA_LINHAS_DIVERGENTE: () => {
    const receipt = validReceipt();
    receipt.tables[0].rows += 1;
    return assertRejectedCode("SOMA_LINHAS_DIVERGENTE", () => buildManifest(buildArgs(receipt)));
  },
  TABELA_ZERO_LINHAS_DIVERGENTE: () => {
    const receipt = validReceipt();
    const zero = receipt.tables.find((table) => table.name === "feriados_municipais");
    const positive = receipt.tables.find((table) => table.name === "atendimento");
    assert.ok(zero && positive);
    zero.rows = 1;
    positive.rows -= 1;
    return assertRejectedCode("TABELA_ZERO_LINHAS_DIVERGENTE", () => buildManifest(buildArgs(receipt)));
  },
  // CLI: argumentos e recibo
  ARGUMENTOS_PARES: () => {
    assertCliError("ARGUMENTOS_PARES", ["--receipt"]);
  },
  ARGUMENTO_OBRIGATORIO: () => {
    assertCliError("ARGUMENTO_OBRIGATORIO", ["--receipt", `${TRAVERSAL_SENTINEL}.json`]);
  },
  RECIBO_ILEGIVEL: () => {
    assertCliError("RECIBO_ILEGIVEL", [
      "--receipt", path.join(staging, "percurso-recipiente", `${TRAVERSAL_SENTINEL}.json`),
      "--table-inventory", "x", "--schema-inventory", "x", "--expected-schema", "x", "--files-root", "x", "--output", "x",
    ]);
  },
  RECIBO_JSON_INVALIDO: () => {
    const dir = path.join(staging, "percurso-recipiente-json");
    mkdirSync(dir, { recursive: true });
    const receiptPath = path.join(dir, "recibo.json");
    writeFileSync(receiptPath, TRAVERSAL_SENTINEL, "utf8");
    assertCliError("RECIBO_JSON_INVALIDO", [
      "--receipt", receiptPath,
      "--table-inventory", "x", "--schema-inventory", "x", "--expected-schema", "x", "--files-root", "x", "--output", "x",
    ]);
  },
  // F1 — peças database/media do recibo unificado (CA-02). Cada código é exercitado por um caminho real.
  MEDIA_LISTA_ESPERADA: () =>
    assertRejectedCode("MEDIA_LISTA_ESPERADA", () =>
      buildManifest({ ...buildArgs(validReceipt()), receipt: { ...validReceipt(), media: TRAVERSAL_SENTINEL } }),
    ),
  DATABASE_LISTA_ESPERADA: () =>
    assertRejectedCode("DATABASE_LISTA_ESPERADA", () =>
      buildManifest({ ...buildArgs(validReceipt()), receipt: { ...validReceipt(), database: TRAVERSAL_SENTINEL } }),
    ),
  MEDIA_DUPLICADA: () => {
    const piece = { reference: "dup", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: "none" };
    return assertRejectedCode("MEDIA_DUPLICADA", () => assertMediaParity([piece, { ...piece }], [piece]));
  },
  DATABASE_DUPLICADA: () => {
    const piece = { reference: "dup", type: "application/octet-stream", bytes: 0, sha256: PIECE_SHA };
    return assertRejectedCode("DATABASE_DUPLICADA", () => assertDatabaseParity([piece, { ...piece }], [piece]));
  },
  MEDIA_PARIDADE_FALHOU: () =>
    assertRejectedCode("MEDIA_PARIDADE_FALHOU", () =>
      assertMediaParity([{ reference: "x", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: "none" }], []),
    ),
  DATABASE_PARIDADE_FALHOU: () =>
    assertRejectedCode("DATABASE_PARIDADE_FALHOU", () =>
      assertDatabaseParity([{ reference: "x", type: "application/octet-stream", bytes: 0, sha256: PIECE_SHA }], []),
    ),
  MEDIA_BYTES_DIVERGENTES: () =>
    assertRejectedCode("MEDIA_BYTES_DIVERGENTES", () =>
      assertMediaParity(
        [{ reference: "x", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: "none" }],
        [{ reference: "x", bytes: 1, sha256: PIECE_SHA }],
      ),
    ),
  DATABASE_BYTES_DIVERGENTES: () =>
    assertRejectedCode("DATABASE_BYTES_DIVERGENTES", () =>
      assertDatabaseParity(
        [{ reference: "x", type: "application/octet-stream", bytes: 0, sha256: PIECE_SHA }],
        [{ reference: "x", bytes: 1, sha256: PIECE_SHA }],
      ),
    ),
  MEDIA_SHA256_DIVERGENTE: () =>
    assertRejectedCode("MEDIA_SHA256_DIVERGENTE", () =>
      assertMediaParity(
        [{ reference: "x", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: "none" }],
        [{ reference: "x", bytes: 0, sha256: "1".repeat(64) }],
      ),
    ),
  DATABASE_SHA256_DIVERGENTE: () =>
    assertRejectedCode("DATABASE_SHA256_DIVERGENTE", () =>
      assertDatabaseParity(
        [{ reference: "x", type: "application/octet-stream", bytes: 0, sha256: PIECE_SHA }],
        [{ reference: "x", bytes: 0, sha256: "1".repeat(64) }],
      ),
    ),
  MEDIA_LEITOR_OBRIGATORIO: () => {
    const receipt = { ...validReceipt(), media: [{ reference: "x", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: "none" }] };
    return assertRejectedCode("MEDIA_LEITOR_OBRIGATORIO", () => buildManifest(buildArgs(receipt)));
  },
  MEDIA_REFERENCIA_INVALIDA: () => {
    const receipt = { ...validReceipt(), media: [{ reference: "", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: "none" }] };
    return assertRejectedCode("MEDIA_REFERENCIA_INVALIDA", () => buildManifest({ ...buildArgs(receipt), mediaReader: pieceMediaReader }));
  },
  MEDIA_TIPO_INVALIDO: () => {
    const receipt = { ...validReceipt(), media: [{ reference: "x", type: "", bytes: 0, sha256: PIECE_SHA, transform: "none" }] };
    return assertRejectedCode("MEDIA_TIPO_INVALIDO", () => buildManifest({ ...buildArgs(receipt), mediaReader: pieceMediaReader }));
  },
  MEDIA_SHA256_INVALIDO: () => {
    const receipt = { ...validReceipt(), media: [{ reference: "x", type: "image/jpeg", bytes: 0, sha256: TRAVERSAL_SENTINEL, transform: "none" }] };
    return assertRejectedCode("MEDIA_SHA256_INVALIDO", () => buildManifest({ ...buildArgs(receipt), mediaReader: pieceMediaReader }));
  },
  MEDIA_TRANSFORM_INVALIDO: () => {
    const receipt = {
      ...validReceipt(),
      media: [{ reference: "x", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: TRAVERSAL_SENTINEL }],
    };
    return assertRejectedCode("MEDIA_TRANSFORM_INVALIDO", () => buildManifest({ ...buildArgs(receipt), mediaReader: pieceMediaReader }));
  },
  MEDIA_LEITURA_INVALIDA: () => {
    const receipt = { ...validReceipt(), media: [{ reference: "x", type: "image/jpeg", bytes: 0, sha256: PIECE_SHA, transform: "none" }] };
    return assertRejectedCode("MEDIA_LEITURA_INVALIDA", () => buildManifest({ ...buildArgs(receipt), mediaReader: async () => null }));
  },
  DATABASE_REFERENCIA_INVALIDA: () => {
    const receipt = { ...validReceipt(), database: [{ reference: "", type: "application/octet-stream", bytes: 0, sha256: PIECE_SHA }] };
    return assertRejectedCode("DATABASE_REFERENCIA_INVALIDA", () => buildManifest({ ...buildArgs(receipt), mediaReader: pieceMediaReader }));
  },
  DATABASE_TIPO_INVALIDO: () => {
    const receipt = { ...validReceipt(), database: [{ reference: "x", type: "", bytes: 0, sha256: PIECE_SHA }] };
    return assertRejectedCode("DATABASE_TIPO_INVALIDO", () => buildManifest({ ...buildArgs(receipt), mediaReader: pieceMediaReader }));
  },
  DATABASE_SHA256_INVALIDO: () => {
    const receipt = { ...validReceipt(), database: [{ reference: "x", type: "application/octet-stream", bytes: 0, sha256: TRAVERSAL_SENTINEL }] };
    return assertRejectedCode("DATABASE_SHA256_INVALIDO", () => buildManifest({ ...buildArgs(receipt), mediaReader: pieceMediaReader }));
  },
  DATABASE_LEITURA_INVALIDA: () => {
    const receipt = { ...validReceipt(), database: [{ reference: "x", type: "application/octet-stream", bytes: 0, sha256: PIECE_SHA }] };
    return assertRejectedCode("DATABASE_LEITURA_INVALIDA", () => buildManifest({ ...buildArgs(receipt), mediaReader: async () => null }));
  },
};

test("B-LEG-M14-01 (E-M14-01 item 2): todo código do registro tem um caminho exercitado e nenhum ecoa sentinela", async () => {
  const missing = MANIFEST_ERROR_CODES.filter((code) => !Object.hasOwn(errorPathScenarios, code));
  assert.deepEqual(missing, [], "códigos do registro sem cenário de percurso");
  const extra = Object.keys(errorPathScenarios).filter((code) => !MANIFEST_ERROR_CODES.includes(code));
  assert.deepEqual(extra, [], "cenários de percurso fora do registro");
  for (const code of MANIFEST_ERROR_CODES) {
    await errorPathScenarios[code]();
  }
});

// Último teste do arquivo (os testes de um arquivo rodam em sequência): roda esta suíte num processo filho e
// confere que ela não deixa a pasta temporária no repositório. Dentro do filho, este teste é pulado.
test(
  "B-LEG-M14-01 (B3): a suíte não deixa resíduo em tests/tmp-legacy-import-manifest",
  { skip: process.env.LEGACY_MANIFEST_SUITE_CHILD === "1" },
  () => {
    const { NODE_TEST_CONTEXT: _ignored, ...inherited } = process.env;
    const child = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", "--import", "tsx", fileURLToPath(import.meta.url)],
      {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 300_000,
        env: { ...inherited, LEGACY_MANIFEST_SUITE_CHILD: "1" },
      },
    );
    // Só o resíduo decide este teste; os outros testes do filho já rodam neste mesmo processo pai.
    assert.ok(child.status === 0 || child.status === 1, `processo filho terminou com ${child.status}: ${child.stderr}`);
    assert.equal(existsSync(staging), false, "a suíte deixou tests/tmp-legacy-import-manifest no repositório");
  },
);
