import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

test("chave do prazo nao existe na fonte", () => {
  const obsolete = ["AUCTION_TERM", "FROM_ENTRY_ENABLED"].join("_");
  const parameter = ["fromEntry", "Enabled"].join("");
  function visit(path: string): void {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const target = join(path, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
        const text = readFileSync(target, "utf8");
        assert.equal(text.includes(obsolete) || text.includes(parameter), false, target);
      }
    }
  }
  visit("src"); visit("tests");
  assert.equal(readFileSync(".env.example", "utf8").includes(obsolete), false);
});
