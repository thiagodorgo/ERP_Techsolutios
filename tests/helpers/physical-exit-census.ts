import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

// B-FECHA-PATIO-RENAJUD — censo de quem tira o veículo do pátio (apoio ao dev; a PROVA da regra é o banco, no T-19).
//
// Regra: toda escrita em `impoundProcess` e todo SQL cru que muda `impound_processes` precisa de
// `await assertPhysicalExitAllowedTx(…)` ANTES, na mesma função, quando grava `yard_id`, quando grava um `status` que a
// tabela do produto marca "trava", ou quando não dá para ler o que grava (variável). Na dúvida, acusa. Não há lista de
// exceções nem contagem de vias: a tabela de situações é a do próprio produto, recebida por parâmetro.
//
// Limites declarados: confere que a guarda é chamada antes, não que recebeu os argumentos certos (isso é dos testes de
// comportamento); e não enxerga SQL montado aos pedaços. Quem recusa nesses casos é o gatilho do banco.

const GUARD = "assertPhysicalExitAllowedTx";
const WRITES = new Set(["update", "updateMany", "updateManyAndReturn", "upsert"]);
const TABLE = String.raw`(?:ONLY\s+)?(?:"?public"?\s*\.\s*)?"?impound_processes"?(?![\w])`;
const SQL_WRITES = [
  new RegExp(String.raw`\bUPDATE\s+${TABLE}[\s\S]*?\bSET\b([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|$)`, "i"),
  new RegExp(String.raw`\bMERGE\s+INTO\s+${TABLE}[\s\S]*?\bUPDATE\s+SET\b([\s\S]*)$`, "i"),
  new RegExp(String.raw`\bINSERT\s+INTO\s+${TABLE}[\s\S]*?\bDO\s+UPDATE\s+SET\b([\s\S]*)$`, "i"),
];

export type PhysicalExitFinding = { readonly file: string; readonly line: number; readonly owner: string; readonly why: string };
export type ExitTable = Readonly<Record<string, "trava" | "livre">>;

function ownerOf(node: ts.Node): ts.Node {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isFunctionLike(current)) return current;
  }
  return node.getSourceFile();
}

function guardedBefore(write: ts.Node): boolean {
  const owner = ownerOf(write);
  let guarded = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isAwaitExpression(node) && ts.isCallExpression(node.expression) && node.getStart() < write.getStart()
      && node.expression.expression.getText().split(".").at(-1) === GUARD && ownerOf(node) === owner
    ) guarded = true;
    ts.forEachChild(node, visit);
  };
  visit(owner);
  return guarded;
}

/** Motivo pelo qual os dados gravados PODEM tirar o veículo do pátio; `undefined` se comprovadamente não tiram. */
function exitReason(data: ts.Expression, table: ExitTable): string | undefined {
  if (ts.isParenthesizedExpression(data) || ts.isAsExpression(data) || ts.isSatisfiesExpression(data)) return exitReason(data.expression, table);
  if (ts.isCallExpression(data) && data.arguments.length === 1) return exitReason(data.arguments[0]!, table); // compact({…})
  if (ts.isConditionalExpression(data)) return exitReason(data.whenTrue, table) ?? exitReason(data.whenFalse, table);
  if (!ts.isObjectLiteralExpression(data)) return "dados em variável";
  for (const property of data.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = exitReason(property.expression, table);
      if (spread) return spread;
      continue;
    }
    if (!property.name || ts.isComputedPropertyName(property.name)) return "campo calculado";
    const name = property.name.getText().replace(/["']/g, "");
    if (name === "yard_id" || name === "yard") return "yard_id";
    if (name !== "status") continue;
    const value = ts.isPropertyAssignment(property) ? property.initializer : undefined;
    if (!value || !ts.isStringLiteralLike(value)) return "status em variável";
    if (table[value.text] !== "livre") return `status ${value.text}`;
  }
  return undefined;
}

/** `cliente.impoundProcess.update(…)`, também com `?.` e com índice (`cliente["impoundProcess"]["update"]`). */
function memberName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return undefined;
}

function prismaWriteReason(call: ts.CallExpression, table: ExitTable): string | undefined {
  const target = call.expression;
  const method = memberName(target);
  if (!method || !WRITES.has(method)) return undefined;
  if (memberName((target as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression) !== "impoundProcess") return undefined;
  const argument = call.arguments[0];
  if (!argument || !ts.isObjectLiteralExpression(argument)) return "argumento em variável";
  const key = method === "upsert" ? "update" : "data";
  const data = argument.properties.find((property) => property.name?.getText().replace(/["']/g, "") === key);
  return data && ts.isPropertyAssignment(data) ? exitReason(data.initializer, table) : "dados em variável";
}

function sqlWriteReason(node: ts.Node): string | undefined {
  if (!ts.isStringLiteralLike(node) && !ts.isTemplateExpression(node)) return undefined;
  for (const pattern of SQL_WRITES) {
    const assignments = pattern.exec(node.getText())?.[1];
    // Coluna que diz onde o veículo está, ou nome de coluna montado em runtime (interpolação que não é o valor de um `=`).
    if (assignments && (/\b(?:status|yard_id)\b/i.test(assignments) || /(?:^|,)\s*\$\{/.test(assignments))) return "SQL cru";
  }
  return undefined;
}

export function analyzePhysicalExits(file: string, text: string, table: ExitTable): PhysicalExitFinding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const findings: PhysicalExitFinding[] = [];
  const visit = (node: ts.Node): void => {
    const why = (ts.isCallExpression(node) ? prismaWriteReason(node, table) : undefined) ?? sqlWriteReason(node);
    if (why && !guardedBefore(node)) {
      const owner = ownerOf(node) as ts.Node & { readonly name?: ts.Node };
      findings.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, owner: owner.name?.getText() ?? "(sem nome)", why });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

export function censusPhysicalExits(root: string, table: ExitTable): { readonly files: number; readonly findings: PhysicalExitFinding[] } {
  const names = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"));
  const findings = names.flatMap((name) =>
    analyzePhysicalExits(`src/${name.replaceAll("\\", "/")}`, readFileSync(path.join(root, "src", name), "utf8"), table));
  return { files: names.length, findings };
}
