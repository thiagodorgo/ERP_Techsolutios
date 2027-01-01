// B-GRV-TELA-OPERACAO-PATIO (F2) — guarda permanente T-TOP-05 / CA-05.
// Para CADA rota de frontend/src/App.tsx (componentes reais, imports transitivos e o cabeçalho
// compartilhado derivado dos ancestrais JSX), coleta as chamadas HTTP pelo coletor
// (tests/helpers/web-calls.ts), resolve método e molde literal no registro de rotas MONTADO do
// servidor (tests/helpers/route-walk.ts) e verifica o par tela·operação pelo
// screenOperationPairErrors (tests/helpers/screen-operation-pairs.ts):
//   · operação sem vínculo no registro (livre) → passa;
//   · operação com vínculo → o vínculo tem de incluir a tela da rota;
//   · rota real sem tela no catálogo entra pela chave `rota:<path>` (decisão do orquestrador
//     28/12 12:15, item 1); rota somente <Navigate> e a rota `*` ficam fora, com motivo medido.
// Listas congeladas (fixtures — decisão do orquestrador 28/12 12:15, item 2):
//   · tests/fixtures/tela-operacao-divergencias.json — divergências medidas, par a par
//     (tela, método, molde, arquivo), agrupadas por causa; SÓ PODEM ENCOLHER: entrada nova falha
//     (ligue a operação, crie exceção individual ou remova a chamada) e entrada obsoleta falha
//     (remova da lista).
//   · tests/fixtures/tela-operacao-excecoes.json — exceções individuais com motivo comprovado.
//   · tests/fixtures/tela-operacao-nao-resolvidas.json — lista nominal das chamadas sem resolução
//     (tela, arquivo, expressão e motivo); entrada nova ou obsoleta falha.
// Vermelho-controle (M-05): retirando em memória o vínculo de
// GET /api/v1/impound-processes/:processId/inspection com patios.processDetail, a guarda falha
// dizendo a tela, a operação e o arquivo real (frontend/src/modules/patios/processes/processes.service.ts,
// função getInspection nascida na linha 286). A chamada vem do coletor, como no teste verde.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import test, { before } from "node:test";
import { instalarRegistroDeCaminhos, percorrerApp } from "./helpers/route-walk.js";
import ts from "typescript";
import { SCREEN_ACCESS_CATALOG, SCREEN_ROUTE_ALIASES, screenMatchesPath, screensForOperation } from "../src/modules/navigation/screen-access.registry.js";
import { collectWebCalls, collectWebCallsForEntries } from "./helpers/web-calls.js";
import {
  screenOperationPairErrors,
  type ResolvedScreenOperationCall,
  type ScreenOperationPairException,
} from "./helpers/screen-operation-pairs.js";

const root = process.cwd();
const APP_FILE = "frontend/src/App.tsx";
const CLIENT_FILE = "frontend/src/services/api/client.ts";
const FIXTURE_EXCECOES = "tests/fixtures/tela-operacao-excecoes.json";
const FIXTURE_DIVERGENCIAS = "tests/fixtures/tela-operacao-divergencias.json";
const FIXTURE_NAO_RESOLVIDAS = "tests/fixtures/tela-operacao-nao-resolvidas.json";
const LAYOUT_ENTRIES = {
  AppShell: { file: "frontend/src/layouts/AppShell.tsx", exportName: "AppShell" },
  PlatformLayout: { file: "frontend/src/layouts/PlatformLayout.tsx", exportName: "PlatformLayout" },
} as const;
const CAUSA_OUTRA_TELA = "permissão declarada em outra tela";
const CAUSA_SEM_MOLDE = "molde não resolvido";
const CAUSA_MOLDE_AMBIGUO = "molde ambíguo no registro do servidor";
const PREFIXO_AUSENTE = "Ligação de tela ausente: ";

const files: Record<string, string> = {};
function collectSources(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = join(dir, entry.name);
    if (entry.isDirectory()) collectSources(name);
    else if (/\.[cm]?tsx?$/.test(entry.name)) files[relative(root, name).replaceAll("\\", "/")] = readFileSync(name, "utf8");
  }
}
collectSources(join(root, "frontend/src"));

type AppRoute = { path: string; components: string[]; layout?: "AppShell" | "PlatformLayout"; onlyNavigate: boolean };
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
        routes.push({ path: path.initializer.text, components, layout, onlyNavigate: components.length > 0 && components.every((name) => name === "Navigate") });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return routes;
}

// Censo independente dos tags <Route> do App: prova que o extrator acima não omitiu nenhuma rota
// (tag com path não literal, rota não autofechada com path, wrapper de layout sem path).
function routeTagCensus(source: string): { comPath: string[]; pathNaoLiteral: number; wrappers: string[] } {
  const file = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const census = { comPath: [] as string[], pathNaoLiteral: 0, wrappers: [] as string[] };
  function visit(node: ts.Node): void {
    const isRouteTag = (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(file) === "Route";
    if (isRouteTag) {
      const path = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === "path");
      const element = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === "element");
      if (!path) {
        census.wrappers.push((element?.initializer?.getText(file) ?? "").replace(/\s+/g, " ").slice(0, 60));
      } else if (path.initializer && ts.isStringLiteral(path.initializer)) census.comPath.push(path.initializer.text);
      else census.pathNaoLiteral += 1;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return census;
}

function catalogRouteEntries(source: string) {
  const screens = new Map(SCREEN_ACCESS_CATALOG.map((screen) => [screen.path, screen]));
  return appRoutes(source).flatMap((route) => {
    const screen = screens.get(route.path);
    return screen ? [{ screenId: screen.id, file: APP_FILE, routePath: route.path, layout: route.layout }] : [];
  });
}

type Entrada = { screenId: string; file: string; routePath: string; layout?: "AppShell" | "PlatformLayout"; origem: "catalogo" | "alias" | "forma" | "rota" };
type Exclusao = { path: string; motivo: string };
const pathShape = (value: string) => value.split("/").map((segment) => segment.startsWith(":") ? ":p" : segment).join("/");

function classificarRotas(routes: readonly AppRoute[]): { entradas: Entrada[]; exclusoes: Exclusao[]; ambiguidades: string[] } {
  const porCaminho = new Map(SCREEN_ACCESS_CATALOG.map((screen) => [screen.path, screen.id]));
  const porForma = new Map<string, Set<string>>();
  for (const screen of SCREEN_ACCESS_CATALOG) {
    const forma = pathShape(screen.path);
    porForma.set(forma, (porForma.get(forma) ?? new Set()).add(screen.id));
  }
  const entradas: Entrada[] = [];
  const exclusoes: Exclusao[] = [];
  const ambiguidades: string[] = [];
  for (const route of routes) {
    if (route.path === "*") {
      exclusoes.push({ path: route.path, motivo: "Rota curinga de fallback: redireciona para /login, sem página própria." });
      continue;
    }
    if (route.onlyNavigate) {
      exclusoes.push({ path: route.path, motivo: "Rota de redirecionamento: o elemento é somente <Navigate>, sem página nem chamada próprias." });
      continue;
    }
    const exato = porCaminho.get(route.path);
    if (exato) {
      entradas.push({ screenId: exato, file: APP_FILE, routePath: route.path, layout: route.layout, origem: "catalogo" });
      continue;
    }
    const alias = SCREEN_ACCESS_CATALOG.find((screen) => SCREEN_ROUTE_ALIASES[screen.id]?.includes(route.path));
    if (alias) {
      entradas.push({ screenId: alias.id, file: APP_FILE, routePath: route.path, layout: route.layout, origem: "alias" });
      continue;
    }
    // Mesma rota escrita com outro nome de parâmetro: a forma (:p) casa uma única tela do catálogo.
    // Sem candidata, a rota real entra pela chave `rota:<path>` (decisão do orquestrador 28/12 12:15,
    // item 1) — nada de inventar screenId.
    const candidatas = [...(porForma.get(pathShape(route.path)) ?? [])].sort();
    if (candidatas.length === 1) {
      entradas.push({ screenId: candidatas[0], file: APP_FILE, routePath: route.path, layout: route.layout, origem: "forma" });
    } else if (candidatas.length > 1) {
      ambiguidades.push(`${route.path}: telas candidatas ${candidatas.join(", ")}`);
    } else {
      entradas.push({ screenId: `rota:${route.path}`, file: APP_FILE, routePath: route.path, layout: route.layout, origem: "rota" });
    }
  }
  return { entradas, exclusoes, ambiguidades };
}

// Exclusões esperadas, cada uma com o motivo conferido no código em 28/12 (medido pelo teste de
// cobertura: só sai da lista quem voltar a ser página real, e só entra quem virar redirecionamento).
const EXCLUSOES_ESPERADAS: Readonly<Record<string, string>> = {
  "*": "Rota curinga de fallback (App.tsx:1216): <Navigate to=\"/login\">, sem página própria.",
  "/cadastros/centros-de-custo": "Somente <Navigate to=\"/cadastros/classificacoes-financeiras\"> (App.tsx:515).",
  "/patios": "Somente <Navigate to=\"/patios/patios\"> (App.tsx:623).",
  "/finance/charges": "Somente <Navigate to=\"/finance?aba=rec\"> — Cobranças é a aba 'A receber' (B-SAN3-12b F13).",
  "/finance/invoices": "Somente <Navigate to=\"/finance/documentos-fiscais\"> — rota antiga de Faturas (B-NFSE-TELA F2).",
  "/finance/payments": "Somente <Navigate to=\"/finance?aba=pag\"> — Pagamentos é a aba 'A pagar' (B-SAN3-12b F13).",
};

test("rota real do dossiê identifica componente e tela do catálogo", () => {
  const routes = appRoutes(files[APP_FILE]);
  const route = routes.find((item) => item.path === "/patios/processos/:processId");
  assert.ok(route?.components.includes("ProcessoDossiePage"));
  assert.equal(route.layout, "AppShell");
  assert.equal(routes.find((item) => item.path === "/platform/health")?.layout, "PlatformLayout");
  assert.equal(routes.find((item) => item.path === "/login")?.layout, undefined);
  assert.equal(catalogRouteEntries(files[APP_FILE]).find((entry) => entry.routePath === route.path)?.screenId, "patios.processDetail");
});

test("toda rota do App.tsx está coberta pela guarda ou excluída com motivo medido", () => {
  const source = files[APP_FILE];
  const census = routeTagCensus(source);
  assert.equal(census.pathNaoLiteral, 0, "toda <Route> do App tem path literal");
  const routes = appRoutes(source);
  assert.deepEqual(
    routes.map((route) => route.path).sort(),
    [...census.comPath].sort(),
    "o extrator cobre todos os tags <Route path=...> do App",
  );
  // Os únicos <Route> sem path são os dois wrappers de layout compartilhado (cabeçalho).
  assert.equal(census.wrappers.length, 2, `wrappers de layout medidos: ${JSON.stringify(census.wrappers)}`);
  assert.ok(census.wrappers.some((wrapper) => wrapper.includes("<AppShell")));
  assert.ok(census.wrappers.some((wrapper) => wrapper.includes("<PlatformLayout")));

  const { entradas, exclusoes, ambiguidades } = classificarRotas(routes);
  assert.deepEqual(ambiguidades, [], "rota com mais de uma tela candidata pela forma do caminho");
  assert.deepEqual(
    exclusoes.map((item) => item.path).sort(),
    Object.keys(EXCLUSOES_ESPERADAS).sort(),
    "toda exclusão tem motivo previsto e toda exclusão prevista foi medida",
  );
  for (const exclusao of exclusoes) assert.ok(exclusao.motivo.trim() !== "", `exclusão sem motivo: ${exclusao.path}`);
  assert.equal(entradas.length + exclusoes.length, routes.length, "toda rota está coberta ou excluída");
  // Nenhuma tela do catálogo repetida em duas rotas cobertas por caminhos diferentes.
  const telas = entradas.filter((entrada) => entrada.origem !== "alias").map((entrada) => entrada.screenId);
  assert.equal(new Set(telas).size, telas.length, `telas duplicadas na cobertura: ${telas.filter((tela, index) => telas.indexOf(tela) !== index).join(", ")}`);
  // O catálogo não pode ter dois caminhos iguais (o mapa de associação é por caminho exato).
  const caminhos = SCREEN_ACCESS_CATALOG.map((screen) => screen.path);
  const duplicados = caminhos.filter((caminho, index) => caminhos.indexOf(caminho) !== index);
  assert.deepEqual([...new Set(duplicados)], [], "caminho duplicado no catálogo de telas");
  const aliases = Object.values(SCREEN_ROUTE_ALIASES).flat();
  assert.equal(new Set([...caminhos, ...aliases]).size, caminhos.length + aliases.length);
  assert.deepEqual(entradas.filter((entrada) => entrada.origem === "alias").map((entrada) => entrada.routePath).sort(), aliases.sort());
});

test("Montagem e abertura de vistoria usam as identidades existentes de tela", () => {
  const { entradas } = classificarRotas(appRoutes(files[APP_FILE]));
  const editor = SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "tenant.checklistEditor");
  const runtime = SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "operations.checklistRun");
  assert.ok(editor && runtime);
  assert.equal(entradas.find((entry) => entry.routePath === "/operations/checklists/montagem/:checklistId")?.screenId, editor.id);
  assert.equal(entradas.find((entry) => entry.routePath === "/operations/checklists/vistoria/:runId")?.screenId, runtime.id);
  assert.equal(screenMatchesPath(runtime, "/operations/checklists/vistoria/exemplo"), true);
  assert.equal(screenMatchesPath(runtime, "/operations/checklists/montagem/exemplo"), false);
});

test("Conferência de despesas usa somente as duas operações da tela de origem", () => {
  const file = "frontend/src/modules/fleet/shared/old-expenses-review.service.ts";
  for (const [screenId, source] of [
    ["fleet.fines", "fines"], ["fleet.fuel", "fuel-logs"], ["fleet.maintenance", "maintenance-orders"],
  ]) {
    const pairs = censo.pares.filter((pair) => pair.screenId === screenId && pair.sourceFile === file);
    assert.deepEqual(pairs.map((pair) => `${pair.method} ${pair.routeTemplate}`).sort(), [
      `GET /api/v1/${source}/payable-review`,
      `POST /api/v1/${source}/payable-review`,
    ]);
    assert.ok(!censo.semMolde.some((call) => call.tela === screenId && call.arquivo === file));
  }
});

let serverRoutes: readonly { method: string; path: string }[] = [];
instalarRegistroDeCaminhos();

type ParFixado = { tela: string; metodo: string; molde: string; arquivo: string };
type GrupoDivergencias = { causa: string; motivo: string; pares: ParFixado[] };
type FixtureDivergencias = { regra: string; grupos: GrupoDivergencias[] };
type FixtureExcecoes = { regra: string; excecoes: ScreenOperationPairException[] };
type NaoResolvidaFixada = { tela: string; arquivo: string; expressao: string; motivo: string; linha: number; callee: string };
type FixtureNaoResolvidas = { regra: string; chamadas: NaoResolvidaFixada[] };
type ChamadaSemMolde = { tela: string; metodo: string; caminho: string; arquivo: string; linha: number };
type ChamadaAmbigua = ChamadaSemMolde & { moldes: string[] };
type Censo = {
  entradas: Entrada[];
  pares: ResolvedScreenOperationCall[];
  semMolde: ChamadaSemMolde[];
  ambiguos: ChamadaAmbigua[];
  naoResolvidas: NaoResolvidaFixada[];
  estatisticas: { rotas: number; chamadas: number; layoutAppShell: number; layoutPlatform: number; semLayout: number; porOrigem: Record<string, number> };
};
let censo: Censo;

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

  const routes = appRoutes(files[APP_FILE]);
  const { entradas, exclusoes, ambiguidades } = classificarRotas(routes);
  assert.deepEqual(ambiguidades, [], "ambiguidade de tela na classificação das rotas");
  const resultados = collectWebCallsForEntries(files, entradas, CLIENT_FILE, (entry) => {
    const layout = entradas.find((item) => item.routePath === entry.routePath)?.layout;
    return layout ? LAYOUT_ENTRIES[layout] : undefined;
  });

  const pares = new Map<string, ResolvedScreenOperationCall>();
  const semMolde = new Map<string, ChamadaSemMolde>();
  const ambiguos = new Map<string, ChamadaAmbigua>();
  const naoResolvidas = new Map<string, NaoResolvidaFixada>();
  for (const { page, calls, unresolved } of resultados) {
    const entrada = entradas.find((item) => item.routePath === page.routePath);
    assert.ok(entrada, `entrada da guarda ausente para ${page.routePath}`);
    for (const call of calls) {
      const moldes = moldesDaChamada(call.method, call.path);
      if (moldes.length === 0) {
        // Identidade sem linha: a fixture congela (tela, método, caminho, arquivo); a linha é informação.
        const chave = JSON.stringify([entrada.screenId, call.method, call.path, call.file]);
        const anterior = semMolde.get(chave);
        semMolde.set(chave, { tela: entrada.screenId, metodo: call.method, caminho: call.path, arquivo: call.file, linha: anterior ? Math.min(anterior.linha, call.line) : call.line });
        continue;
      }
      if (moldes.length > 1) {
        const chave = JSON.stringify([entrada.screenId, call.method, call.path, call.file]);
        const anterior = ambiguos.get(chave);
        ambiguos.set(chave, { tela: entrada.screenId, metodo: call.method, caminho: call.path, arquivo: call.file, linha: anterior ? Math.min(anterior.linha, call.line) : call.line, moldes });
        continue;
      }
      const par = { screenId: entrada.screenId, method: call.method, routeTemplate: moldes[0], sourceFile: call.file };
      pares.set(JSON.stringify([par.screenId, par.method, par.routeTemplate, par.sourceFile]), par);
    }
    for (const item of unresolved) {
      const registro = { tela: entrada.screenId, arquivo: item.file, expressao: item.expression, motivo: item.reason, linha: item.line, callee: item.callee };
      naoResolvidas.set(JSON.stringify([registro.tela, registro.arquivo, registro.expressao, registro.motivo]), registro);
    }
  }
  const ordenar = <T>(list: Iterable<T>, comparar: (a: T, b: T) => number) => [...list].sort(comparar);
  censo = {
    entradas,
    pares: ordenar(pares.values(), (a, b) => descreverParFixo(a).localeCompare(descreverParFixo(b))),
    semMolde: ordenar(semMolde.values(), (a, b) => a.tela.localeCompare(b.tela) || a.metodo.localeCompare(b.metodo) || a.caminho.localeCompare(b.caminho) || a.arquivo.localeCompare(b.arquivo)),
    ambiguos: ordenar(ambiguos.values(), (a, b) => a.tela.localeCompare(b.tela) || a.metodo.localeCompare(b.metodo) || a.caminho.localeCompare(b.caminho) || a.arquivo.localeCompare(b.arquivo)),
    naoResolvidas: ordenar(naoResolvidas.values(), (a, b) => a.tela.localeCompare(b.tela) || a.arquivo.localeCompare(b.arquivo) || a.expressao.localeCompare(b.expressao) || a.motivo.localeCompare(b.motivo)),
    estatisticas: {
      rotas: routes.length,
      chamadas: results_count(resultados),
      layoutAppShell: entradas.filter((entrada) => entrada.layout === "AppShell").length,
      layoutPlatform: entradas.filter((entrada) => entrada.layout === "PlatformLayout").length,
      semLayout: entradas.filter((entrada) => !entrada.layout).length,
      porOrigem: {
        catalogo: entradas.filter((entrada) => entrada.origem === "catalogo").length,
        forma: entradas.filter((entrada) => entrada.origem === "forma").length,
        rota: entradas.filter((entrada) => entrada.origem === "rota").length,
        excluidas: exclusoes.length,
      },
    },
  };
});
function results_count(resultados: readonly { calls: unknown[] }[]): number {
  return resultados.reduce((total, resultado) => total + resultado.calls.length, 0);
}

const descreverParFixo = (par: { tela?: string; metodo?: string; molde?: string; arquivo?: string; screenId?: string; method?: string; routeTemplate?: string; sourceFile?: string }) =>
  `${par.tela ?? par.screenId} · ${par.metodo ?? par.method} ${par.molde ?? par.routeTemplate} · ${par.arquivo ?? par.sourceFile}`;
const chaveParFixo = (par: ParFixado) => JSON.stringify([par.tela, par.metodo, par.molde, par.arquivo]);
const compararPares = (a: ParFixado, b: ParFixado) => chaveParFixo(a).localeCompare(chaveParFixo(b));

// Resolve o molde da rota MONTADA no servidor que atende a chamada coletada: segmento literal do
// servidor exige igualdade; parâmetro do servidor aceita qualquer segmento da chamada (literal ou
// `:p` dinâmico), como no casamento real do Express. Chamada com `:p` sobre literal do servidor não
// casa (o coletor não prova o valor em runtime). Havendo molde de forma exata, ele vence o molde
// por parâmetro (casamento mais específico primeiro).
function moldesDaChamada(method: string, callPath: string): string[] {
  const callSegments = callPath.split("/");
  const candidates = serverRoutes.filter((route) => {
    if (route.method !== method) return false;
    const segments = route.path.split("/");
    return segments.length === callSegments.length
      && segments.every((segment, index) => segment.startsWith(":") || segment === callSegments[index]);
  });
  const exact = candidates.filter((route) => pathShape(route.path) === pathShape(callPath));
  return [...new Set((exact.length > 0 ? exact : candidates).map((route) => route.path))];
}

function resolveCatalogTemplate(method: string, path: string): string | undefined {
  const matches = moldesDaChamada(method, path);
  if (matches.length > 1) throw new Error(`Moldes ambíguos: ${method} ${path}: ${matches.join(", ")}`);
  return matches[0];
}

test("resolve o molde literal no registro montado do servidor", () => {
  assert.equal(resolveCatalogTemplate("GET", "/api/v1/impound-processes/:p/inspection"), "/api/v1/impound-processes/:processId/inspection");
  assert.equal(resolveCatalogTemplate("GET", "/api/v1/rota-inexistente-para-controle"), undefined);
});

test("paginação continua reprovando caminho inexistente no registro montado", () => {
  const page = "frontend/src/PaginationControl.ts";
  for (const [path, expected] of [["/vehicles", "/api/v1/vehicles"], ["/rota-inexistente-para-controle", undefined]] as const) {
    const result = collectWebCalls({
      files: { ...files, [page]: `import { readAllApiPages } from './services/api/read-all-api-pages';
export const load = () => readAllApiPages('${path}');` },
      page: { file: page, exportName: "load" }, httpClient: CLIENT_FILE,
    });
    assert.equal(result.unresolved.length, 0);
    assert.equal(result.calls.length, 1, "paginação deve chegar ao resolvedor de rotas");
    assert.equal(resolveCatalogTemplate(result.calls[0].method, result.calls[0].path), expected);
  }
});

const operationScreensPadrao = (method: string, routeTemplate: string) => screensForOperation(method, routeTemplate, { routeTemplate: true });

test("M-05: chamada real de vistoria acusa retirada do vínculo do dossiê", () => {
  const entries = catalogRouteEntries(files[APP_FILE]).filter((entry) => ["patios.processDetail", "platform.health"].includes(entry.screenId));
  const results = collectWebCallsForEntries(files, entries, CLIENT_FILE, (entry) =>
    entries.find((item) => item.routePath === entry.routePath)?.layout === "PlatformLayout"
      ? { file: "frontend/src/layouts/PlatformLayout.tsx", exportName: "PlatformLayout" }
      : entries.find((item) => item.routePath === entry.routePath)?.layout === "AppShell" ? { file: "frontend/src/layouts/AppShell.tsx", exportName: "AppShell" } : undefined,
  );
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
  const entries = catalogRouteEntries(files[APP_FILE])
    .filter((entry) => ["patios.processDetail", "platform.health"].includes(entry.screenId));
  assert.equal(entries.length, 2);
  const results = collectWebCallsForEntries(files, entries, CLIENT_FILE, (entry) =>
    entries.find((item) => item.routePath === entry.routePath)?.layout === "PlatformLayout"
      ? { file: "frontend/src/layouts/PlatformLayout.tsx", exportName: "PlatformLayout" }
      : entries.find((item) => item.routePath === entry.routePath)?.layout === "AppShell" ? { file: "frontend/src/layouts/AppShell.tsx", exportName: "AppShell" } : undefined,
  );
  const patio = results.find(({ page }) => page.routePath === "/patios/processos/:processId");
  assert.ok(patio?.calls.some((call) => call.file.includes("notification.adapter")), "o shell deve contribuir chamadas de notificações");
});

const REGRA_DIVERGENCIAS = "Lista congelada pela decisão do orquestrador de 28/12 12:15 (item 2): as divergências medidas não se consertam neste bloco. A lista SÓ PODE ENCOLHER: entrada nova falha o teste (ligue a operação à tela chamadora no registro, crie exceção individual motivada em tela-operacao-excecoes.json ou remova a chamada) e entrada que sumiu do código falha o teste (remova-a desta fixture). Identidade do par: tela · método molde · arquivo.";
const REGRA_EXCECOES = "Exceção individual de par exige motivo comprovado (decisão do dono ou desenho registrado no produto, com arquivo:linha). Exceção não usada falha o teste; motivo em branco falha o teste.";
const REGRA_NAO_RESOLVIDAS = "Lista nominal das chamadas que o coletor não resolve (plano F2 §3): tela, arquivo, expressão e motivo. Item novo falha o teste (torne o caminho/método literal ou registre a operação) e item que sumiu do código falha (remova-o desta fixture).";
const MOTIVO_OUTRA_TELA = "A operação tem vínculo no registro (relatedEndpoints ou SCREEN_EMBEDDED_OPERATIONS) com outra tela, não com a chamadora; o servidor já a protege (F1: permissão da rota e, para perfil do sistema antigo, uma das telas ligadas). Congelada como dívida pela decisão do orquestrador de 28/12 12:15: a lista só pode encolher.";
const MOTIVO_SEM_MOLDE = "A chamada não casa com nenhuma rota montada no servidor (literal do servidor exige igualdade; parâmetro do servidor aceita literal ou :p da chamada): ponta solta do frontend ou caminho que o coletor não resolveu estaticamente. Congelada como dívida pela decisão do orquestrador de 28/12 12:15: a lista só pode encolher.";
const MOTIVO_MOLDE_AMBIGUO = "Duas ou mais rotas montadas no servidor têm o mesmo método e a mesma forma de segmentos para esta chamada; o molde real é indeterminado. Congelada como dívida pela decisão do orquestrador de 28/12 12:15: a lista só pode encolher.";

function lerFixture<T>(caminho: string): T {
  return JSON.parse(readFileSync(caminho, "utf8")) as T;
}

test("T-TOP-05 guarda: toda chamada de página tem par; vermelho-controle da vistoria no dossiê", () => {
  // Fase 1 — congelamento: sem as fixtures, grava o que foi medido e para para revisão nominal.
  const ausentes = [FIXTURE_EXCECOES, FIXTURE_DIVERGENCIAS, FIXTURE_NAO_RESOLVIDAS].filter((caminho) => !existsSync(caminho));
  if (ausentes.length > 0) {
    if (!existsSync(FIXTURE_EXCECOES)) {
      const fixture: FixtureExcecoes = { regra: REGRA_EXCECOES, excecoes: [] };
      writeFileSync(FIXTURE_EXCECOES, JSON.stringify(fixture, null, 2) + "\n");
    }
    if (!existsSync(FIXTURE_DIVERGENCIAS)) {
      const sinalizados = new Set(
        screenOperationPairErrors(censo.pares, [], operationScreensPadrao)
          .filter((erro) => erro.startsWith(PREFIXO_AUSENTE))
          .map((erro) => erro.slice(PREFIXO_AUSENTE.length)),
      );
      const paresGrupo = censo.pares
        .filter((par) => sinalizados.has(descreverParFixo(par)))
        .map((par) => ({ tela: par.screenId, metodo: par.method, molde: par.routeTemplate, arquivo: par.sourceFile }))
        .sort(compararPares);
      const grupos: GrupoDivergencias[] = [];
      if (paresGrupo.length > 0) grupos.push({ causa: CAUSA_OUTRA_TELA, motivo: MOTIVO_OUTRA_TELA, pares: paresGrupo });
      if (censo.semMolde.length > 0) {
        grupos.push({
          causa: CAUSA_SEM_MOLDE,
          motivo: MOTIVO_SEM_MOLDE,
          pares: censo.semMolde.map((item) => ({ tela: item.tela, metodo: item.metodo, molde: item.caminho, arquivo: item.arquivo })).sort(compararPares),
        });
      }
      if (censo.ambiguos.length > 0) {
        grupos.push({
          causa: CAUSA_MOLDE_AMBIGUO,
          motivo: MOTIVO_MOLDE_AMBIGUO,
          pares: censo.ambiguos.map((item) => ({ tela: item.tela, metodo: item.metodo, molde: item.caminho, arquivo: item.arquivo })).sort(compararPares),
        });
      }
      writeFileSync(FIXTURE_DIVERGENCIAS, JSON.stringify({ regra: REGRA_DIVERGENCIAS, grupos } satisfies FixtureDivergencias, null, 2) + "\n");
      gravarRevisao(sinalizados);
    }
    if (!existsSync(FIXTURE_NAO_RESOLVIDAS)) {
      writeFileSync(FIXTURE_NAO_RESOLVIDAS, JSON.stringify({ regra: REGRA_NAO_RESOLVIDAS, chamadas: censo.naoResolvidas } satisfies FixtureNaoResolvidas, null, 2) + "\n");
    }
    assert.fail(`Fixtures gravadas para revisão nominal (${ausentes.join(", ")}): revise par a par, mova para tela-operacao-excecoes.json o que tiver motivo individual comprovado e rode de novo.`);
  }

  // Fase 2 — guarda: o que está sinalizado hoje tem de caber exatamente nas listas congeladas.
  const fixtureDivergencias = lerFixture<FixtureDivergencias>(FIXTURE_DIVERGENCIAS);
  const fixtureExcecoes = lerFixture<FixtureExcecoes>(FIXTURE_EXCECOES);
  const fixtureNaoResolvidas = lerFixture<FixtureNaoResolvidas>(FIXTURE_NAO_RESOLVIDAS);

  const CAUSAS_CONHECIDAS = [CAUSA_OUTRA_TELA, CAUSA_SEM_MOLDE, CAUSA_MOLDE_AMBIGUO];
  for (const grupo of fixtureDivergencias.grupos) {
    assert.ok(grupo.causa.trim() !== "" && grupo.motivo.trim() !== "", "grupo da lista congelada sem causa ou sem motivo");
    assert.ok(CAUSAS_CONHECIDAS.includes(grupo.causa), `causa desconhecida na lista congelada: ${grupo.causa}`);
  }
  const congelados = fixtureDivergencias.grupos.flatMap((grupo) => grupo.pares);
  const chavesCongeladas = congelados.map(chaveParFixo);
  assert.equal(new Set(chavesCongeladas).size, chavesCongeladas.length, "par duplicado na lista congelada de divergências");
  // Só os pares "permissão declarada em outra tela" competem com os pares verificados pelo
  // screenOperationPairErrors; sem molde e ambíguos têm comparação própria mais abaixo.
  const paresOutraTela = fixtureDivergencias.grupos.filter((grupo) => grupo.causa === CAUSA_OUTRA_TELA).flatMap((grupo) => grupo.pares);
  const motivosPorChave = new Map<string, string>();
  for (const grupo of fixtureDivergencias.grupos.filter((item) => item.causa === CAUSA_OUTRA_TELA)) {
    for (const par of grupo.pares) motivosPorChave.set(chaveParFixo(par), grupo.motivo);
  }

  const erros = screenOperationPairErrors(censo.pares, [], operationScreensPadrao);
  assert.ok(
    erros.every((erro) => erro.startsWith(PREFIXO_AUSENTE)),
    `erro inesperado sem exceções: ${erros.filter((erro) => !erro.startsWith(PREFIXO_AUSENTE)).join(" | ")}`,
  );
  const sinalizados = new Set(erros.map((erro) => erro.slice(PREFIXO_AUSENTE.length)));
  const descricoesExcecoes = new Set(fixtureExcecoes.excecoes.map(descreverParFixo));
  const descricoesCongeladas = new Set(paresOutraTela.map(descreverParFixo));

  const falhas: string[] = [];
  for (const descricao of [...sinalizados].sort()) {
    if (!descricoesCongeladas.has(descricao) && !descricoesExcecoes.has(descricao)) {
      falhas.push(`ENTRADA NOVA de par sem vínculo — ligue a operação à tela no registro, crie exceção individual motivada em ${FIXTURE_EXCECOES} ou remova a chamada (não acrescente à lista congelada): ${descricao}`);
    }
  }
  for (const descricao of [...descricoesCongeladas].sort()) {
    if (!sinalizados.has(descricao)) {
      falhas.push(`ENTRADA OBSOLETA na lista congelada — a lista só pode encolher: remova de ${FIXTURE_DIVERGENCIAS}: ${descricao}`);
    }
  }

  // Chamadas sem molde e ambíguas: mesmas regras de entrada nova/obsoleta, nos seus grupos.
  const paresSemMolde = fixtureDivergencias.grupos.filter((grupo) => grupo.causa === CAUSA_SEM_MOLDE).flatMap((grupo) => grupo.pares);
  const chavesSemMolde = new Set(paresSemMolde.map(chaveParFixo));
  const semMoldeAtuais = new Map(censo.semMolde.map((item) => {
    const par = { tela: item.tela, metodo: item.metodo, molde: item.caminho, arquivo: item.arquivo };
    return [chaveParFixo(par), par] as const;
  }));
  assert.equal(semMoldeAtuais.size, censo.semMolde.length, "chamadas sem molde distintas colapsaram na mesma chave — revise a identidade");
  for (const [chave, par] of semMoldeAtuais) {
    if (!chavesSemMolde.has(chave)) falhas.push(`ENTRADA NOVA sem molde no servidor (rota inexistente ou caminho não resolvido): ${descreverParFixo(par)}:${censo.semMolde.find((item) => item.tela === par.tela && item.caminho === par.molde)?.linha ?? "?"}`);
  }
  for (const par of paresSemMolde) {
    if (!semMoldeAtuais.has(chaveParFixo(par))) falhas.push(`ENTRADA OBSOLETA sem molde — remova de ${FIXTURE_DIVERGENCIAS}: ${descreverParFixo(par)}`);
  }
  const paresAmbiguos = fixtureDivergencias.grupos.filter((grupo) => grupo.causa === CAUSA_MOLDE_AMBIGUO).flatMap((grupo) => grupo.pares);
  const chavesAmbiguas = new Set(paresAmbiguos.map(chaveParFixo));
  const ambiguosAtuais = new Set(censo.ambiguos.map((item) => chaveParFixo({ tela: item.tela, metodo: item.metodo, molde: item.caminho, arquivo: item.arquivo })));
  for (const chave of ambiguosAtuais) {
    if (!chavesAmbiguas.has(chave)) falhas.push(`ENTRADA NOVA de molde ambíguo no servidor: ${chave}`);
  }
  for (const par of paresAmbiguos) {
    if (!ambiguosAtuais.has(chaveParFixo(par))) falhas.push(`ENTRADA OBSOLETA de molde ambíguo — remova de ${FIXTURE_DIVERGENCIAS}: ${descreverParFixo(par)}`);
  }

  // Lista nominal das chamadas sem resolução: identidade (tela, arquivo, expressão, motivo).
  const chaveNaoResolvida = (item: { tela: string; arquivo: string; expressao: string; motivo: string }) => JSON.stringify([item.tela, item.arquivo, item.expressao, item.motivo]);
  const congeladasNaoResolvidas = new Map(fixtureNaoResolvidas.chamadas.map((item) => [chaveNaoResolvida(item), item]));
  assert.equal(congeladasNaoResolvidas.size, fixtureNaoResolvidas.chamadas.length, "item duplicado na lista nominal de chamadas sem resolução");
  const atuaisNaoResolvidas = new Map(censo.naoResolvidas.map((item) => [chaveNaoResolvida(item), item]));
  for (const [chave, item] of atuaisNaoResolvidas) {
    if (!congeladasNaoResolvidas.has(chave)) falhas.push(`ENTRADA NOVA na lista nominal de chamadas sem resolução (torne o caminho/método literal ou registre a operação): ${chaveNaoResolvidaDescrita(item)}`);
  }
  for (const [chave, item] of congeladasNaoResolvidas) {
    if (!atuaisNaoResolvidas.has(chave)) falhas.push(`ENTRADA OBSOLETA na lista nominal — o código resolve ou removeu a chamada; remova de ${FIXTURE_NAO_RESOLVIDAS}: ${chaveNaoResolvidaDescrita(item)}`);
  }

  assert.deepEqual(falhas, [], `A guarda acusou ${falhas.length} divergências de congelamento`);

  // Passagem final pelo verificador de pares com todas as exceções (individuais + congeladas):
  // valida motivo em branco, exceção individual sem uso e fecha CA-05 sem erro restante.
  const todasExcecoes: ScreenOperationPairException[] = [
    ...fixtureExcecoes.excecoes,
    ...paresOutraTela.map((par) => ({
      screenId: par.tela,
      method: par.metodo,
      routeTemplate: par.molde,
      sourceFile: par.arquivo,
      reason: motivosPorChave.get(chaveParFixo(par)) ?? "",
    })),
  ];
  assert.deepEqual(screenOperationPairErrors(censo.pares, todasExcecoes, operationScreensPadrao), []);
});

function chaveNaoResolvidaDescrita(item: NaoResolvidaFixada): string {
  return `${item.tela} · ${item.arquivo}:${item.linha} · ${item.expressao} · ${item.motivo}`;
}

// Material de revisão nominal (só na fase de congelamento, fora do repositório): donos de cada par
// sinalizado e as permissões declaradas, para o destaque de "permissão mais frouxa que a do
// servidor" no diário. Destino pelo ambiente para não gravar caminho local em arquivo rastreado.
function gravarRevisao(sinalizados: ReadonlySet<string>): void {
  const destino = process.env.TELA_OPERACAO_REVISAO;
  if (!destino) return;
  const telas = new Map(SCREEN_ACCESS_CATALOG.map((screen) => [screen.id, screen]));
  const revisao = censo.pares
    .filter((par) => sinalizados.has(descreverParFixo(par)))
    .map((par) => {
      const donos = operationScreensPadrao(par.method, par.routeTemplate);
      return {
        tela: par.screenId,
        metodo: par.method,
        molde: par.routeTemplate,
        arquivo: par.sourceFile,
        donos: donos.map((screen) => screen.id),
        permissoesDonos: [...new Set(donos.flatMap((screen) => screen.actionPermissions))].sort(),
        permissoesTela: telas.get(par.screenId)?.actionPermissions ?? null,
        escrita: par.method !== "GET" && par.method !== "HEAD",
      };
    });
  writeFileSync(destino, JSON.stringify({ estatisticas: censo.estatisticas, semMolde: censo.semMolde, ambiguos: censo.ambiguos, naoResolvidas: censo.naoResolvidas, revisao }, null, 2) + "\n");
}
