import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import test, { before } from "node:test";
import { instalarRegistroDeCaminhos, percorrerApp } from "./helpers/route-walk.js";
import ts from "typescript";
import { SCREEN_ACCESS_CATALOG, screensForOperation } from "../src/modules/navigation/screen-access.registry.js";
import { collectWebCallsForEntries } from "./helpers/web-calls.js";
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


type AppRoute = { path: string; components: string[]; layout?: "AppShell" | "PlatformLayout" };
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
        let layout: AppRoute["layout"];
        for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
          if (!ts.isJsxElement(parent) || parent.openingElement.tagName.getText(file) !== "Route") continue;
          const attribute = parent.openingElement.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === "element");
          const element = attribute?.initializer?.getText(file);
          if (element?.includes("<AppShell")) { layout = "AppShell"; break; }
          if (element?.includes("<PlatformLayout")) { layout = "PlatformLayout"; break; }
        }
        routes.push({ path: path.initializer.text, components, layout });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return routes;
}

function catalogRouteEntries(source: string) {
  const screens = new Map(SCREEN_ACCESS_CATALOG.map((screen) => [screen.path, screen]));
  return appRoutes(source).flatMap((route) => {
    const screen = screens.get(route.path);
    return screen ? [{ screenId: screen.id, file: "frontend/src/App.tsx", routePath: route.path, layout: route.layout }] : [];
  });
}
test("rota real do dossiê identifica componente e tela do catálogo", () => {
  const routes = appRoutes(files["frontend/src/App.tsx"]);
  const route = routes.find((item) => item.path === "/patios/processos/:processId");
  assert.ok(route?.components.includes("ProcessoDossiePage"));
  assert.equal(route.layout, "AppShell");
  assert.equal(routes.find((item) => item.path === "/platform/health")?.layout, "PlatformLayout");
  assert.equal(routes.find((item) => item.path === "/login")?.layout, undefined);
  assert.equal(catalogRouteEntries(files["frontend/src/App.tsx"]).find((entry) => entry.routePath === route.path)?.screenId, "patios.processDetail");
});
let serverRoutes: readonly { method: string; path: string }[] = [];
instalarRegistroDeCaminhos();
before(async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const percurso = percorrerApp(createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))));
  assert.deepEqual(percurso.semCaminho, []);
  serverRoutes = percurso.rotas;
});
function resolveCatalogTemplate(method: string, path: string): string | undefined {
  const shape = (value: string) => value.split("/").map((segment) => segment.startsWith(":") ? ":p" : segment).join("/");
  const matches = new Set(serverRoutes.filter((route) => route.method === method && shape(route.path) === shape(path)).map((route) => route.path));
  if (matches.size > 1) throw new Error(`Moldes ambíguos: ${method} ${path}: ${[...matches].join(", ")}`);
  return [...matches][0];
}

test("resolve o molde literal no registro montado do servidor", () => {
  assert.equal(resolveCatalogTemplate("GET", "/api/v1/impound-processes/:p/inspection"), "/api/v1/impound-processes/:processId/inspection");
  assert.equal(resolveCatalogTemplate("GET", "/api/v1/rota-inexistente-para-controle"), undefined);
});
test("M-05: chamada real de vistoria acusa retirada do vínculo do dossiê", () => {
  const entries = catalogRouteEntries(files["frontend/src/App.tsx"]).filter((entry) => ["patios.processDetail", "platform.health"].includes(entry.screenId));
  const results = collectWebCallsForEntries(files, entries, "frontend/src/services/api/client.ts");
  const result = results.find(({ page }) => page.routePath === "/patios/processos/:processId");
  assert.ok(result, "rota do dossiê deve ser coletada");
  const found = result.calls.find((call) => call.method === "GET" && call.path === "/api/v1/impound-processes/:p/inspection" && call.file === "frontend/src/modules/patios/processes/processes.service.ts");
  assert.ok(found, "coletor deve encontrar a vistoria no serviço real");
  const template = resolveCatalogTemplate(found.method, found.path);
  assert.ok(template, "molde da vistoria deve existir no catálogo");
  const call = { screenId: "patios.processDetail", method: found.method, routeTemplate: template, sourceFile: found.file };
  assert.deepEqual(screenOperationPairErrors([call], []), []);
  assert.deepEqual(screenOperationPairErrors([call], [], (method, route) => screensForOperation(method, route, { routeTemplate: true }).filter((screen) => screen.id !== call.screenId)), [
    `Ligação de tela ausente: ${call.screenId} · ${call.method} ${call.routeTemplate} · ${call.sourceFile}`,
  ]);
});




test("coleta compartilhada segue o layout real de cada rota catalogada", () => {
  const entries = catalogRouteEntries(files["frontend/src/App.tsx"])
    .filter((entry) => ["patios.processDetail", "platform.health"].includes(entry.screenId));
  assert.equal(entries.length, 2);
  const results = collectWebCallsForEntries(files, entries, "frontend/src/services/api/client.ts", (entry) =>
    entries.find((item) => item.routePath === entry.routePath)?.layout === "PlatformLayout"
      ? { file: "frontend/src/layouts/PlatformLayout.tsx", exportName: "PlatformLayout" }
      : entries.find((item) => item.routePath === entry.routePath)?.layout === "AppShell" ? { file: "frontend/src/layouts/AppShell.tsx", exportName: "AppShell" } : undefined,
  );
  const patio = results.find(({ page }) => page.routePath === "/patios/processos/:processId");
  assert.ok(patio?.calls.some((call) => call.file.includes("notification.adapter")), "o shell deve contribuir chamadas de notificações");
});

