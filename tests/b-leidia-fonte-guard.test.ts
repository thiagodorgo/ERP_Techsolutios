import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { createMemoryResolveTariff } from "../src/modules/tariffs/tariff-resolution.js";

const root = path.resolve(import.meta.dirname, "..");
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}
test("B1 nao liga nenhuma porta", () => {
  for (const file of files(path.join(root, "src"))) {
    if (!file.endsWith(".ts") || file.endsWith(`${path.sep}daily-price.ts`)) continue;
    const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (ts.isStringLiteral(node)) assert.ok(!node.text.endsWith("/daily-price.js"), `${file}: daily pricer enabled`);
      if (ts.isCallExpression(node)) assert.notEqual(node.expression.getText(ast), "createDailyPricer", `${file}: daily pricer enabled`);
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
});
test("toda composicao entrega o livro", async () => {
  assert.equal(typeof createMemoryResolveTariff().dailyBook, "function");
  assert.match(readFileSync(path.join(root, "src/modules/charging/charge-prisma.repository.ts"), "utf8"), /await loadDailyTariffResolver\(/);
  for (const [file, count] of [
    ["charging/charge.accrual.service.ts", 2],
    ["charging/charge-prisma.repository.ts", 1],
    ["tariffs/daily-tariff-book.ts", 1],
    ["impound/impound-prisma.repository.ts", 1],
    ["release/legacy-billed-period-check-prisma.repository.ts", 1],
    ["tariffs/tariff-resolution.ts", 2],
  ] as const) {
    const source = readFileSync(path.join(root, "src/modules", file), "utf8");
    assert.equal((source.match(/dailyBook:\s*\/\/ LEIDIA:livro/g) ?? []).length, count, file);
  }
});
