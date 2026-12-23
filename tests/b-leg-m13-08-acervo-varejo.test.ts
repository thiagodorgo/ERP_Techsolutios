import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const inventoryRelativePath = "docs/migracao-legado/inventario-acervo-varejo.csv";
const inventoryPath = path.join(repoRoot, inventoryRelativePath);
const manifestPath = path.join(repoRoot, "docs/migracao-legado/manifesto-entrada.md");

const expectedTables = [
  "condic_item",
  "condicional",
  "estoque",
  "grupo_prod",
  "produtos",
  "subgrupo_prod",
  "venda_item",
  "vendas",
];

test("B-LEG-M13-08: inventário M14 destina as oito tabelas órfãs ao acervo privado", () => {
  const lines = fs.readFileSync(inventoryPath, "utf8").trim().split(/\r?\n/u);
  assert.equal(lines.shift(), "table;source_evidence;archive_destination;state");

  const rows = lines.map((line) => {
    const [table, sourceEvidence, archiveDestination, state, ...extra] = line.split(";");
    assert.deepEqual(extra, [], `linha inesperada no inventário: ${table}`);
    assert.equal(sourceEvidence, "F2/tela-codigo-banco.csv", `fonte inesperada para ${table}`);
    assert.equal(archiveDestination, "acervo_privado", `destino inesperado para ${table}`);
    assert.equal(state, "aguarda_recebimento", `estado inesperado para ${table}`);
    return table;
  });

  assert.deepEqual([...rows].sort(), expectedTables);
  assert.equal(new Set(rows).size, expectedTables.length, "o inventário não pode repetir tabela");
});

test("B-LEG-M13-08: manifesto distingue o inventário suplementar do denominador de 88 tabelas", () => {
  const manifest = fs.readFileSync(manifestPath, "utf8");
  assert.match(manifest, new RegExp(inventoryRelativePath.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  assert.match(manifest, /não altera o denominador de 88 tabelas/iu);
  assert.match(manifest, /ausentes do snapshot do estudo/iu);
});
