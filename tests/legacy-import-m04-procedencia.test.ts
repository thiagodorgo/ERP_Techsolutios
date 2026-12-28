import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

test("T-08P: censo nominal de procedência e evidência por célula", () => {
  const inventory = read("docs/migracao-legado/inventario-esquema-m04.csv").trimEnd().split(/\r?\n/).slice(1);
  assert.equal(inventory.length, 191);
  const expected = [...new Set(inventory.map((line) => line.split(";")[0]!.split(".")[0]!))].sort();
  assert.equal(expected.length, 14);
  const document = read("docs/migracao-legado/procedencia-m04.md");
  const rows = document.split(/\r?\n/).filter((line) => /^\| `[^`]+` \|/.test(line));
  const cells = rows.map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
  assert.deepEqual(cells.map((row) => row[0]!.slice(1, -1)).sort(), expected);
  for (const row of cells) {
    assert.equal(row.length, 5, row[0]);
    for (const cell of row.slice(1)) {
      assert.ok(cell, `${row[0]}: célula vazia`);
      if (cell.startsWith("LACUNA:")) {
        assert.match(cell, /^LACUNA: falta .{8,}/, `${row[0]}: lacuna sem evidência faltante`);
      } else {
        const refs = [...cell.matchAll(/`((?:src|docs)\/[\w./-]+):(\d+)`/g)];
        assert.ok(refs.length, `${row[0]}: afirmação sem referência: ${cell}`);
        for (const [, path, line] of refs) {
          const source = read(path!).split(/\r?\n/);
          assert.ok(source[Number(line) - 1]?.trim(), `${row[0]}: referência inexistente ${path}:${line}`);
        }
      }
    }
  }
});
