import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1b) — guarda das rotas, por PROPRIEDADE lida do código, sem lista de telas:
//   1. todo ponto que desenha a tela da rota (`<Outlet />`) fica dentro de uma `<RecordBoundary>`;
//   2. toda rota com `:` no endereço é filha de um layout que usa essa moldura.
// Rota com número que nascer depois entra sozinha na conta. Forma que a guarda não sabe ler é falha, nunca passa calada.
const SRC = fileURLToPath(new URL("../src/", import.meta.url));

type File = { readonly name: string; readonly source: string };

const parse = (file: File) => ts.createSourceFile(file.name, file.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const walk = (node: ts.Node, visit: (node: ts.Node) => void): void => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};
type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const isTag = (node: ts.Node): node is Tag => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
const nameOf = (tag: Tag) => tag.tagName.getText();
const attribute = (tag: Tag, name: string) =>
  tag.attributes.properties.find((item): item is ts.JsxAttribute => ts.isJsxAttribute(item) && item.name.getText() === name);

/** Os elementos JSX que envolvem o nó, de dentro para fora. */
function wrappers(node: ts.Node): Tag[] {
  const own = ts.isJsxOpeningElement(node) ? node.parent : node;
  const found: Tag[] = [];
  for (let current = own.parent; current; current = current.parent) if (ts.isJsxElement(current)) found.push(current.openingElement);
  return found;
}

/** `<Outlet>` solto, `useOutlet()` ou `Outlet` importado com outro nome: a tela da rota fora da moldura. */
function scanOutlets(files: readonly File[]) {
  const loose: string[] = [];
  const framed = new Set<string>();
  for (const file of files) {
    const source = parse(file);
    walk(source, (node) => {
      if (ts.isImportSpecifier(node) && ((node.propertyName?.text === "Outlet" && node.name.text !== "Outlet") || (node.propertyName ?? node.name).text === "useOutlet")) loose.push(`${file.name}: ${node.getText()}`);
      if (!isTag(node) || nameOf(node) !== "Outlet") return;
      if (wrappers(node).some((tag) => nameOf(tag) === "RecordBoundary")) framed.add(path.basename(file.name).replace(/\.tsx?$/, ""));
      else loose.push(`${file.name}: <Outlet> solto`);
    });
  }
  return { loose, framed };
}

/** As rotas com `:` no endereço e o layout que as envolve. */
function scanNumberedRoutes(app: File, framed: ReadonlySet<string>) {
  const routes: string[] = [];
  const outside: string[] = [];
  walk(parse(app), (node) => {
    if (!isTag(node) || nameOf(node) !== "Route") return;
    const value = attribute(node, "path")?.initializer;
    if (!value) return;
    if (!ts.isStringLiteral(value)) {
      outside.push(`endereço que a guarda não lê: ${value.getText()}`);
      return;
    }
    if (!value.text.includes(":")) return;
    routes.push(value.text);
    const layouts = wrappers(node).filter((tag) => nameOf(tag) === "Route").map((tag) => attribute(tag, "element")?.initializer?.getText() ?? "");
    if (!layouts.some((element) => framed.has(/^\{\s*<(\w+)/.exec(element)?.[1] ?? ""))) outside.push(value.text);
  });
  return { routes, outside };
}

function sourceFiles(dir: string): File[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [{ name: path.relative(SRC, full).split(path.sep).join("/"), source: fs.readFileSync(full, "utf8") }] : [];
  });
}

test("T-01 toda rota com número fica dentro da moldura do registro", async (t) => {
  await t.test("no sistema", () => {
    const { loose, framed } = scanOutlets(sourceFiles(SRC).filter((file) => file.source.includes("utlet")));
    assert.deepEqual(loose, [], "tela da rota desenhada fora da <RecordBoundary>");
    assert.ok(framed.size > 0, "nenhum layout com a moldura: a guarda não leu nada");
    const { routes, outside } = scanNumberedRoutes({ name: "App.tsx", source: fs.readFileSync(path.join(SRC, "App.tsx"), "utf8") }, framed);
    assert.ok(routes.length > 0, "nenhuma rota com número: a guarda não leu nada");
    assert.deepEqual(outside, [], "rota com número fora de um layout com a moldura");
  });

  await t.test("a própria guarda acusa o defeito e não acusa o certo", () => {
    const layout = (body: string) => [{ name: "L.tsx", source: `export const L = () => <main>${body}</main>;` }];
    assert.equal(scanOutlets(layout("<Outlet />")).loose.length, 1);
    assert.equal(scanOutlets(layout("<RecordBoundary><p /></RecordBoundary><Outlet />")).loose.length, 1, "moldura ao lado não vale");
    assert.equal(scanOutlets([{ name: "L.tsx", source: `import { Outlet as Tela } from "react-router-dom";` }]).loose.length, 1);
    assert.equal(scanOutlets([{ name: "L.tsx", source: `import { useOutlet } from "react-router-dom";` }]).loose.length, 1);
    assert.deepEqual(scanOutlets(layout("<RecordBoundary><Outlet /></RecordBoundary>")).loose, []);
    const app = (body: string) => scanNumberedRoutes({ name: "App.tsx", source: `const a = <Routes>${body}</Routes>;` }, new Set(["L"])).outside;
    assert.deepEqual(app(`<Route path="/x/:id" element={<X />} />`), ["/x/:id"]);
    assert.deepEqual(app(`<Route element={<Outro />}><Route path="/x/:id" element={<X />} /></Route>`), ["/x/:id"]);
    assert.deepEqual(app(`<Route element={<L />}><Route path="/x/:id" element={<X />} /></Route><Route path="/y" element={<Y />} />`), []);
    assert.equal(app("<Route path={`/x/${campo}`} element={<X />} />").length, 1, "endereço montado é acusado");
  });
});
