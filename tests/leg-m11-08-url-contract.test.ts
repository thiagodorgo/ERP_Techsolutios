import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { FINANCIAL_LEGACY_SOURCES, SCREEN_SOURCES } from "../src/modules/legacy-archive/legacy-archive.validators.js";

function arrayFrom(source: string, name: string): string[] {
  const match = source.match(new RegExp(`(?:const|export const) ${name}[^=]*= \\[([\\s\\S]*?)\\];`));
  assert.ok(match, `${name} deve existir`);
  return [...match[1]!.matchAll(/"([a-z_]+)"/g)].map((item) => item[1]!);
}

test("T-01 inventário cobre 11 itens próprios e S01–S13 em overlap sem grant", async () => {
  const inventory = await readFile("docs/legacy-migration/m11-08-url-inventory.md", "utf8");
  const rows = inventory.split(/\r?\n/).filter((line) => /^\| (?:cadastros-2-016|usuarios-fiscal-dash-01[2-9]|E-(?:158|190)|S\d\d) \|/.test(line));
  assert.equal(rows.length, 24);
  for (const id of ["cadastros-2-016", ...Array.from({ length: 8 }, (_, i) => `usuarios-fiscal-dash-0${i + 12}`), "E-158", "E-190"]) {
    assert.equal(rows.filter((row) => row.startsWith(`| ${id} | Próprio M11-08 |`)).length, 1, id);
  }
  for (let i = 1; i <= 13; i++) {
    const id = `S${String(i).padStart(2, "0")}`;
    assert.equal(rows.filter((row) => row.startsWith(`| ${id} | Overlap B-LEG-M11-03 |`) && row.includes("zero Permission, RolePermission e UserPermissionGrant novo")).length, 1, id);
  }
  for (const row of rows.slice(0, 11)) assert.match(row, /SEM MEDIÇÃO.*MANTER/);
});

test("T-08 URLs PHP antigas ficam no inventário e não há redirect nem corte no ERP", async () => {
  const inventory = await readFile("docs/legacy-migration/m11-08-url-inventory.md", "utf8");
  for (const url of ["nota.php", "token.php", "FatVendas.php", "FatCondic.php", "FatNotaSaida.php", "FatNotaEntrada.php"]) {
    assert.match(inventory, new RegExp(url.replace(".", "\\.")));
  }
  assert.match(inventory, /P1.*sem resposta/);
  assert.match(inventory, /POST antigo não é reproduzido por GET/);
});

test("T-12 listas financeiras e yard do frontend coincidem com o backend sem duplicatas", async () => {
  const source = await readFile("frontend/src/modules/legacy-archive/legacy-archive.types.ts", "utf8");
  const financial = arrayFrom(source, "LEGACY_FINANCIAL_SOURCES");
  const yardMatch = source.match(/LEGACY_SCREEN_SOURCES[\s\S]*?yard: \[([\s\S]*?)\]/);
  assert.ok(yardMatch);
  const yard = [...yardMatch[1]!.matchAll(/"([a-z0-9_]+)"/g)].map((item) => item[1]!);
  const sameSet = (actual: string[], expected: readonly string[]) => {
    assert.equal(new Set(actual).size, actual.length, "sem duplicatas");
    assert.deepEqual([...actual].sort(), [...expected].sort());
  };
  sameSet(financial, FINANCIAL_LEGACY_SOURCES);
  sameSet(yard, SCREEN_SOURCES.yard);
  for (const name of ["documentos_fiscais", "tabela_servicos", "unid_fed"]) {
    assert.ok(financial.includes(name));
    assert.ok(yard.includes(name));
  }
});
