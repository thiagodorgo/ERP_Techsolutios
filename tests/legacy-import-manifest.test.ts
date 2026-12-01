import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildManifest,
  createSafeFileHasher,
  createSafeTableReader,
  parseDelimited,
  readTableFile,
  resolveWithinRoot,
  sha256File,
} from "../scripts/legacy-import/manifest.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestScript = path.join(repoRoot, "scripts/legacy-import/manifest.mjs");
const tableInventoryPath = path.join(repoRoot, "docs/migracao-legado/inventario-tabelas-estudo.csv");
const schemaInventoryPath = path.join(repoRoot, "docs/migracao-legado/inventario-esquema-m14.csv");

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
const tables = parseDelimited(tableInventoryText);
const ZERO_LINE_TABLES = new Set(["feriados_municipais", "log_navegacao", "notificacao", "veiculos_renajud"]);

const inventoryColumnsByTable = new Map<string, string[]>();
for (const row of parseDelimited(schemaInventoryText)) {
  const separator = row.item_id.indexOf(".");
  const tableName = row.item_id.slice(0, separator);
  const column = row.item_id.slice(separator + 1);
  inventoryColumnsByTable.set(tableName, [...(inventoryColumnsByTable.get(tableName) ?? []), column]);
}

// Colunas do pacote sintético: as do inventário M14 para as 27 tabelas dele; uma coluna técnica para as outras.
function syntheticColumns(tableName: string): string[] {
  return inventoryColumnsByTable.get(tableName) ?? ["id"];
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
  return (_file: string, tableName: string) =>
    Promise.resolve({ rows: rowsByName.get(tableName) ?? 0, columns: syntheticColumns(tableName) });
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
    hashFile: syntheticHash,
    tableReader: syntheticTableReader(receipt),
  });

  assert.equal(manifest.summary.table_count, 88);
  assert.equal(manifest.summary.row_count, 1_127_662);
  assert.match(manifest.summary.batch_sha256, /^[a-f0-9]{64}$/);
  assert.equal(manifest.tables.length, 88);
  assert.ok(manifest.tables.every((table) => /^[a-f0-9]{64}$/.test(table.sha256)));
});

test("B-LEG-M14-01: paridade recusa tabela ausente e soma divergente", async () => {
  const missingTable = validReceipt();
  missingTable.tables.pop();
  await assert.rejects(
    buildManifest({
      receipt: missingTable,
      tableInventoryText,
      schemaInventoryText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(missingTable),
    }),
    /paridade de tabelas falhou/,
  );

  const wrongTotal = validReceipt();
  wrongTotal.tables[0].rows += 1;
  await assert.rejects(
    buildManifest({
      receipt: wrongTotal,
      tableInventoryText,
      schemaInventoryText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(wrongTotal),
    }),
    /soma de linhas deve ser 1127662; recebeu 1127663/,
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
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(wrongZeroLineTable),
    }),
    /feriados_municipais deve constar com zero linhas/,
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
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receipt),
    }),
    /manifesto de esquema deve ter 330 colunas; recebeu 329/,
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
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receiptWithSecretField),
    }),
    /snapshot contém campos não permitidos: access_key/,
  );

  const receiptWithPrivateKey = validReceipt();
  receiptWithPrivateKey.snapshot.id = "-----BEGIN PRIVATE KEY-----";
  await assert.rejects(
    buildManifest({
      receipt: receiptWithPrivateKey,
      tableInventoryText,
      schemaInventoryText,
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receiptWithPrivateKey),
    }),
    /material sensível recusado/,
  );
});

test("B-LEG-M14-01: arquivo de tabela não aceita caminho absoluto nem travessia", () => {
  const privateRoot = path.resolve(repoRoot, "private-staging-fixture");
  assert.throws(() => resolveWithinRoot(privateRoot, "../fora.ndjson", "exemplo"), /sai da área privada/);
  assert.throws(() => resolveWithinRoot(privateRoot, path.resolve(repoRoot, "fora.ndjson"), "exemplo"), /caminho relativo/);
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
  await assert.rejects(hashFile("../fora.ndjson", "tabela"), /sai da área privada/);
});

test("B-LEG-M14-01: leitor de tabela conta registros físicos de NDJSON real (LF, CRLF e última linha sem quebra)", async () => {
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "contagem.ndjson");
  const header = JSON.stringify({ $columns: ["a"] });
  await writeFile(tableFile, `${header}\n{"a":1}\n{"a":2}\n`, "utf8");
  assert.deepEqual(await readTableFile(tableFile, "contagem"), { columns: ["a"], rows: 2 });
  await writeFile(tableFile, `${header}\r\n{"a":1}\r\n{"a":2}\r\n`, "utf8");
  assert.deepEqual(await readTableFile(tableFile, "contagem"), { columns: ["a"], rows: 2 });
  await writeFile(tableFile, `${header}\n{"a":1}`, "utf8");
  assert.deepEqual(await readTableFile(tableFile, "contagem"), { columns: ["a"], rows: 1 });
  await writeFile(tableFile, `${header}\n`, "utf8");
  assert.deepEqual(await readTableFile(tableFile, "contagem"), { columns: ["a"], rows: 0 });
});

test("B-LEG-M14-01: pacote fisicamente truncado reprova pela contagem de linhas", async () => {
  const pkg = writePackage("truncado");
  const receipt = structuredClone(pkg.receipt);
  const atendimento = receipt.tables.find((table) => table.name === "atendimento");
  assert.ok(atendimento);
  atendimento.rows = 42;
  await assert.rejects(
    buildFromPackage(pkg, receipt, pkg.totalRows + 41),
    /linhas físicas de atendimento \(1\) diferem da contagem declarada \(42\)/,
  );
});

test("B-LEG-M14-01 (B1): arquivo com linhas sem colunas ({}) é recusado", async () => {
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "vazio.ndjson");
  await writeFile(tableFile, `${JSON.stringify({ $columns: ["a"] })}\n{}\n`, "utf8");
  await assert.rejects(readTableFile(tableFile, "vazio"), /vazio: linha 2 sem colunas \(\{\}\)/);
  await writeFile(tableFile, "{}\n{}\n", "utf8");
  await assert.rejects(readTableFile(tableFile, "vazio"), /primeira linha deve ser o cabeçalho/);

  const pkg = writePackage("registros-vazios", { recordFor: () => ({}) });
  await assert.rejects(buildFromPackage(pkg), /linha 2 sem colunas \(\{\}\)/);
});

test("B-LEG-M14-01 (B1): coluna do inventário faltando no arquivo recebido é recusada", async () => {
  const perfilColumns = syntheticColumns("perfil");
  const dropped = perfilColumns[perfilColumns.length - 1];
  const pkg = writePackage("coluna-faltando", {
    headerFor: (tableName) => (tableName === "perfil" ? perfilColumns.slice(0, -1) : syntheticColumns(tableName)),
  });
  await assert.rejects(
    buildFromPackage(pkg),
    new RegExp(`esquema recebido de perfil difere do inventário: faltam 1 \\(${dropped}\\); sobram 0`),
  );
});

test("B-LEG-M14-01 (B1): coluna sobrando no arquivo recebido é recusada", async () => {
  const pkg = writePackage("coluna-sobrando", {
    headerFor: (tableName) => (tableName === "token" ? [...syntheticColumns("token"), "coluna_extra"] : syntheticColumns(tableName)),
  });
  await assert.rejects(
    buildFromPackage(pkg),
    /esquema recebido de token difere do inventário: faltam 0; sobram 1 \(coluna_extra\)/,
  );
});

test("B-LEG-M14-01 (B1): registro com coluna a menos ou a mais que o cabeçalho é recusado", async () => {
  const missing = writePackage("registro-curto", {
    recordFor: (tableName, columns, index) =>
      Object.fromEntries(columns.slice(tableName === "log" ? 1 : 0).map((column) => [column, `sintetico-${index}`])),
  });
  await assert.rejects(buildFromPackage(missing), /tabela log: linha 2 não bate com o cabeçalho \(faltam 1 colunas; sobram 0\)/);

  const extra = writePackage("registro-longo", {
    recordFor: (tableName, columns, index) => ({
      ...Object.fromEntries(columns.map((column) => [column, `sintetico-${index}`])),
      ...(tableName === "log" ? { fora_do_cabecalho: "x" } : {}),
    }),
  });
  await assert.rejects(buildFromPackage(extra), /tabela log: linha 2 não bate com o cabeçalho \(faltam 0 colunas; sobram 1\)/);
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
    /snapshot\.schema_sha256 não confere com o esquema recebido no pacote/,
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
      hashFile: syntheticHash,
      tableReader: syntheticTableReader(receipt),
    }),
    /schema_sha256 não confere com o esquema recebido no pacote/,
  );
});

test("B-LEG-M14-01 (B2): o comando da virada usa o hash real dos bytes e a contagem física", () => {
  const pkg = writePackage("cli-valido");
  const run = runManifestCli(pkg, pkg.receipt, pkg.totalRows);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /manifesto gerado: 88 tabelas, 84 linhas, 330 colunas de esquema/);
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
  assert.match(run.stderr, /manifesto recusado: linhas físicas de atendimento \(1\) diferem da contagem declarada \(2\)/);
  assert.equal(existsSync(run.outputPath), false);
});

test("B-LEG-M14-01 (B1 + B2): o comando da virada recusa pacote com registros sem colunas", () => {
  const pkg = writePackage("cli-registros-vazios", { recordFor: () => ({}) });
  const run = runManifestCli(pkg, pkg.receipt, pkg.totalRows);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /manifesto recusado: arquivo da tabela .+: linha 2 sem colunas \(\{\}\)/);
  assert.equal(existsSync(run.outputPath), false);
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
    "scripts/legacy-import/manifest.mjs",
    "scripts/legacy-import/README.md",
  ];
  const text = paths.map((relativePath) => readFileSync(path.join(repoRoot, relativePath), "utf8")).join("\n");
  assert.doesNotMatch(text, RE_CAMINHO_DE_HOME_LOCAL);
  assert.doesNotMatch(text, /-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}/);
  assert.doesNotMatch(text, /(?:postgres|mysql|redis):\/\/[^\s"/]+:[^\s"@]+@/i);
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
