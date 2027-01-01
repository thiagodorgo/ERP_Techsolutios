import { posix as path } from "node:path";

import ts from "typescript";

const HTTP_HELPERS = new Set(["apiRequest", "apiData", "apiFormDataRequest", "apiBlobRequest"]);
const DYNAMIC = "\u0001";

type Entry = { readonly file: string; readonly exportName?: string; readonly routePath?: string };
type Location = { readonly file: string; readonly line: number };
type Call = Location & { readonly method: string; readonly path: string };
type Unresolved = Location & {
  readonly callee: string;
  readonly expression: string;
  readonly reason: "dynamic-path" | "dynamic-method";
};

type Bindings = ReadonlyMap<ts.ParameterDeclaration, Argument>;
type Argument = { readonly expression: ts.Expression; readonly bindings: Bindings };
type Dependency = { readonly node: ts.Node; readonly bindings: Bindings };

const EMPTY_BINDINGS: Bindings = new Map();
const virtualName = (file: string) => path.resolve("/", file.replaceAll("\\", "/"));

function createProgram(files: Readonly<Record<string, string>>) {
  const sources = new Map(Object.entries(files).map(([name, content]) => [
    virtualName(name),
    ts.createSourceFile(virtualName(name), content, ts.ScriptTarget.Latest, true),
  ]));
  const directories = new Set(["/"]);
  for (const file of sources.keys()) {
    for (let dir = path.dirname(file); !directories.has(dir); dir = path.dirname(dir)) {
      directories.add(dir);
    }
  }
  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    noLib: true,
    types: [],
  };
  const host: ts.CompilerHost = {
    getSourceFile: (file) => sources.get(file),
    getDefaultLibFileName: () => "",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: virtualName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (file) => sources.has(file),
    readFile: (file) => sources.get(file)?.text,
    directoryExists: (dir) => directories.has(dir),
  };

  return ts.createProgram([...sources.keys()], options, host);
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)
    || ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression)
    || ts.isExpressionWithTypeArguments(expression)) {
    expression = expression.expression;
  }
  return expression;
}

function functionBody(node: ts.Node | undefined): ts.FunctionLikeDeclaration | undefined {
  if (node && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node) || ts.isMethodDeclaration(node))) {
    return node.body ? node : undefined;
  }
  if (node && ts.isExportAssignment(node)) return functionBody(unwrap(node.expression));
  if (node && (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer) {
    const initializer = unwrap(node.initializer);
    if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) return initializer;
  }
  return undefined;
}

function operationPath(value: string) {
  const pathname = value.split("?", 1)[0];
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return undefined;
  const segments = pathname.split("/");
  if (segments.some((segment) => segment.includes(DYNAMIC) && segment !== DYNAMIC)) return undefined;
  const normalized = segments.map((segment) => segment === DYNAMIC ? ":p" : segment).join("/");
  return normalized === "/api/v1" || normalized.startsWith("/api/v1/") ? normalized : "/api/v1" + normalized;
}

/** Collect the HTTP calls reachable from one page and, when supplied, its shared top bar. */
export function collectWebCalls({ files, page, topBar, httpClient = "src/services/api/client.ts", program: providedProgram }: {
  readonly files: Readonly<Record<string, string>>;
  readonly page: Entry;
  readonly topBar?: Entry;
  readonly httpClient?: string;
}): { calls: Call[]; unresolved: Unresolved[] } {
  const program = providedProgram ?? createProgram(files);
  const checker = program.getTypeChecker();
  const displayNames = new Map(Object.keys(files).map((name) => [virtualName(name), name.replaceAll("\\", "/")]));
  const clientName = virtualName(httpClient);
  const paginatedClientName = path.join(path.dirname(clientName), "read-all-api-pages.ts");
  const calls = new Map<string, Call>();
  const unresolved = new Map<string, Unresolved>();
  const active = new Set<ts.Node>();
  const visitedWithoutArguments = new Set<ts.Node>();

  function declarationOfSymbol(symbol: ts.Symbol | undefined) {
    if (!symbol) return undefined;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return target.valueDeclaration ?? target.declarations?.[0];
  }

  function exportedDeclaration(source: ts.SourceFile, name: string) {
    const symbol = checker.getSymbolAtLocation(source);
    return declarationOfSymbol(symbol && checker.getExportsOfModule(symbol).find((item) => item.name === name));
  }

  function declarationAt(node: ts.Node) {
    return declarationOfSymbol(checker.getSymbolAtLocation(node));
  }

  function runtimeDeclaration(expression: ts.Expression): ts.Declaration | undefined {
    const node = unwrap(expression);
    if (ts.isPropertyAccessExpression(node)) {
      const receiver = declarationAt(node.expression);
      // In React.lazy's import(...).then(m => ...), the selected member
      // designates the export even when the virtual program has no Promise types.
      if (receiver && ts.isParameter(receiver) && ts.isArrowFunction(receiver.parent)) {
        const callbackCall = receiver.parent.parent;
        if (ts.isCallExpression(callbackCall) && ts.isPropertyAccessExpression(callbackCall.expression)
          && callbackCall.expression.name.text === "then") {
          const loader = callbackCall.expression.expression;
          if (ts.isCallExpression(loader) && loader.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const imported = loader.arguments[0] && declarationAt(loader.arguments[0]);
            if (imported && ts.isSourceFile(imported)) return exportedDeclaration(imported, node.name.text);
          }
        }
      }
      return declarationAt(node.name);
    }
    return declarationAt(node);
  }

  function bindArguments(fn: NonNullable<ReturnType<typeof functionBody>>, args: readonly ts.Expression[], bindings: Bindings) {
    const mapped = new Map(bindings);
    fn.parameters.forEach((parameter, index) => {
      const expression = args[index] ?? parameter.initializer;
      if (expression) mapped.set(parameter, { expression, bindings: args[index] ? bindings : new Map(mapped) });
    });
    return mapped;
  }

  function argumentValue(node: ts.Expression, bindings: Bindings): Argument | undefined {
    const declaration = runtimeDeclaration(node);
    if (declaration && ts.isParameter(declaration)) return bindings.get(declaration);
    if (declaration && (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration))
      && declaration.initializer) {
      return { expression: declaration.initializer, bindings };
    }
    return undefined;
  }

  function strings(expression: ts.Expression | undefined, bindings: Bindings, stack = new Set<ts.Node>()): string[] {
    if (!expression) return [DYNAMIC];
    const node = unwrap(expression);
    if (stack.has(node)) return [DYNAMIC];
    stack.add(node);
    try {
      const evaluate = (part: ts.Expression | undefined) => strings(part, bindings, stack);
      if (ts.isStringLiteralLike(node)) return [node.text];
      if (ts.isTemplateExpression(node)) {
        return node.templateSpans.reduce(
          (prefixes, span) => prefixes.flatMap((prefix) =>
            evaluate(span.expression).map((suffix) => prefix + suffix + span.literal.text)),
          [node.head.text],
        );
      }
      if (ts.isConditionalExpression(node)) return [...evaluate(node.whenTrue), ...evaluate(node.whenFalse)];
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        return evaluate(node.left).flatMap((left) => evaluate(node.right).map((right) => left + right));
      }
      if (ts.isCallExpression(node)) {
        const fn = functionBody(runtimeDeclaration(node.expression));
        if (!fn?.body) return [DYNAMIC];
        const parameters = bindArguments(fn, node.arguments, bindings);
        if (!ts.isBlock(fn.body)) return strings(fn.body, parameters, stack);
        const returned: string[] = [];
        const readReturns = (child: ts.Node): void => {
          if (ts.isReturnStatement(child)) returned.push(...strings(child.expression, parameters, stack));
          else if (!ts.isFunctionLike(child)) ts.forEachChild(child, readReturns);
        };
        ts.forEachChild(fn.body, readReturns);
        return returned.length ? returned : [DYNAMIC];
      }
      const value = argumentValue(node, bindings);
      return value ? strings(value.expression, value.bindings, stack) : [DYNAMIC];
    } finally {
      stack.delete(node);
    }
  }

  function methodOf(options: Argument | undefined, stack = new Set<ts.Node>()): Argument | undefined {
    if (!options) return undefined;
    const node = unwrap(options.expression);
    if (stack.has(node)) return undefined;
    stack.add(node);
    try {
      if (ts.isObjectLiteralExpression(node)) {
        let method: Argument | undefined;
        for (const property of node.properties) {
          if (ts.isPropertyAssignment(property) && property.name.getText().replace(/^['"]|['"]$/g, "") === "method") {
            method = { expression: property.initializer, bindings: options.bindings };
          } else if (ts.isShorthandPropertyAssignment(property) && property.name.text === "method") {
            const value = declarationOfSymbol(checker.getShorthandAssignmentValueSymbol(property));
            method = (value && ts.isVariableDeclaration(value) && value.initializer)
              ? { expression: value.initializer, bindings: options.bindings }
              : { expression: property.name, bindings: options.bindings };
          } else if (ts.isSpreadAssignment(property)) {
            method = methodOf({ expression: property.expression, bindings: options.bindings }, stack) ?? method;
          }
        }
        return method;
      }
      return methodOf(argumentValue(node, options.bindings), stack);
    } finally {
      stack.delete(node);
    }
  }

  function record(call: ts.CallExpression, bindings: Bindings) {
    const source = call.getSourceFile();
    const start = call.getStart();
    const file = displayNames.get(source.fileName) ?? source.fileName;
    const location = { file, line: source.getLineAndCharacterOfPosition(start).line + 1 };
    const callee = call.expression.getText();
    const pathArgument = call.arguments[0];
    const options = call.arguments[1];
    const method = methodOf(options && { expression: options, bindings });
    const methods = method ? strings(method.expression, method.bindings) : ["GET"];
    const paths = strings(pathArgument, bindings).map(operationPath);
    function report(reason: Unresolved["reason"], expression: ts.Expression | undefined) {
      const entry = { ...location, callee, expression: expression?.getText() ?? "", reason };
      unresolved.set(JSON.stringify(entry), entry);
    }
    for (const verb of methods) {
      if (!/^[A-Za-z]+$/.test(verb)) {
        report("dynamic-method", method?.expression);
        continue;
      }
      for (const pathname of paths) {
        if (!pathname) report("dynamic-path", pathArgument);
        else {
          const entry = { ...location, method: verb.toUpperCase(), path: pathname };
          calls.set(JSON.stringify(entry), entry);
        }
      }
    }
  }

  // A reader can be selected inline or assigned to a local alias. Keep both
  // branches reachable, including generic instantiation expressions.
  function callTargets(expression: ts.Expression, bindings: Bindings, stack = new Set<ts.Node>()): ts.Declaration[] {
    const node = unwrap(expression);
    if (stack.has(node)) return [];
    stack.add(node);
    try {
      if (ts.isConditionalExpression(node)) {
        return [...callTargets(node.whenTrue, bindings, stack), ...callTargets(node.whenFalse, bindings, stack)];
      }
      const target = runtimeDeclaration(node);
      if (target && functionBody(target)) return [target];
      const value = argumentValue(node, bindings);
      return value ? callTargets(value.expression, value.bindings, stack) : target ? [target] : [];
    } finally {
      stack.delete(node);
    }
  }

  function visit(node: ts.Node, bindings: Bindings): void {
    if (node.getSourceFile().fileName === clientName || node.getSourceFile().fileName === paginatedClientName || active.has(node)
      || (!bindings.size && visitedWithoutArguments.has(node))) return;
    if (!bindings.size) visitedWithoutArguments.add(node);
    active.add(node);
    try {
      const dependencies: Dependency[] = [];
      function walk(child: ts.Node): void {
        if (ts.isTypeNode(child) || ts.isImportDeclaration(child) || ts.isExportDeclaration(child)) return;
        if (ts.isCallExpression(child)) {
          let handled = false;
          for (const target of callTargets(child.expression, bindings)) {
            const targetName = ts.getNameOfDeclaration(target)?.getText();
            const sourceName = target.getSourceFile().fileName;
            // Pagination only changes the query. Record the original path and
            // options at the caller, with the same strict checks as apiRequest.
            if ((sourceName === clientName && targetName && HTTP_HELPERS.has(targetName))
              || (sourceName === paginatedClientName && targetName === "readAllApiPages")) {
              record(child, bindings);
              handled = true;
            } else {
              const fn = functionBody(target);
              if (fn?.body) {
                dependencies.push({ node: fn.body, bindings: bindArguments(fn, child.arguments, bindings) });
                handled = true;
              }
            }
          }
          if (handled) {
            child.arguments.forEach(walk);
            return;
          }
        }
        if (ts.isIdentifier(child) || ts.isPropertyAccessExpression(child)) {
          const target = runtimeDeclaration(child);
          if (target && (ts.isVariableDeclaration(target) || ts.isFunctionDeclaration(target)
            || ts.isPropertyAssignment(target) || ts.isExportAssignment(target)) && target !== child.parent) {
            dependencies.push({ node: target, bindings: EMPTY_BINDINGS });
          }
          if (ts.isPropertyAccessExpression(child)) {
            if (!target) walk(child.expression);
            return;
          }
        }
        ts.forEachChild(child, walk);
      }
      walk(node);
      for (const dependency of dependencies) {
        visit(dependency.node, dependency.bindings);
      }
    } finally {
      active.delete(node);
    }
  }

  for (const entry of topBar ? [page, topBar] : [page]) {
    const source = program.getSourceFile(virtualName(entry.file));
    let root: ts.Node | undefined = source && (entry.exportName ? exportedDeclaration(source, entry.exportName) : source);
    if (source && entry.routePath) {
      root = undefined;
      function findRoute(node: ts.Node): void {
        if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === "Route") {
          const path = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === "path");
          const element = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === "element");
          if (path?.initializer && ts.isStringLiteral(path.initializer) && path.initializer.text === entry.routePath && element?.initializer) root = element.initializer;
        }
        ts.forEachChild(node, findRoute);
      }
      findRoute(source);
    }
    if (!root) throw new Error("Entrada do coletor ausente: " + entry.file + (entry.exportName ? "#" + entry.exportName : ""));
    visit(root, EMPTY_BINDINGS);
  }

  const compareText = (a: string, b: string) => a < b ? -1 : Number(a > b);
  const byLocation = (a: Location, b: Location) => compareText(a.file, b.file) || a.line - b.line;
  return {
    calls: [...calls.values()].sort((a, b) => byLocation(a, b) || a.method.localeCompare(b.method) || a.path.localeCompare(b.path)),
    unresolved: [...unresolved.values()].sort((a, b) => byLocation(a, b) || a.callee.localeCompare(b.callee)
      || a.expression.localeCompare(b.expression) || a.reason.localeCompare(b.reason)),
  };
}

/** Reuse the same immutable source program when collecting multiple real routes. */
export function collectWebCallsForEntries(
  files: Readonly<Record<string, string>>,
  entries: readonly Entry[],
  httpClient = "src/services/api/client.ts",
  topBarForEntry?: (entry: Entry) => Entry | undefined,
) {
  const program = createProgram(files);
  return entries.map((page) => ({ page, ...collectWebCalls({ files, page, topBar: topBarForEntry?.(page), httpClient, program }) }));
}
