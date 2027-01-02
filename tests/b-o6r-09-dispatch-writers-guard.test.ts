import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-O6R-09 (R2-10 da crítica r2; emenda 1 §4) — GUARDA DE VARREDURA dos escritores de despacho.
//
// A atomicidade "estado + linha do tempo na mesma transação" vale POR CONSTRUÇÃO só para quem passa pela interface
// `FieldDispatchRepository` (`createWithEvent`/`transitionWithEvent`). A classe `PrismaFieldDispatchRepository`
// continua exportada com os métodos crus (`create`, `changeStatus`, `reassign`, `createEvent`) porque as fixtures do
// Traccar os usam (R-A9). Esta guarda fecha a porta dos fundos em `src/**`: um chamador novo que instanciasse a classe
// crua, ou que escrevesse direto nos delegates `fieldDispatch`/`fieldDispatchEvent`, gravaria despacho sem evento.
//
//   (i)   `new PrismaFieldDispatchRepository(` só em `field-dispatch-prisma.repository.ts`;
//   (ii)  escrita pelos delegates `fieldDispatch`/`fieldDispatchEvent` só nesse arquivo;
//   (iii) SQL cru que escreve em `field_dispatches`/`field_dispatch_events` em nenhum arquivo de `src/**`;
//   (iv)  `new PrismaWorkOrderRepository(` só nos arquivos congelados abaixo (o mesmo princípio para a OS: a classe
//         crua recebe `tx`, e quem a instancia decide a transação).
//
// ALCANCE DECLARADO: `src/**` em `.ts`. Os testes, `prisma/seed-fleet.ts` e `scripts/**` ficam fora — as fixtures do
// Traccar são as legítimas, e o resto é a pendência `P-B-O6R-09-ESCRITORES-FORA-DE-SRC` (pré-existente).

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const DISPATCH_REPOSITORY = "src/modules/field-dispatch/field-dispatch-prisma.repository.ts";
// B-LEG-M09-01 — o importador de remoção (migração) grava o despacho E o evento `field_dispatch_created` na MESMA
// transação do import (a OS e o despacho caem juntos). Ele não pode importar este repositório: puxaria
// gateway/cobrança/job para o grafo do acervo (guard `legacy-import-no-external-effect`). Por isso é o único outro
// escritor permitido, e o guard exige o PAR atômico (despacho + evento no mesmo arquivo).
const LEGACY_IMPORT_DISPATCH_WRITER = "src/modules/legacy-import/legacy-import-prisma.repository.ts";
// P01: a evolução da OS grava o despacho e a timeline no mesmo tx da OS.
const WORK_ORDER_DISPATCH_WRITER = "src/modules/work-orders/work-order-prisma.repository.ts";

// Medido por `grep -rn "new PrismaWorkOrderRepository(" src` em origin/main 07898adf (fatia 0 do bloco), mais o escopo de
// escrita da fatia 6 (`work-order-scope.ts`: a OS criada dentro da transação da aprovação do orçamento).
const WORK_ORDER_REPOSITORY_FACTORIES: readonly string[] = [
  // A triagem moveu o aceite para a unidade transacional, sem adicionar fábrica.
  "src/modules/authority/authority-removal-unit.ts",
  "src/modules/work-orders/work-order-prisma.repository.ts",
  "src/modules/work-orders/work-order-scope.ts",
];

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...sourceFiles(full));
    else if (entry.endsWith(".ts")) files.push(full);
  }
  return files;
}

function filesMatching(pattern: RegExp): string[] {
  return sourceFiles(SRC)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(ROOT, file).split(path.sep).join("/"))
    .sort();
}

test("[R2-10 · i] new PrismaFieldDispatchRepository( só no repositório Prisma do despacho", () => {
  assert.deepEqual(filesMatching(/new\s+PrismaFieldDispatchRepository\s*\(/), [DISPATCH_REPOSITORY]);
});

test("[R2-10 · ii] escrita pelos delegates fieldDispatch/fieldDispatchEvent só nos três escritores do par atômico", () => {
  const writer = /\bfieldDispatch(Event)?\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\b/;
  assert.deepEqual(filesMatching(writer), [DISPATCH_REPOSITORY, LEGACY_IMPORT_DISPATCH_WRITER, WORK_ORDER_DISPATCH_WRITER]);
  // O importador só é permitido enquanto gravar o par (despacho + `field_dispatch_created`) — despacho sem evento volta
  // a reprovar, que é a propriedade que o guard (ii) protege.
  const importText = readFileSync(path.join(ROOT, LEGACY_IMPORT_DISPATCH_WRITER), "utf8");
  assert.match(importText, /\btx\.fieldDispatch\.create\(/);
  assert.match(importText, /\btx\.fieldDispatchEvent\.create\(/);
  assert.match(importText, /event_type:\s*"field_dispatch_created"/);
  const workOrderText = readFileSync(path.join(ROOT, WORK_ORDER_DISPATCH_WRITER), "utf8");
  const bridge = workOrderText.slice(workOrderText.indexOf("async function syncDispatchStageInTx("), workOrderText.indexOf("export async function deriveTowKmOnCompletion("));
  assert.match(bridge, /await tx\.fieldDispatch\.updateMany\(/);
  assert.match(bridge, /await tx\.fieldDispatchEvent\.create\(/);
  assert.match(bridge, /event_type:\s*"field_dispatch_status_changed"/);
  assert.doesNotMatch(bridge, /\$transaction|new PrismaClient/);
});

test("P01-C1-N1 · toda escrita do despacho no writer da OS tem evento no mesmo bloco", async () => {
  const ts = await import("typescript");
  const text = readFileSync(path.join(ROOT, WORK_ORDER_DISPATCH_WRITER), "utf8");
  const source = ts.createSourceFile(WORK_ORDER_DISPATCH_WRITER, text, ts.ScriptTarget.Latest, true);
  const writes = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany"]);
  const blocks = new Map<import("typescript").Node, { dispatch: number; event: number }>();
  const name = (node: import("typescript").Node): string | undefined => {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
    return undefined;
  };
  const visit = (node: import("typescript").Node): void => {
    if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))) {
      const delegate = name(node.expression.expression);
      if (writes.has(name(node.expression) ?? "") && (delegate === "fieldDispatch" || delegate === "fieldDispatchEvent")) {
        let block: import("typescript").Node = node;
        while (block.parent && !ts.isBlock(block)) block = block.parent;
        const group = blocks.get(block) ?? { dispatch: 0, event: 0 };
        if (delegate === "fieldDispatch") group.dispatch++; else group.event++;
        blocks.set(block, group);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(blocks.size > 0, "o writer deve conter o par despacho/evento");
  for (const [block, group] of blocks) {
    const line = source.getLineAndCharacterOfPosition(block.getStart(source)).line + 1;
    assert.equal(group.dispatch, group.event, `${WORK_ORDER_DISPATCH_WRITER}:${line}: escrita avulsa sem par despacho/evento`);
  }
});

test("[R2-10 · iii] nenhum SQL cru de src/** escreve em field_dispatches/field_dispatch_events", () => {
  const rawWriter = /\b(insert\s+into|update|delete\s+from)\s+"?(public"?\.)?"?field_dispatch(es|_events)\b/i;
  assert.deepEqual(filesMatching(rawWriter), []);
});

test("[R2-10 · iv] new PrismaWorkOrderRepository( só nas fábricas congeladas", () => {
  assert.deepEqual(filesMatching(/new\s+PrismaWorkOrderRepository\s*\(/), [...WORK_ORDER_REPOSITORY_FACTORIES].sort());
});

// EM1-04 (emenda 1.1) — um erro ENGOLIDO dentro da transação da aprovação faz o Postgres desfazer tudo no COMMIT e a
// `$transaction` resolver: o serviço responderia 200 com o id de uma OS desfeita. O corpo de `approveWithWorkOrder` no
// repositório Prisma (Rls) não tem `.catch(`. O corpo é delimitado por parse de chaves, a partir da assinatura.
test("[EM1-04 · v] o corpo de approveWithWorkOrder no repositório Prisma do orçamento não engole erro (.catch( = 0)", () => {
  const text = readFileSync(path.join(ROOT, "src/modules/service-quotes/service-quote-prisma.repository.ts"), "utf8").replace(/\r\n/g, "\n");
  const signature = text.indexOf("  approveWithWorkOrder(\n    input: ApproveWithWorkOrderInput,");
  assert.ok(signature >= 0, "a assinatura de approveWithWorkOrder (Rls) não foi achada");
  const open = text.indexOf("{", text.indexOf("): Promise<ServiceQuoteApprovalResult>", signature));
  let depth = 0;
  let end = open;
  for (; end < text.length; end += 1) {
    if (text[end] === "{") depth += 1;
    if (text[end] === "}") depth -= 1;
    if (depth === 0) break;
  }
  const body = text.slice(open, end + 1);
  assert.ok(body.includes("linkCreatedWorkOrder("), "o corpo delimitado não é o da aprovação");
  assert.equal(body.split(".catch(").length - 1, 0, "approveWithWorkOrder engole erro dentro da transação");
});

// PRE537-02 (pré-revisão do #537) — o motivo da chave L2 de `work-order-scope.ts` no ratchet T13 (e a
// `docs/revisoes/SAN3/B-O6R-09-DECISAO-T13.md`) se apoia em "só há UM criador de `{ kind: "prisma", tx }` em src/**, e ele
// está no callback de `withTenantRls` da aprovação do orçamento". O gerador do T13 só vê a instanciação dentro de
// `work-order-scope.ts`: um 2º criador, a partir de uma `$transaction` crua, passaria sem chave nova. Esta guarda é o CENSO
// pelo verificador de tipos do TypeScript (não por texto): todo literal de objeto de src/** com as propriedades `kind` e
// `tx` cujo `kind` tem o tipo literal "prisma" (ou o inicializador literal "prisma") é um criador. Tem de haver exatamente 1,
// dentro do callback de `withTenantRls` em `RlsPrismaServiceQuoteRepository.approveWithWorkOrder`. E `workOrderRepositoryForScope`
// só é chamado em `service-quote.service.ts`.
// ALCANCE DECLARADO: o censo enxerga a criação por literal de objeto (com ou sem `as const`, com abreviação `{ kind, tx }`
// quando o tipo de `kind` é o literal); não enxerga um escopo montado por `Object.assign`/spread de outro objeto.
test("[PRE537-02 · vi] o único criador de { kind: \"prisma\", tx } em src/** é o callback de withTenantRls da aprovação do orçamento", async () => {
  const ts = (await import("typescript")).default;
  const configPath = path.join(ROOT, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true });
  const checker = program.getTypeChecker();
  const creators: string[] = [];
  const callers = new Set<string>();
  const rel = (fileName: string) => path.relative(ROOT, fileName).split(path.sep).join("/");

  const isPrismaKind = (node: import("typescript").ObjectLiteralExpression): boolean => {
    const kind = node.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === "kind");
    const tx = node.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === "tx");
    if (!kind || !tx) return false;
    if (ts.isPropertyAssignment(kind)) {
      let init: import("typescript").Expression = kind.initializer;
      while (ts.isAsExpression(init) || ts.isParenthesizedExpression(init) || ts.isSatisfiesExpression(init)) init = init.expression;
      if (ts.isStringLiteralLike(init) && init.text === "prisma") return true;
    }
    const type = checker.getTypeAtLocation(kind);
    return type.isStringLiteral() && type.value === "prisma";
  };

  const enclosing = (node: import("typescript").Node) => {
    let method: string | undefined;
    let klass: string | undefined;
    const calls: string[] = [];
    for (let cur: import("typescript").Node | undefined = node.parent; cur; cur = cur.parent) {
      if (ts.isCallExpression(cur) && ts.isIdentifier(cur.expression)) calls.push(cur.expression.text);
      if (!method && ts.isMethodDeclaration(cur) && cur.name && ts.isIdentifier(cur.name)) method = cur.name.text;
      if (!klass && ts.isClassDeclaration(cur) && cur.name) klass = cur.name.text;
    }
    return `${klass ?? "-"}.${method ?? "-"} dentro de ${calls.join(" < ") || "-"}`;
  };

  for (const sourceFile of program.getSourceFiles()) {
    if (sourceFile.isDeclarationFile || !rel(sourceFile.fileName).startsWith("src/")) continue;
    const visit = (node: import("typescript").Node): void => {
      if (ts.isObjectLiteralExpression(node) && isPrismaKind(node)) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        creators.push(`${rel(sourceFile.fileName)}:${line + 1} ${enclosing(node)}`);
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "workOrderRepositoryForScope") {
        callers.add(rel(sourceFile.fileName));
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  assert.equal(creators.length, 1, `criadores de { kind: "prisma", tx } em src/**: ${JSON.stringify(creators)}`);
  assert.match(
    creators[0]!,
    /^src\/modules\/service-quotes\/service-quote-prisma\.repository\.ts:\d+ RlsPrismaServiceQuoteRepository\.approveWithWorkOrder dentro de createWorkOrder < withTenantRls$/,
    `o criador não está no lugar conhecido: ${creators[0]}`,
  );
  const textoRepositorio = readFileSync(path.join(ROOT, "src/modules/service-quotes/service-quote-prisma.repository.ts"), "utf8");
  assert.match(
    textoRepositorio,
    /return withTenantRls\(this\.prismaClient, input\.tenantId, async \(tx\) => \{[\s\S]{0,400}createWorkOrder\(\{ kind: "prisma", tx \}\)/,
    "o criador não está dentro do callback de withTenantRls da aprovação",
  );
  assert.deepEqual([...callers].sort(), ["src/modules/service-quotes/service-quote.service.ts"], "workOrderRepositoryForScope ganhou outro chamador");
});

// B-O6R-09 · Emenda 4 (§E4.2.2 item 6; guarda (vii)) — `workOrderAssignRepositoryForTx` prende o repositório de OS ao `tx`
// que recebe, e o cast de `PrismaFieldDispatchRepository.txScope` só é seguro porque ele só roda preso ao `tx` da mãe do
// despacho. Um 2º chamador, com um `tx` qualquer (ou com o cliente raiz), gravaria a OS fora da transação do despacho.
// O censo é por PARSE (AST do TypeScript), em todo `.ts` de src/**: a função tem exatamente 1 declaração, em
// `work-order-scope.ts`, exatamente 1 chamada, dentro do método `txScope` da classe `PrismaFieldDispatchRepository` em
// `field-dispatch-prisma.repository.ts`, e nenhuma outra referência ao nome fora de import/export (passá-la como valor
// também conta). ALCANCE DECLARADO: o nome literal; um apelido criado por `import { … as outro }` aparece como referência
// no import e fica de fora — por isso todo import com apelido do nome também reprova.
test("[E4 · vii] workOrderAssignRepositoryForTx( em src/** só na definição (work-order-scope.ts) e em field-dispatch-prisma.repository.ts, dentro de PrismaFieldDispatchRepository.txScope", async () => {
  const ts = (await import("typescript")).default;
  const NOME = "workOrderAssignRepositoryForTx";
  const declaracoes: string[] = [];
  const chamadas: string[] = [];
  const outras: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    if (!text.includes(NOME)) continue;
    const rel = path.relative(ROOT, file).split(path.sep).join("/");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const onde = (node: import("typescript").Node) => {
      let method: string | undefined;
      let klass: string | undefined;
      for (let cur: import("typescript").Node | undefined = node.parent; cur; cur = cur.parent) {
        if (!method && ts.isMethodDeclaration(cur) && cur.name && ts.isIdentifier(cur.name)) method = cur.name.text;
        if (!klass && ts.isClassDeclaration(cur) && cur.name) klass = cur.name.text;
      }
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      return `${rel}:${line + 1} ${klass ?? "-"}.${method ?? "-"}`;
    };
    const visit = (node: import("typescript").Node): void => {
      if (ts.isIdentifier(node) && node.text === NOME) {
        const parent = node.parent;
        if (ts.isFunctionDeclaration(parent) && parent.name === node) declaracoes.push(onde(node));
        else if (ts.isCallExpression(parent) && parent.expression === node) chamadas.push(onde(node));
        else if (ts.isImportSpecifier(parent) && !parent.propertyName && parent.name === node) {
          // import { workOrderAssignRepositoryForTx } — sem apelido: permitido.
        } else outras.push(`${onde(node)} (${ts.SyntaxKind[parent.kind]})`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(
    declaracoes.map((d) => d.replace(/:\d+ /, " ")),
    ["src/modules/work-orders/work-order-scope.ts -.-"],
    `declarações de ${NOME}: ${JSON.stringify(declaracoes)}`,
  );
  assert.deepEqual(
    chamadas.map((c) => c.replace(/:\d+ /, " ")),
    ["src/modules/field-dispatch/field-dispatch-prisma.repository.ts PrismaFieldDispatchRepository.txScope"],
    `chamadas de ${NOME}: ${JSON.stringify(chamadas)}`,
  );
  assert.deepEqual(outras, [], `outras referências a ${NOME}: ${JSON.stringify(outras)}`);
});
