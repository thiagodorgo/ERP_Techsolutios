import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import ts from "typescript";

test("T-SEED-SQL-01: o auxiliar SQL pode ser carregado antes da configuração do servidor", () => {
  const filename = "yard-branch-seed.ts";
  const source = ts.createSourceFile(
    filename,
    readFileSync(new URL(`./helpers/${filename}`, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );

  for (const statement of source.statements) {
    if (ts.isImportEqualsDeclaration(statement)) {
      assert.ok(statement.isTypeOnly, statement.getText(source));
    } else if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly) {
      assert.equal(statement.moduleSpecifier.getText(source).slice(1, -1), "node:crypto", statement.getText(source));
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
      assert.ok(statement.isTypeOnly, statement.getText(source));
    }
  }
});
