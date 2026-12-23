import ts from "typescript";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1c) — o detector da guarda T-03, por PROPRIEDADE do código, sem lista de telas.
//
// A regra: componente com estado (próprio ou de um filho), desenhado sob a condição de um registro ESCOLHIDO NA TELA
// (`useState` ou parâmetro da busca, inclusive derivado por `.find`/`.get`), que recebe esse mesmo registro, exige `key`
// com esse registro. Sem a chave, trocar A por B mantém montada a janela do A, com o texto do A, e a gravação vai para o B.
//
// AS SEIS FORMAS QUE ELE VÊ
//   1. condição direta: `sel ? <Janela id={sel} /> : null`, `sel && <Janela … />`;
//   2. registro lido de `useSearchParams().get(…)` na própria tela;
//   3. retorno antecipado: `if (!sel) return …; return <Janela id={sel} />`;
//   4. registro por índice: `linhas[indice]`;
//   5. propriedades espalhadas: `<Janela {...sel} />`;
//   6. número em texto montado: `` id={`os-${sel}`} ``.
//
// O QUE ELE NÃO VÊ (quem protege é a moldura, se for rota; o servidor, em organização e liquidação; e a revisão)
//   - painel sempre desenhado, sem condição;
//   - parâmetro da busca lido por função própria;
//   - registro guardado em `useReducer`;
//   - registro que é texto digitado na própria tela;
//   - registro que vem do retorno de um hook;
//   - componente escolhido por variável;
//   - janela desenhada em `.ts`.
//
// FICAM DE FORA DE PROPÓSITO: linha de `.map` (a lista já exige chave) e janela aberta só por sim/não.
export type SourceFile = { readonly path: string; readonly source: string };
export type WindowFinding = {
  readonly path: string;
  readonly line: number;
  readonly component: string;
  /** As propriedades que levam o registro escolhido, como estão escritas. */
  readonly props: readonly string[];
  /** A `key` como está escrita, ou `null`. */
  readonly key: string | null;
  /** A chave contém o registro escolhido. */
  readonly keyed: boolean;
};

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
type Component = { readonly path: string; readonly file: ts.SourceFile; readonly body: FunctionNode };

const isFunctionNode = (node: ts.Node): node is FunctionNode => ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node);
const isTag = (node: ts.Node): node is Tag => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
const isComponentName = (name: string) => /^[A-Z]/.test(name);
const walk = (node: ts.Node, visit: (node: ts.Node) => void): void => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};
function identifiersIn(node: ts.Node): Set<string> {
  const names = new Set<string>();
  walk(node, (item) => void (ts.isIdentifier(item) && names.add(item.text)));
  return names;
}

/** Hooks que não guardam nada do registro: componente que só usa estes não tem o que levar de A para B. */
const STATELESS_HOOKS = new Set(["useMemo", "useCallback", "useId", "useContext", "usePermissions", "useAuth", "useTenantContext", "useNavigate", "useLocation", "useParams", "useScreenAppearance"]);

/** A função de `const X = () => …`, também dentro de `memo(…)` ou `forwardRef(…)`. */
function functionOf(initializer: ts.Expression | undefined): FunctionNode | null {
  let current: ts.Expression | undefined = initializer;
  while (current && ts.isCallExpression(current)) current = current.arguments[0];
  return current && isFunctionNode(current) ? current : null;
}

function collectComponents(files: readonly SourceFile[]): Map<string, Component[]> {
  const components = new Map<string, Component[]>();
  for (const { path, source } of files) {
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    walk(file, (node) => {
      let name = "";
      let body: FunctionNode | null = null;
      if (ts.isFunctionDeclaration(node) && node.name) [name, body] = [node.name.text, node];
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) [name, body] = [node.name.text, functionOf(node.initializer)];
      if (body && isComponentName(name)) components.set(name, [...(components.get(name) ?? []), { path, file, body }]);
    });
  }
  return components;
}

/** Tem estado próprio, ou desenha algum componente que tem. */
function statefulness(components: ReadonlyMap<string, readonly Component[]>): (name: string) => boolean {
  const known = new Map<string, boolean>();
  const stateful = (name: string): boolean => {
    const answer = known.get(name);
    if (answer !== undefined) return answer;
    known.set(name, false); // componente que se desenha a si mesmo não decide sozinho
    const found = (components.get(name) ?? []).some(({ body }) => {
      let own = false;
      const children = new Set<string>();
      walk(body, (node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^use[A-Z]/.test(node.expression.text) && !STATELESS_HOOKS.has(node.expression.text)) own = true;
        if (isTag(node) && ts.isIdentifier(node.tagName) && isComponentName(node.tagName.text)) children.add(node.tagName.text);
      });
      return own || [...children].some(stateful);
    });
    known.set(name, found);
    return found;
  };
  return stateful;
}

/** Os registros que uma expressão carrega: `sel`, `sel.id`, `sel!`, `sel ?? x`, `linhas[indice]`, `` `os-${sel}` ``. */
function recordsIn(expression: ts.Expression): Set<string> {
  if (ts.isIdentifier(expression)) return new Set([expression.text]);
  if (ts.isElementAccessExpression(expression)) return new Set([...recordsIn(expression.expression), ...recordsIn(expression.argumentExpression)]); // POR-INDICE
  if (ts.isPropertyAccessExpression(expression) || ts.isNonNullExpression(expression) || ts.isAsExpression(expression) || ts.isParenthesizedExpression(expression)) return recordsIn(expression.expression);
  if (ts.isBinaryExpression(expression) && ["??", "||"].includes(expression.operatorToken.getText())) return recordsIn(expression.left);
  if (ts.isTemplateExpression(expression)) return new Set(expression.templateSpans.flatMap((span) => [...recordsIn(span.expression)])); // TEXTO-MONTADO
  return new Set();
}

const isBoolean = (call: ts.CallExpression) => {
  const initial = call.arguments[0];
  return call.typeArguments?.[0]?.kind === ts.SyntaxKind.BooleanKeyword || initial?.kind === ts.SyntaxKind.TrueKeyword || initial?.kind === ts.SyntaxKind.FalseKeyword;
};

/** O que a pessoa escolheu nesta tela, e de quais escolhas cada nome deriva. */
function chosenRecords(body: FunctionNode): Map<string, Set<string>> {
  const chosen = new Map<string, Set<string>>();
  const searches = new Set<string>();
  const ownScope = (node: ts.Node) => {
    for (let parent = node.parent; parent && parent !== body; parent = parent.parent) if (isFunctionNode(parent)) return false;
    return true;
  };
  walk(body, (node) => {
    if (!ts.isVariableDeclaration(node) || !node.initializer || !ownScope(node)) return;
    const { initializer } = node;
    const hook = ts.isCallExpression(initializer) ? initializer.expression.getText().replace(/^React\./, "") : "";
    if (ts.isArrayBindingPattern(node.name)) {
      const first = node.name.elements[0];
      if (!first || !ts.isBindingElement(first)) return;
      if (hook === "useState" && !isBoolean(initializer as ts.CallExpression)) chosen.set(first.name.getText(), new Set());
      if (hook === "useSearchParams") searches.add(first.name.getText());
      return;
    }
    if (!ts.isIdentifier(node.name) || hook === "useCallback") return;
    if (hook !== "useMemo" && functionOf(initializer)) return;
    const origins = [...identifiersIn(initializer)].filter((name) => chosen.has(name) || searches.has(name));
    const derives = /\.(find|get)\(/.test(initializer.getText()) || [...recordsIn(initializer)].some((name) => chosen.has(name));
    if (origins.length > 0 && derives) chosen.set(node.name.text, new Set(origins));
  });
  return chosen;
}

/** `if (!sel) return …;`: dali para baixo, tudo é desenhado sob a condição de `sel`. */
function isEarlyReturnGuard(candidate: ts.Statement): candidate is ts.IfStatement {
  if (!ts.isIfStatement(candidate) || candidate.elseStatement) return false;
  const { thenStatement } = candidate;
  return ts.isReturnStatement(thenStatement) || (ts.isBlock(thenStatement) && thenStatement.statements.some(ts.isReturnStatement));
}

/** Os registros escolhidos de que depende este elemento ser desenhado. */
function conditionsOf(tag: Tag, body: FunctionNode, chosen: ReadonlyMap<string, unknown>): Set<string> {
  const conditions = new Set<string>();
  const add = (condition: ts.Node) => {
    for (const name of identifiersIn(condition)) if (chosen.has(name)) conditions.add(name);
  };
  for (let node: ts.Node = tag; node !== body; node = node.parent) {
    const { parent } = node;
    if (ts.isConditionalExpression(parent) && parent.whenTrue === node) add(parent.condition);
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === node) add(parent.left);
    if (!ts.isBlock(parent) || parent.parent !== body) continue;
    for (const statement of parent.statements) {
      if (statement === node) break;
      if (isEarlyReturnGuard(statement)) add((statement as ts.IfStatement).expression);
    }
  }
  return conditions;
}

/** Toda janela aberta por um registro escolhido na tela, com e sem chave. */
export function scanRecordWindows(files: readonly SourceFile[]): readonly WindowFinding[] {
  const components = collectComponents(files);
  const stateful = statefulness(components);
  const findings: WindowFinding[] = [];
  for (const { path, file, body } of [...components.values()].flat()) {
    const chosen = chosenRecords(body);
    if (chosen.size === 0) continue;
    walk(body, (tag) => {
      if (!isTag(tag) || !ts.isIdentifier(tag.tagName) || !isComponentName(tag.tagName.text) || !stateful(tag.tagName.text)) return;
      const conditions = conditionsOf(tag, body, chosen);
      const records = new Set<string>();
      const props: string[] = [];
      let key: ts.JsxAttributeValue | undefined;
      const carries = (expression: ts.Expression, written: string) => {
        const carried = [...recordsIn(expression)].filter((name) => chosen.has(name) && conditions.has(name));
        if (carried.length === 0) return;
        carried.forEach((name) => records.add(name));
        props.push(written);
      };
      for (const attribute of tag.attributes.properties) {
        if (ts.isJsxSpreadAttribute(attribute)) {
          carries(attribute.expression, attribute.getText()); // ESPALHADA
          continue;
        }
        const name = attribute.name.getText();
        if (name === "key") key = attribute.initializer;
        else if (name !== "open" && !/^on[A-Z]/.test(name) && attribute.initializer && ts.isJsxExpression(attribute.initializer) && attribute.initializer.expression) carries(attribute.initializer.expression, `${name}=${attribute.initializer.expression.getText()}`);
      }
      if (props.length === 0) return;
      // A chave vale pelo próprio registro ou pela escolha de que ele deriva (`key={selId}` para `sel = linhas.find(…selId…)`).
      const accepted = new Set([...records, ...[...records].flatMap((name) => [...(chosen.get(name) ?? [])])]);
      findings.push({
        path,
        line: file.getLineAndCharacterOfPosition(tag.getStart()).line + 1,
        component: tag.tagName.text,
        props,
        key: key?.getText() ?? null,
        keyed: key !== undefined && [...identifiersIn(key)].some((name) => accepted.has(name)),
      });
    });
  }
  return findings.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}
