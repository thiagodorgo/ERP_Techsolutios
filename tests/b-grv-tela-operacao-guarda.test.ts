import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import ts from "typescript";
import { SCREEN_ACCESS_CATALOG, screensForOperation } from "../src/modules/navigation/screen-access.registry.js";
import { collectWebCalls } from "./helpers/web-calls.js";
import { screenOperationPairErrors } from "./helpers/screen-operation-pairs.js";

// Pendente: enumerar todas as rotas do App, resolver moldes, congelar chamadas
// não resolvidas e justificar individualmente cada exceção antes de ativar a guarda.
const root = process.cwd();
const files: Record<string, string> = {};
function collectSources(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = join(dir, entry.name);
    if (entry.isDirectory()) collectSources(name);
    else if (/\.[cm]?tsx?$/.test(entry.name)) files[relative(root, name).replaceAll("\\", "/")] = readFileSync(name, "utf8");
  }
}
collectSources(join(root, "frontend/src"));


type AppRoute = { path: string; components: string[] };
function appRoutes(source: string): AppRoute[] {
  const file = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const routes: AppRoute[] = [];
  function visit(node: ts.Node): void {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(file) === "Route") {
      const path = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === "path");
      const element = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === "element");
      if (path?.initializer && ts.isStringLiteral(path.initializer) && element?.initializer) {
        const components: string[] = [];
        function scan(child: ts.Node): void {
          if (ts.isJsxSelfClosingElement(child) || ts.isJsxOpeningElement(child)) components.push(child.tagName.getText(file));
          ts.forEachChild(child, scan);
        }
        scan(element.initializer);
        routes.push({ path: path.initializer.text, components });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return routes;
}

test("rota real do dossiê identifica componente e tela do catálogo", () => {
  const routes = appRoutes(files["frontend/src/App.tsx"]);
  const route = routes.find((item) => item.path === "/patios/processos/:processId");
  assert.ok(route?.components.includes("ProcessoDossiePage"));
  assert.equal(SCREEN_ACCESS_CATALOG.find((screen) => screen.path === route.path)?.id, "patios.processDetail");
});
test("M-05: chamada real de vistoria acusa retirada do vínculo do dossiê", () => {
  const result = collectWebCalls({
    files,
    page: { file: "frontend/src/modules/patios/processes/pages/ProcessoDossiePage.tsx", exportName: "ProcessoDossiePage" },
    httpClient: "frontend/src/services/api/client.ts",
  });
  const found = result.calls.find((call) => call.method === "GET" && call.path === "/api/v1/impound-processes/:p/inspection" && call.file === "frontend/src/modules/patios/processes/processes.service.ts");
  assert.ok(found, "coletor deve encontrar a vistoria no serviço real");
  const call = { screenId: "patios.processDetail", method: found.method, routeTemplate: "/api/v1/impound-processes/:processId/inspection", sourceFile: found.file };
  assert.deepEqual(screenOperationPairErrors([call], []), []);
  assert.deepEqual(screenOperationPairErrors([call], [], (method, route) => screensForOperation(method, route, { routeTemplate: true }).filter((screen) => screen.id !== call.screenId)), [
    `Ligação de tela ausente: ${call.screenId} · ${call.method} ${call.routeTemplate} · ${call.sourceFile}`,
  ]);
});
