import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const root = process.cwd();
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(dir, entry.name);
    return entry.isDirectory() ? sources(name) : /\.[cm]?tsx?$/.test(name) ? [name] : [];
  });
}
test("frontend não alcança banco, configuração de ambiente nem Prisma", () => {
  const pending = sources(path.join(root, "frontend/src"));
  const seen = new Set<string>();
  const violations: string[] = [];
  while (pending.length) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const rel = path.relative(root, file).replaceAll("\\", "/");
    if (rel === "src/config/env.ts" || rel.startsWith("src/database/")) violations.push(rel);
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node): void {
      let specifier: ts.Expression | undefined;
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) specifier = node.moduleSpecifier;
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier = node.argument.literal;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) specifier = node.arguments[0];
      if (specifier && ts.isStringLiteralLike(specifier)) {
        const name = specifier.text;
        if (name === "@prisma/client" || name.startsWith("@prisma/client/")) violations.push(`${rel} -> ${name}`);
        if (name.startsWith(".")) {
          const resolved = ts.resolveModuleName(name, file, { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, allowJs: false }, ts.sys).resolvedModule;
          if (resolved && !resolved.isExternalLibraryImport) pending.push(path.normalize(resolved.resolvedFileName));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(violations.sort(), []);
});
