import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { adaptStatement } from "../src/modules/patios/charges/charges.adapter";
import { GuiaDebitos } from "../src/modules/patios/charges/components/GuiaDebitos";

const processId = "11111111-1111-4111-8111-111111111111";

function fixture(total: unknown = "100.00") {
  return {
    processId,
    currency: "BRL",
    lines: [
      { id: "linha-1", kind: "ADDITIONAL", serviceCatalogName: "Serviço A", quantity: "1.00", unitAmount: "40.00", totalAmount: "40.00", currency: "BRL" },
      { id: "linha-2", kind: "ADDITIONAL", serviceCatalogName: "Serviço B", quantity: "1.00", unitAmount: "59.99", totalAmount: "59.99", currency: "BRL" },
    ],
    subtotals: [{ kind: "ADDITIONAL", total: "100.00", paid: "7.00", balance: "92.99" }],
    total, paidTotal: "7.00", balance: "92.99", asOfSource: "now", projectedLines: null,
    projectedTotal: null, projectedBalance: null, projectionBlocked: null,
    cap: null, asOf: "2026-12-06T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
  };
}

test("T-E10 dinheiro só formatado: total e saldo são os do servidor, mesmo quando linhas divergem", () => {
  const statement = adaptStatement(fixture());
  assert.ok(statement);
  assert.equal(statement.total, "100.00");
  assert.equal(statement.balance, "92.99");
  const html = renderToStaticMarkup(createElement(GuiaDebitos, {
    statement, loading: false, error: null, denied: false, canCreate: false, onRetry: () => {}, onLaunch: () => {},
  }));
  assert.match(html, /R\$\s*100,00/);
  assert.match(html, /R\$\s*92,99/);
  assert.match(html, /Serviço A/);
  assert.match(html, /Serviço B/);
  assert.doesNotMatch(html, /93,00/);
});

test("T-E10 contrato: dinheiro numérico não é arredondado pelo cliente", () => {
  assert.equal(adaptStatement(fixture(100)), null);
});

test("T-E20 bloco CSS isolado: foco usa token e regras ficam sob a guia", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const start = "/* B-LEG-M03-03e guia de debitos */";
  const end = "/* fim B-LEG-M03-03e */";
  assert.equal(css.split(start).length, 2);
  assert.equal(css.split(end).length, 2);
  const block = css.split(start)[1]?.split(end)[0] ?? "";
  assert.match(block, /outline: 2px solid var\(--ps-foco\); \/\* M03-03e focus \*\//);
  assert.doesNotMatch(block, /#[\da-fA-F]{3,8}\b|rgba?\(/);
  const selectors = [...block.matchAll(/(?:^|})\s*([^{}]+)\s*\{/g)].map((match) => match[1]?.trim());
  assert.ok(selectors.length > 0);
  assert.ok(selectors.every((selector) => selector?.startsWith(".m03-guia-debitos")), selectors.join(" | "));
});

const chargeRoot = path.resolve(new URL("../src/modules/patios/charges/", import.meta.url).pathname.replace(/^\/(?:[A-Za-z]:)/, (part) => part.slice(1)));
const moneyFields = new Set(["unitAmount", "totalAmount", "total", "paidTotal", "paid", "balance", "projectedTotal", "projectedBalance", "amount", "freeAllowance", "quantityCap", "informedQuantity", "chargedQuantity", "quantity"]);
const p4 = new Set([ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken, ts.SyntaxKind.AsteriskAsteriskToken, ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.PercentEqualsToken, ts.SyntaxKind.AsteriskAsteriskEqualsToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken]);
const exceptions = new Map([
  ["components/LancamentoChargeModal.tsx|buildInput|Number(delta) === 0", 1],
  ["components/LancamentoChargeModal.tsx|buildInput|Math.abs(Number(delta)).toFixed(2)", 1],
  ["components/LancamentoChargeModal.tsx|buildInput|Number(quantity) <= 0", 1],
  ["charges.adapter.ts|formatMoney|Number(value)", 1],
  ["charges.adapter.ts|normalizeMoneyInput|Number(withDot)", 1],
  ["charges.adapter.ts|normalizeMoneyInput|numeric.toFixed(2)", 1],
  ["charges.adapter.ts|readNumber|Number(value)", 1],
]);

function chargeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? chargeFiles(file) : /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

function isConverter(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  const target = node.expression;
  return (ts.isIdentifier(target) && ["Number", "parseFloat", "parseInt", "BigInt"].includes(target.text)) ||
    (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && target.expression.text === "Math");
}

function isMoneyProperty(node: ts.Node): boolean {
  return ts.isPropertyAccessExpression(node) && moneyFields.has(node.name.text);
}

function enclosingFunction(node: ts.Node): string {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionDeclaration(current)) return current.name?.text ?? "";
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name) && current.initializer && (ts.isArrowFunction(current.initializer) || ts.isFunctionExpression(current.initializer))) return current.name.text;
  }
  return "";
}

function exceptionFor(node: ts.Node, source: ts.SourceFile, relative: string): { key: string; start: number } | null {
  const functionName = enclosingFunction(node);
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    const key = `${relative}|${functionName}|${current.getText(source)}`;
    if (exceptions.has(key)) return { key, start: current.getStart(source) };
    if (ts.isStatement(current)) break;
  }
  return null;
}

function sourceViolations(relative: string, content: string, found: Map<string, Set<number>>): string[] {
  const source = ts.createSourceFile(relative, content, ts.ScriptTarget.Latest, true, relative.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const violations: string[] = [];
  const flag = (node: ts.Node, rule: string) => {
    const exception = exceptionFor(node, source, relative);
    if (exception) {
      const positions = found.get(exception.key) ?? new Set<number>();
      positions.add(exception.start);
      found.set(exception.key, positions);
      return;
    }
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    violations.push(`${relative}:${line} ${rule}: ${node.getText(source)}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const target = node.expression;
      if (ts.isPropertyAccessExpression(target) && ["reduce", "reduceRight"].includes(target.name.text)) flag(node, "P1");
      if (isConverter(node)) flag(node, "P2");
      if (ts.isPropertyAccessExpression(target) && ["toFixed", "toPrecision"].includes(target.name.text)) flag(node, "P3");
    }
    if (ts.isBinaryExpression(node)) {
      if (p4.has(node.operatorToken.kind)) flag(node, "P4");
      if ([ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(node.operatorToken.kind) &&
        [node.left, node.right].some((operand) => isMoneyProperty(operand) || isConverter(operand))) flag(node, "P5");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

test("T-45 guarda: a pasta charges não calcula dinheiro", () => {
  const files = chargeFiles(chargeRoot);
  const relative = (file: string) => path.relative(chargeRoot, file).replaceAll("\\", "/");
  for (const file of ["charges.adapter.ts", "charges.service.ts", "charges.types.ts", "components/GuiaDebitos.tsx", "components/LancamentoChargeModal.tsx", "useStatement.ts"]) {
    assert.ok(files.some((candidate) => relative(candidate) === file), `${file} ausente da varredura`);
  }
  const found = new Map<string, Set<number>>();
  const violations = files.flatMap((file) => sourceViolations(relative(file), readFileSync(file, "utf8"), found));
  assert.deepEqual(violations, [], violations.join("\n"));
  assert.deepEqual([...found].map(([key, positions]) => [key, positions.size]).sort(), [...exceptions].sort(), "exceções X1–X6 exatas e únicas");
  const controls = [
    ["charges.adapter.ts", "const x = lines.reduce((sum, line) => sum + line.totalAmount, 0);", "P1"],
    ["components/GuiaDebitos.tsx", "const x = Number(s.total) - Number(s.paidTotal);", "P2"],
    ["components/GuiaDebitos.tsx", "const x = value.toFixed(2);", "P3"],
  ] as const;
  for (const [file, content, rule] of controls) {
    const hits = sourceViolations(file, content, new Map());
    assert.ok(hits.some((hit) => hit.includes(rule)), `${rule}: ${hits.join(" | ")}`);
  }
});
