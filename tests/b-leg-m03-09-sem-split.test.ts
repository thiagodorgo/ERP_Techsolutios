import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { createImpoundSettlementAdapter } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SPLIT_MEMBERS = new Set(["createSplitCharge", "getSplitStatus", "transferBetweenRecipients", "getTransferStatus", "refundSplit", "getRefundStatus"]);
const ESCAPE_CHAMADA_CALCULADA: Readonly<Record<string, number>> = {
  "src/modules/parties/party-personal-read-log.ts": 1,
};

type SplitForm = "F1" | "F2" | "F3" | "F4" | "F5" | "F6";
type SplitReach = { readonly arquivo: string; readonly linha: number; readonly forma: SplitForm; readonly trecho: string };
type Analysis = {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly fileNames: ReadonlySet<string>;
  readonly ms: number;
};

const posix = (value: string) => value.replaceAll("\\", "/");
const relative = (value: string) => posix(path.relative(ROOT, value));

function readConfig() {
  const config = ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile);
  assert.equal(config.error, undefined, "tsconfig.json deve ser legivel");
  return ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
}

let realAnalysisMemo: Analysis | undefined;
function realAnalysis(): Analysis {
  if (realAnalysisMemo) return realAnalysisMemo;
  const startedAt = Date.now();
  const parsed = readConfig();
  const rootNames = parsed.fileNames.filter((name) => posix(name).startsWith(`${posix(path.join(ROOT, "src"))}/`) && name.endsWith(".ts"));
  const program = ts.createProgram({ rootNames, options: { ...parsed.options, noEmit: true, rootDir: undefined } });
  realAnalysisMemo = {
    program,
    checker: program.getTypeChecker(),
    fileNames: new Set(rootNames.map(posix)),
    ms: Date.now() - startedAt,
  };
  return realAnalysisMemo;
}

function fixtureAnalysis(files: Readonly<Record<string, string>>): Analysis {
  const startedAt = Date.now();
  const parsed = readConfig();
  const options = { ...parsed.options, noEmit: true, rootDir: undefined };
  const host = ts.createCompilerHost(options, true);
  const virtual = new Map(Object.entries(files).map(([name, text]) => [posix(path.join(ROOT, name)), text]));
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const text = virtual.get(posix(fileName));
    return text === undefined
      ? originalGetSourceFile(fileName, languageVersion, onError, shouldCreate)
      : ts.createSourceFile(fileName, text, languageVersion, true);
  };
  host.fileExists = (fileName) => virtual.has(posix(fileName)) || originalFileExists(fileName);
  host.readFile = (fileName) => virtual.get(posix(fileName)) ?? originalReadFile(fileName);
  const program = ts.createProgram({ rootNames: [...virtual.keys()], options, host });
  return { program, checker: program.getTypeChecker(), fileNames: new Set(virtual.keys()), ms: Date.now() - startedAt };
}

function typeParts(type: ts.Type): readonly ts.Type[] {
  return type.isUnionOrIntersection() ? type.types.flatMap(typeParts) : [type];
}

function isAnyUnknownOrError(type: ts.Type): boolean {
  return typeParts(type).some((part) => {
    if ((part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
    return (part as ts.Type & { intrinsicName?: string }).intrinsicName === "error";
  });
}

function isCallableOrFailClosed(type: ts.Type, checker: ts.TypeChecker): boolean {
  return isAnyUnknownOrError(type) || typeParts(type).some((part) => checker.getSignaturesOfType(part, ts.SignatureKind.Call).length > 0);
}

function literalNames(type: ts.Type, checker: ts.TypeChecker): ReadonlySet<string> {
  const constrained = (type.flags & ts.TypeFlags.TypeParameter) !== 0 ? checker.getBaseConstraintOfType(type) ?? type : type;
  return new Set(typeParts(constrained).filter((part): part is ts.StringLiteralType => part.isStringLiteral()).map((part) => part.value));
}

function propertyName(node: ts.PropertyName | undefined, checker: ts.TypeChecker): string | undefined {
  if (!node) return undefined;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isComputedPropertyName(node)) {
    return [...literalNames(checker.getTypeAtLocation(node.expression), checker)].find((name) => SPLIT_MEMBERS.has(name));
  }
  return undefined;
}

function sourceMemberType(node: ts.BindingElement, checker: ts.TypeChecker): ts.Type {
  return checker.getTypeAtLocation(node.name);
}

function hasSplitMember(type: ts.Type, checker: ts.TypeChecker): boolean {
  const apparent = checker.getApparentType(type);
  return [...SPLIT_MEMBERS].some((name) => checker.getPropertyOfType(apparent, name) !== undefined);
}

function findSplitReaches(program: ts.Program, checker: ts.TypeChecker, fileNames?: ReadonlySet<string>): SplitReach[] {
  const reaches: SplitReach[] = [];
  const add = (node: ts.Node, forma: SplitForm) => {
    const source = node.getSourceFile();
    const start = node.getStart(source);
    const { line } = source.getLineAndCharacterOfPosition(start);
    reaches.push({ arquivo: relative(source.fileName), linha: line + 1, forma, trecho: node.getText(source).replace(/\s+/g, " ").slice(0, 120) });
  };

  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || (fileNames && !fileNames.has(posix(source.fileName)))) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && SPLIT_MEMBERS.has(node.name.text)) {
        if (isCallableOrFailClosed(checker.getTypeAtLocation(node), checker)) add(node, "F1");
      } else if (ts.isElementAccessExpression(node) && node.argumentExpression) {
        const argument = node.argumentExpression;
        if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
          if (SPLIT_MEMBERS.has(argument.text) && isCallableOrFailClosed(checker.getTypeAtLocation(node), checker)) add(node, "F2");
        } else {
          const names = literalNames(checker.getTypeAtLocation(argument), checker);
          if ([...names].some((name) => SPLIT_MEMBERS.has(name))) {
            if (isCallableOrFailClosed(checker.getTypeAtLocation(node), checker)) add(node, "F3");
          } else if (hasSplitMember(checker.getTypeAtLocation(node.expression), checker)) {
            if (isCallableOrFailClosed(checker.getTypeAtLocation(node), checker)) add(node, "F4");
          }
        }
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const name = propertyName(node.propertyName ?? (ts.isIdentifier(node.name) ? node.name : undefined), checker);
        if (name && SPLIT_MEMBERS.has(name) && isCallableOrFailClosed(sourceMemberType(node, checker), checker)) add(node, "F5");
      } else if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
        const parent = node.parent;
        const assignmentTarget = ts.isObjectLiteralExpression(parent) && ts.isBinaryExpression(parent.parent) && parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
        const name = propertyName(node.name, checker);
        if (assignmentTarget && name && SPLIT_MEMBERS.has(name) && isCallableOrFailClosed(checker.getTypeAtLocation(node), checker)) add(node, "F5");
      }
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && SPLIT_MEMBERS.has(node.text)) add(node, "F6");
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return reaches;
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current)) current = current.expression;
  return current;
}

function hasStringIndex(type: ts.Type, checker: ts.TypeChecker): boolean {
  return checker.getIndexInfoOfType(checker.getApparentType(type), ts.IndexKind.String) !== undefined;
}

function findCalculatedCalls(analysis: Analysis): Readonly<Record<string, number>> {
  const counts = new Map<string, number>();
  const add = (node: ts.Node) => counts.set(relative(node.getSourceFile().fileName), (counts.get(relative(node.getSourceFile().fileName)) ?? 0) + 1);
  for (const source of analysis.program.getSourceFiles()) {
    if (source.isDeclarationFile || !analysis.fileNames.has(posix(source.fileName))) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = unwrapExpression(node.expression);
        if (ts.isElementAccessExpression(callee) && callee.argumentExpression) {
          const keyNames = literalNames(analysis.checker.getTypeAtLocation(callee.argumentExpression), analysis.checker);
          const receiverType = analysis.checker.getTypeAtLocation(callee.expression);
          if (keyNames.size === 0 && (isAnyUnknownOrError(receiverType) || hasStringIndex(receiverType, analysis.checker))) add(node);
        } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "Reflect" && (callee.name.text === "get" || callee.name.text === "apply")) {
          const nameArgument = node.arguments[1];
          if (nameArgument && literalNames(analysis.checker.getTypeAtLocation(nameArgument), analysis.checker).size === 0) add(node);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)));
}

function formatReach(reach: SplitReach): string {
  return `${reach.arquivo}:${reach.linha} [${reach.forma}] ${reach.trecho}`;
}

const DISPATCHER = "src/modules/payouts/payout-outbox.dispatcher.ts";
const DISPATCHER_FACTORY = "src/modules/payouts/payout-outbox-dispatch-prisma.repository.ts";

function splitOutsideDormantDispatcher(reaches: readonly SplitReach[]) {
  return reaches.filter((reach) => reach.arquivo !== DISPATCHER);
}

function dispatcherBindings(analysis: Analysis): readonly string[] {
  const bindings: string[] = [];
  for (const source of analysis.program.getSourceFiles()) {
    if (!analysis.fileNames.has(posix(source.fileName))) continue;
    const file = relative(source.fileName);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && ["PayoutOutboxDispatcher", "createPrismaPayoutOutboxDispatcher"].includes(node.text)) {
        bindings.push(`${file} [${ts.SyntaxKind[node.parent.kind]}] ${node.text}`);
      }
      if (ts.isStringLiteralLike(node) && /(?:^|[/\\])payout-outbox(?:\.dispatcher|-dispatch-prisma\.repository)(?:\.[cm]?[jt]s)?$/.test(node.text)) {
        bindings.push(`${file} [${ts.SyntaxKind[node.parent.kind]}] ${node.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return bindings.sort();
}

test("nenhum codigo de producao chama operacao de split no MVP", () => {
  const analysis = realAnalysis();
  assert.ok(analysis.fileNames.size >= 1000, `universo TypeScript inesperado: ${analysis.fileNames.size} arquivos`);
  const reaches = findSplitReaches(analysis.program, analysis.checker, analysis.fileNames);
  const escapes = findCalculatedCalls(analysis);
  console.log(`[T-F2B-01] programa: ${analysis.fileNames.size} arquivos, ${analysis.ms} ms`);
  console.log(`[E-CHAMADA-CALCULADA] ${Object.values(escapes).reduce((sum, count) => sum + count, 0)} ocorrencias ${JSON.stringify(escapes)}`);
  assert.deepEqual(escapes, ESCAPE_CHAMADA_CALCULADA, "E-CHAMADA-CALCULADA mudou; o teto literal so pode descer");
  const outside = splitOutsideDormantDispatcher(reaches).map(formatReach);
  assert.deepEqual(outside, [], outside.join("\n"));

  // Só o despachante da fila pode preparar/envia/reconsultar split. A fábrica Prisma
  // contém a única construção, mas não pode ser importada nem chamada no produto.
  assert.deepEqual(dispatcherBindings(analysis), [
    `${DISPATCHER} [ClassDeclaration] PayoutOutboxDispatcher`,
    `${DISPATCHER_FACTORY} [ImportDeclaration] ./payout-outbox.dispatcher.js`,
    `${DISPATCHER_FACTORY} [ImportDeclaration] ./payout-outbox.dispatcher.js`,
    `${DISPATCHER_FACTORY} [ImportSpecifier] PayoutOutboxDispatcher`,
    `${DISPATCHER_FACTORY} [FunctionDeclaration] createPrismaPayoutOutboxDispatcher`,
    `${DISPATCHER_FACTORY} [NewExpression] PayoutOutboxDispatcher`,
  ].sort());
});

test("T-8 · a porta direta de veículos só envia titular, cobrança e margem autorizados", () => {
  const direct = path.join(ROOT, "src/modules/impound-payments/vehicle-direct-charge.service.ts");
  const source = ts.createSourceFile(direct, readFileSync(direct, "utf8"), ts.ScriptTarget.Latest, true);
  const fees: string[] = [];
  const accounts: string[] = [];
  const forbidden: string[] = [];
  const scan = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const key = node.name.getText(source).replace(/^['"]|['"]$/g, "");
      if (key === "application_fee_amount") fees.push(node.initializer.getText(source));
      if (key === "stripeAccount") accounts.push(node.initializer.getText(source));
      if (key === "transfer_data" || key === "transfer_group" || key === "on_behalf_of") forbidden.push(key);
    }
    ts.forEachChild(node, scan);
  };
  scan(source);
  assert.deepEqual(fees, ["attempt.marginCents"]);
  assert.deepEqual(accounts, ["attempt.accountId", "attempt.accountId"]);
  assert.deepEqual(forbidden, []);
});

test("evento pago confirmado sem aplicador fica pendente e nunca aplicado", async () => {
  const input: TrustedImpoundPayment = {
    tenantId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    intentId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    provider: "stripe",
    externalEventId: "evt_09b1",
    paidCents: 10_000,
    providerFeeCents: 100,
  };
  const sameTenant = createImpoundSettlementAdapter({
    resolveReference: async () => ({ intentId: input.intentId, tenantId: input.tenantId }),
  });
  assert.equal(await sameTenant.reconcileTrustedImpoundPayment(input), "pending_reconciliation");
  const otherTenant = createImpoundSettlementAdapter({
    resolveReference: async () => ({ intentId: input.intentId, tenantId: "cccccccc-cccc-cccc-cccc-cccccccccccc" }),
  });
  assert.equal(await otherTenant.reconcileTrustedImpoundPayment(input), "rejected");
});

test("contrato declara conta unica sem split e PAN mascarado por decisao do dono", () => {
  const contract = readFileSync(path.join(ROOT, "API_CONTRACTS.md"), "utf8");
  const clause = "  - **Repasse no MVP — conta Stripe única, sem split (B-LEG-M03-09b).** A cobrança on-line do pátio entra numa única conta Stripe da organização, sem Stripe Connect e sem divisão no provedor. O livro da cobrança sem divisão registra o valor do serviço e a tarifa do provedor, com margem zero. O rateio interno usa o valor do serviço. Receber no Stripe não confirma o repasse. Se uma guia pendente antiga contém margem, a fila comum bloqueia o envio e preserva o livro original. A nova emissão após vencimento usa a regra vigente na data da nova guia.";
  assert.ok(contract.includes(clause), "clausula exata de repasse sem split ausente");
  assert.ok(contract.includes("Decisão do dono (21/12, Q-893-PAN-TEXTO): mascarar e aceitar."));
  assert.ok(!contract.includes("decisão pendente entre *mascarar e aceitar*"));
});

test("detector de split reconhece cada forma e poupa o campo booleano", () => {
  const fixtures: Readonly<Record<string, readonly [string, readonly SplitForm[]]>> = {
    "src/__sentinela__/f1.ts": ["declare const p: { createSplitCharge(i: unknown): unknown } | null; void p?.createSplitCharge({}); export {};", ["F1"]],
    "src/__sentinela__/f2.ts": ["declare const p: { createSplitCharge(i: unknown): unknown } | null; void p?.[\"createSplitCharge\"]({}); export {};", ["F2", "F6"]],
    "src/__sentinela__/f3.ts": ["import type { SplitPaymentProviderPort } from \"../modules/subscription-billing/providers/payment/split-payment-provider.port.js\"; export function g<K extends keyof SplitPaymentProviderPort>(p: SplitPaymentProviderPort, k: K) { return p[k]; } export {};", ["F3"]],
    "src/__sentinela__/f4.ts": ["import type { SplitPaymentProviderPort } from \"../modules/subscription-billing/providers/payment/split-payment-provider.port.js\"; export function g(p: SplitPaymentProviderPort, nome: string) { return (p as unknown as Record<string, unknown> & SplitPaymentProviderPort)[nome]; } export {};", ["F4"]],
    "src/__sentinela__/f5.ts": ["declare const p: { refundSplit(): unknown }; const { refundSplit: r } = p; void r; export {};", ["F5"]],
    "src/__sentinela__/f6.ts": ["declare const p: object; void Reflect.get(p, \"getRefundStatus\"); export {};", ["F6"]],
    "src/__sentinela__/alias.ts": ["declare const p: { getTransferStatus(): unknown }; const f = p.getTransferStatus; void f; export {};", ["F1"]],
    "src/__sentinela__/negativo.ts": ["import type { SplitCapabilities } from \"../modules/subscription-billing/providers/payment/split-payment-provider.port.js\"; declare const c: SplitCapabilities; void c.transferBetweenRecipients; export {};", []],
  };
  for (const [file, [source, expected]] of Object.entries(fixtures)) {
    const analysis = fixtureAnalysis({ [file]: source });
    const found = findSplitReaches(analysis.program, analysis.checker, analysis.fileNames);
    assert.deepEqual(splitOutsideDormantDispatcher(found).map((reach) => reach.forma).sort(),
      [...expected].sort(), `${file}: ${found.map(formatReach).join("\n")}`);
  }
});
