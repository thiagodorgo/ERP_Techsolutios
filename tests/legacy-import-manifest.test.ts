import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildManifest,
  countFileLines,
  createSafeFileHasher,
  createSafeFileLineCounter,
  parseDelimited,
  resolveWithinRoot,
  sha256File,
} from "../scripts/legacy-import/manifest.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DRIVE = "C:";
const USERS = "Users";
// Montado por partes (nunca literal): o guarda tests/repo-sem-caminho-local.test.ts varre o
// texto-fonte rastreado e reprova caminho de home escrito por extenso, inclusive neste arquivo.
const RE_CAMINHO_DE_HOME_LOCAL = new RegExp(
  [DRIVE, USERS, ""].join("\\\\") + "|" + [DRIVE, USERS, ""].join("/"),
  "i",
);
const tableInventoryText = readFileSync(
  path.join(repoRoot, "docs/migracao-legado/inventario-tabelas-estudo.csv"),
  "utf8",
);
const schemaInventoryText = readFileSync(
  path.join(repoRoot, "docs/migracao-legado/inventario-esquema-m14.csv"),
  "utf8",
);
const tables = parseDelimited(tableInventoryText);

function syntheticHash(relativeFile: string): Promise<string> {
  return Promise.resolve(createHash("sha256").update(`fixture:${relativeFile}`).digest("hex"));
}

function syntheticLineCounter(receipt: { tables: Array<{ name: string; rows: number }> }): (_file: string, tableName: string) => Promise<number> {
  const rowsByName = new Map(receipt.tables.map((table) => [table.name, table.rows]));
  return (_file, tableName) => Promise.resolve(rowsByName.get(tableName) ?? 0);
}

function validReceipt() {
  return {
    snapshot: {
      id: "synthetic-study-snapshot",
      captured_at: "2026-11-30T00:00:00Z",
      encoding: "utf8mb4",
      timezone: "UTC",
      schema_sha256: createHash("sha256").update(schemaInventoryText, "utf8").digest("hex"),
    },
    tables: tables.map((table) => ({
      name: table.table,
      rows: Number(table.study_rows),
      file: `tables/${table.table}.ndjson`,
    })),
  };
}

test("B-LEG-M14-01: manifesto sintético fecha 88 tabelas, 1.127.662 linhas e hashes", async () => {
  const receipt = validReceipt();
  const manifest = await buildManifest({
    receipt,
    tableInventoryText,
    schemaInventoryText,
    hashFile: syntheticHash,
    lineCounter: syntheticLineCounter(receipt),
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
      lineCounter: syntheticLineCounter(missingTable),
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
      lineCounter: syntheticLineCounter(wrongTotal),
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
    lineCounter: syntheticLineCounter(cutoverReceipt),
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
    lineCounter: syntheticLineCounter(receipt),
  });
  assert.equal(manifest.summary.schema_item_count, 330);
  assert.equal(manifest.summary.always_empty_schema_items, 59);
  assert.equal(new Set(manifest.schema.map((item) => item.item_id)).size, 330);
  for (const tableName of ["feriados_municipais", "log_navegacao", "notificacao", "veiculos_renajud"]) {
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
      lineCounter: syntheticLineCounter(wrongZeroLineTable),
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
      lineCounter: syntheticLineCounter(receipt),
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
      lineCounter: syntheticLineCounter(receiptWithSecretField),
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
      lineCounter: syntheticLineCounter(receiptWithPrivateKey),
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
  const staging = path.join(repoRoot, "tests", "tmp-legacy-import-manifest");
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "tabela.ndjson");
  await writeFile(tableFile, content, "utf8");
  assert.equal(await sha256File(tableFile), expected);
});

test("B-LEG-M14-01: hasher seguro resolve o arquivo real e recusa travessia", async () => {
  const content = "fixture-sintetico-do-hasher-seguro";
  const expected = createHash("sha256").update(content).digest("hex");
  const staging = path.join(repoRoot, "tests", "tmp-legacy-import-manifest");
  mkdirSync(staging, { recursive: true });
  await writeFile(path.join(staging, "tabela.ndjson"), content, "utf8");
  const hashFile = createSafeFileHasher(staging);
  assert.equal(await hashFile("tabela.ndjson", "tabela"), expected);
  await assert.rejects(hashFile("../fora.ndjson", "tabela"), /sai da \u00e1rea privada/);
});

test("B-LEG-M14-01: contador de linhas físicas conta NDJSON real", async () => {
  const staging = path.join(repoRoot, "tests", "tmp-legacy-import-manifest");
  mkdirSync(staging, { recursive: true });
  const tableFile = path.join(staging, "contagem.ndjson");
  await writeFile(tableFile, '{"a":1}\n{"a":2}\n', "utf8");
  assert.equal(await countFileLines(tableFile), 2);
  await writeFile(tableFile, '{"a":1}', "utf8");
  assert.equal(await countFileLines(tableFile), 1);
});

test("B-LEG-M14-01: pacote fisicamente truncado reprova pela contagem de linhas", async () => {
  const staging = path.join(repoRoot, "tests", "tmp-legacy-import-manifest");
  mkdirSync(path.join(staging, "tables"), { recursive: true });
  const receipt = validReceipt();
  const firstTable = receipt.tables[0];
  firstTable.rows = 42;
  await writeFile(path.join(staging, "tables", `${firstTable.name}.ndjson`), "{}\n", "utf8");
  await assert.rejects(
    buildManifest({
      receipt,
      tableInventoryText,
      schemaInventoryText,
      hashFile: createSafeFileHasher(staging),
      lineCounter: createSafeFileLineCounter(staging),
    }),
    /linhas físicas de .* diferem da contagem declarada/,
  );
});

test("B-LEG-M14-01: schema_sha256 divergente do manifesto de esquema reprova", async () => {
  const receipt = validReceipt();
  receipt.snapshot.schema_sha256 = createHash("sha256").update("esquema-trocado").digest("hex");
  await assert.rejects(
    buildManifest({
      receipt,
      tableInventoryText,
      schemaInventoryText,
      hashFile: syntheticHash,
      lineCounter: syntheticLineCounter(receipt),
    }),
    /schema_sha256 não confere com o manifesto de esquema/,
  );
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
