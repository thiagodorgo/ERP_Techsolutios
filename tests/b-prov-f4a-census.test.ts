import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const patioModule = fileURLToPath(new URL("../src/modules/impound-payments/", import.meta.url));
const platformVault = /(?:^|\/)subscription-billing\/vault(?:\/|$)|(?:^|\/)provider-connections\.vault(?:\.|$)/;
const yardPort = /(?:^|\/)yard-payment-connection\.port(?:\.[cm]?ts|\.js)?$/;

test("T-F4A-12 F4a censo: o módulo do pátio fica sem import do cofre da plataforma e a porta tem um só chamador", () => {
  const vaultImports: string[] = [];
  const portCallers: string[] = [];

  for (const name of readdirSync(patioModule, { recursive: true }).sort()) {
    if (!name.endsWith(".ts")) continue;
    const path = join(patioModule, name);
    const text = readFileSync(path, "utf8");
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const portConstructors = new Set<string>();

    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
      if (platformVault.test(fileName)) vaultImports.push(`${relative(patioModule, path)}: ${fileName}`);
    }

    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      if (!yardPort.test(statement.moduleSpecifier.text)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) {
        portConstructors.add(`${bindings.name.text}.YardPaymentConnectionPort`);
      } else {
        for (const { name, propertyName } of bindings.elements) {
          if ((propertyName ?? name).text === "YardPaymentConnectionPort") portConstructors.add(name.text);
        }
      }
    }

    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node) && portConstructors.has(node.expression.getText(file))) {
        portCallers.push(relative(patioModule, path));
      }
      ts.forEachChild(node, visit);
    };

    if (portConstructors.size > 0) visit(file);
  }

  assert.deepEqual(
    { vaultImports, portCallers },
    { vaultImports: [], portCallers: ["impound-payment.service.ts"] },
    "O módulo do pátio deve construir a porta em um só ponto no serviço e ficar sem import direto do cofre.",
  );
});
