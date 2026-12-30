import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const inventoryPath = "docs/migracao-legado/inventario-esquema-m04.csv";
const runnerPath = "src/modules/legacy-import/import-batch.runner.ts";
const repositoryPath = "src/modules/legacy-import/legacy-import-prisma.repository.ts";

test("T-08P: censo nominal de procedência e evidência por célula", () => {
  const inventory = read(inventoryPath).trimEnd().split(/\r?\n/).slice(1);
  assert.equal(inventory.length, 191);
  const expected = [...new Set(inventory.map((line) => line.split(";")[0]!.split(".")[0]!))].sort();
  assert.equal(expected.length, 14);
  const document = read("docs/migracao-legado/procedencia-m04.md");
  const rows = document.split(/\r?\n/).filter((line) => /^\| `[^`]+` \|/.test(line));
  const cells = rows.map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
  assert.deepEqual(cells.map((row) => row[0]!.slice(1, -1)).sort(), expected);
  for (const row of cells) {
    assert.equal(row.length, 6, row[0]);
    const [source, field, , , writer] = row;
    const [, name, inventoryLine] = field!.match(/^`(\w+)` `docs\/migracao-legado\/inventario-esquema-m04\.csv:(\d+)`$/) ?? [];
    assert.ok(name && inventoryLine, `${source}: campo do inventário sem referência exata`);
    assert.equal(inventory[Number(inventoryLine) - 2]?.split(";")[0], `${source!.slice(1, -1)}.${name}`);
    for (const [path, symbol] of [[runnerPath, "projectM04Archive"], [repositoryPath, "projectM04Batch"]] as const) {
      const reference = [...writer!.matchAll(/`([\w./-]+):(\d+)`/g)].find(([, target]) => target === path);
      assert.ok(reference, `${source}: gravador sem referência a ${path}`);
      assert.ok(read(path).split(/\r?\n/)[Number(reference[2]) - 1]?.includes(symbol),
        `${source}: referência do gravador não comprova ${symbol}`);
    }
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
