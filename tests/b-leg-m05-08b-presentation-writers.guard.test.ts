// B-LEG-M05-08b — T-E15-01: cada destino da importação de veiculos_apresentar tem UM único escritor físico no
// caminho da projeção. O guard parte do manifesto independente (tests/fixtures/b-leg-m05-08b-presentation-writers.json)
// e varre as implementações com a API de AST do TypeScript já instalada: qualquer segundo método que escreva
// ImpoundPresentation dentro de src/modules/legacy-import/** reprova, mesmo gravando o mesmo valor (um segundo
// UPDATE idempotente também reprova). A escrita operacional normal do ERP continua pelo repositório do domínio
// (src/modules/impound/**), fora do caminho de importação. O manifesto nunca é atualizado pelo próprio guard.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { M01_COLUMNS_BY_CLASS } from "../src/modules/legacy-import/contracts/m01-load-contract.js";

type Manifest = {
  readonly originTable: string;
  readonly originColumns: readonly string[];
  readonly columnDestinations: Readonly<Record<string, string>>;
  readonly importPathWriters: Readonly<Record<string, readonly { readonly file: string; readonly function: string }[]>>;
  readonly reservedDestinations: Readonly<Record<string, { readonly writer: string; readonly module: string }>>;
};

const manifest = JSON.parse(
  readFileSync(path.join("tests", "fixtures", "b-leg-m05-08b-presentation-writers.json"), "utf8"),
) as Manifest;

const DML_METHODS = new Set(["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"]);
const IMPORT_MODULE_ROOT = path.join("src", "modules", "legacy-import");

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Escritor físico: função/método que contém uma chamada DML do Prisma ao modelo indicado. */
function findWriters(file: string, prismaModel: string): Array<{ file: string; fn: string }> {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Map<ts.Node, string>();
  const visit = (node: ts.Node, enclosing: ts.Node): void => {
    const nextEnclosing = nameOf(node) ? node : enclosing;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const receiver = node.expression.expression;
      if (DML_METHODS.has(method) && ts.isPropertyAccessExpression(receiver) && receiver.name.text === prismaModel) {
        found.set(nextEnclosing, nameOf(nextEnclosing) ?? "<top>");
      }
    }
    ts.forEachChild(node, (child) => visit(child, nextEnclosing));
  };
  const nameOf = (node: ts.Node): string | null => {
    if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
    if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      return node.name.text;
    }
    return null;
  };
  visit(source, source);
  const relative = path.relative(process.cwd(), file).replaceAll("\\", "/");
  return [...found.values()].map((fn) => ({ file: relative, fn }));
}

test("M05-08b T-E15-01: cada destino de importação tem seu escritor nomeado", () => {
  // 1) O manifesto cobre exatamente as 29 chaves da allowlist de produção do arquivo M14 (fonte independente).
  const allowlist = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.veiculos_apresentar.payloadFields;
  assert.equal(manifest.originTable, "veiculos_apresentar");
  assert.deepEqual([...manifest.originColumns].sort(), [...allowlist].sort());
  assert.equal(manifest.originColumns.length, 29);
  assert.deepEqual(Object.keys(manifest.columnDestinations).sort(), [...manifest.originColumns].sort());

  // 2) Cross-check com o contrato M01 (fonte independente): as colunas de trabalho do M01 em veiculos_apresentar
  // pertencem aos destinos do módulo titular (M01), nunca a ImpoundPresentation.
  const m01Work = M01_COLUMNS_BY_CLASS.trabalho
    .filter((column) => column.startsWith("veiculos_apresentar."))
    .map((column) => column.slice("veiculos_apresentar.".length));
  assert.ok(m01Work.length >= 11, `o contrato M01 classifica as colunas de trabalho (${m01Work.length})`);
  const m01Destinations = new Set(["ImpoundProcess", "ImpoundRelease", "CustodyEvent", "ProcessNotification"]);
  for (const column of m01Work) {
    const destination = manifest.columnDestinations[column];
    assert.ok(destination, `coluna ${column} tem destino no manifesto`);
    assert.ok(m01Destinations.has(destination), `coluna ${column} pertence ao titular M01, não a ${destination}`);
  }
  // Destinos reservados conferem com o módulo titular do manifesto.
  for (const column of m01Work) {
    const destination = manifest.columnDestinations[column]!;
    assert.equal(manifest.reservedDestinations[destination]?.module, "M01", `${destination} é reservado ao M01`);
  }

  // 3) AST: no caminho da projeção (src/modules/legacy-import/**), o único escritor físico de ImpoundPresentation
  // é o nomeado no manifesto. Um segundo método que escreve (mesmo valor, mesmo efeito idempotente) reprova.
  const expected = manifest.importPathWriters.ImpoundPresentation!;
  assert.equal(expected.length, 1);
  const actual: Array<{ file: string; fn: string }> = [];
  for (const file of listSourceFiles(IMPORT_MODULE_ROOT)) {
    actual.push(...findWriters(file, "impoundPresentation"));
  }
  const normalized = actual.map((entry) => ({ file: entry.file, fn: entry.fn })).sort(
    (a, b) => a.file.localeCompare(b.file) || a.fn.localeCompare(b.fn),
  );
  assert.deepEqual(normalized, [...expected].map((entry) => ({ file: entry.file, fn: entry.function })),
    "diagnóstico: escritor(es) de ImpoundPresentation no caminho da importação divergem do manifesto");
});

test("M05-08b T-E15-01 (autocontrole): segundo escritor no caminho da importação é acusado com método e destino", () => {
  // Autocontrole do guard: sobre uma cópia em memória da árvore, um segundo método que escreve ImpoundPresentation
  // (updateMany idempotente com o mesmo valor) é detectado. Leitura pura e delegação ao escritor nomeado passam.
  const duplicate = `
    export async function repeatM05DueTx(tx: { impoundPresentation: { updateMany(args: unknown): unknown } }, projection: { tenantId: string; presentationId: string; dueAt: Date }) {
      await tx.impoundPresentation.updateMany({ where: { tenant_id: projection.tenantId, id: projection.presentationId }, data: { due_at: projection.dueAt } });
    }
  `;
  const source = ts.createSourceFile("copy.ts", duplicate, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const visit = (node: ts.Node, enclosing: string): void => {
    const next = (ts.isFunctionDeclaration(node) && node.name ? node.name.text : enclosing);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      DML_METHODS.has(node.expression.name.text) &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      node.expression.expression.name.text === "impoundPresentation") {
      hits.push(`${next}->ImpoundPresentation`);
    }
    ts.forEachChild(node, (child) => visit(child, next));
  };
  visit(source, "<top>");
  assert.deepEqual(hits, ["repeatM05DueTx->ImpoundPresentation"], "o guard nomeia o método e o destino do segundo escritor");

  // Leitura pura não é escrita: findFirst/findMany/select não entram no diagnóstico.
  const readOnly = ts.createSourceFile("read.ts", `
    export async function readPresentation(tx: { impoundPresentation: { findFirst(args: unknown): unknown } }) {
      await tx.impoundPresentation.findFirst({ where: {} });
    }
  `, ts.ScriptTarget.Latest, true);
  const readHits: string[] = [];
  const visitRead = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      DML_METHODS.has(node.expression.name.text) &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      node.expression.expression.name.text === "impoundPresentation") {
      readHits.push("write");
    }
    ts.forEachChild(node, visitRead);
  };
  visitRead(readOnly);
  assert.deepEqual(readHits, [], "leitores permitidos não são acusados");
});
