import assert from "node:assert/strict";
import test from "node:test";

import { collectWebCalls } from "./helpers/web-calls.js";

const client = "src/services/api/client.ts";
const files = {
  [client]: `export const apiRequest = (path: string, options?: { method?: string }) => path;
export const apiData = apiRequest;`,
  "src/Page.tsx": `import { loadInspection } from "./inspection";
import { loadVehicles } from "./vehicles";
export default function Page() {
  loadInspection(getProcessId());
  loadVehicles();
  return <div />;
}`,
  "src/inspection/index.ts": `export * from "./barrel";`,
  "src/inspection/barrel.ts": `export { inspect as loadInspection } from "./service.js";`,
  "src/inspection/service.ts": `import { request } from "../request";
import { inspectionPath } from "./paths";
export const inspect = (id: string) => request(inspectionPath(id));
export const unrelated = () => request("/unrelated");`,
  "src/inspection/paths.ts": `export const inspectionPath = (id: string) =>
  \`/impound-processes/\${encodeURIComponent(id)}/inspection?include=photos\`;`,
  "src/request.ts": `import { apiRequest as send } from "./services/api/client";
export function request(path: string, options = {}) {
  return send(path, options);
}`,
  "src/vehicles.ts": `import * as http from "./services/api/client";
export const loadVehicles = () => http.apiData("/provider-vehicles", { method: "PATCH" });`,
  "src/TopBar.tsx": `import { apiData } from "./services/api/client";
export const TopBar = () => apiData("/me/notifications");`,
  "src/OtherPage.tsx": `export default function OtherPage() { return <div />; }`,
  "src/DynamicPage.ts": `import { request } from "./request";
export default () => request(getPathAtRuntime());`,
  "src/DynamicMethodPage.ts": `import { apiRequest } from "./services/api/client";
export default () => apiRequest("/vehicles", { method: getMethodAtRuntime() });`,
  "src/LazyPage.tsx": `const Panel = lazy(() => import("./Panel").then((module) => ({ default: module.Panel })));
export default () => <Panel />;`,
  "src/Panel.tsx": `import { apiData } from "./services/api/client";
export const Panel = () => apiData("/panel");
export const UnusedPanel = () => apiData("/unused-panel");`,
} satisfies Readonly<Record<string, string>>;

const topBar = { file: "src/TopBar.tsx", exportName: "TopBar" };
const collect = (file: string) => collectWebCalls({ files, page: { file, exportName: "default" }, topBar });
const topBarCall = { method: "GET", path: "/api/v1/me/notifications", file: "src/TopBar.tsx", line: 2 };

test("coletor percorre todos os imports, reexports renomeados e wrappers da página", () => {
  assert.deepEqual(collect("src/Page.tsx"), {
    calls: [
      topBarCall,
      { method: "GET", path: "/api/v1/impound-processes/:p/inspection", file: "src/request.ts", line: 3 },
      { method: "PATCH", path: "/api/v1/provider-vehicles", file: "src/vehicles.ts", line: 2 },
    ],
    unresolved: [],
  });
});

test("coletor inclui a barra do topo mesmo quando a página não chama a API", () => {
  assert.deepEqual(collect("src/OtherPage.tsx"), { calls: [topBarCall], unresolved: [] });
});

test("coletor identifica o caminho dinâmico passado ao wrapper com arquivo e linha", () => {
  assert.deepEqual(collect("src/DynamicPage.ts"), {
    calls: [topBarCall],
    unresolved: [{
      file: "src/request.ts",
      line: 3,
      callee: "send",
      expression: "path",
      reason: "dynamic-path",
    }],
  });
});

test("coletor registra método HTTP dinâmico sem presumir GET", () => {
  assert.deepEqual(collectWebCalls({ files, page: { file: "src/DynamicMethodPage.ts" } }), {
    calls: [],
    unresolved: [{
      file: "src/DynamicMethodPage.ts",
      line: 2,
      callee: "apiRequest",
      expression: "getMethodAtRuntime()",
      reason: "dynamic-method",
    }],
  });
});

test("coletor segue o componente selecionado por import lazy", () => {
  assert.deepEqual(collectWebCalls({ files, page: { file: "src/LazyPage.tsx", exportName: "default" } }), {
    calls: [{ method: "GET", path: "/api/v1/panel", file: "src/Panel.tsx", line: 2 }],
    unresolved: [],
  });
});

const paginatedFiles = {
  ...files,
  "src/services/api/read-all-api-pages.ts": `import { apiRequest } from "./client";
export async function readAllApiPages<T>(path: string, options = {}) {
  const [pathname] = path.split("?");
  return apiRequest<T>(pathname + "?offset=0", options);
}`,
  "src/Paginated.ts": `import { readAllApiPages as read } from "./services/api/read-all-api-pages";
import { apiRequest } from "./services/api/client";
export const direct = () => read("/vehicles?limit=20");
export const conditional = () => (allPages ? read<unknown> : apiRequest<unknown>)("/vehicles", { method: "PATCH" });
export const missing = () => read("/rota-inexistente-para-controle");
export const dynamic = () => read(runtimePath());
export const dynamicMethod = () => read("/vehicles", { method: runtimeMethod() });
export const aliased = () => { const send = allPages ? apiRequest<unknown> : read<unknown>; return send("/vehicles"); };`,
  "src/OtherReader.ts": `import { apiRequest } from "./services/api/client";
export const readAllApiPages = (ignored: string) => apiRequest("/actual-operation");
export const load = () => readAllApiPages("/vehicles");`,
};

test("coletor resolve paginação direta e condicional no arquivo chamador", () => {
  for (const [exportName, method, line] of [["direct", "GET", 3], ["conditional", "PATCH", 4], ["aliased", "GET", 8]] as const) {
    assert.deepEqual(collectWebCalls({ files: paginatedFiles, page: { file: "src/Paginated.ts", exportName } }), {
      calls: [{ method, path: "/api/v1/vehicles", file: "src/Paginated.ts", line }], unresolved: [],
    });
  }
});

test("coletor só trata como leitor de páginas o auxiliar do módulo canônico", () => {
  assert.deepEqual(collectWebCalls({ files: paginatedFiles, page: { file: "src/OtherReader.ts", exportName: "load" } }), {
    calls: [{ method: "GET", path: "/api/v1/actual-operation", file: "src/OtherReader.ts", line: 2 }], unresolved: [],
  });
});

test("coletor preserva caminho inexistente e recusa caminho ou método dinâmico na paginação", () => {
  const collectPage = (exportName: string) => collectWebCalls({ files: paginatedFiles, page: { file: "src/Paginated.ts", exportName } });
  assert.deepEqual(collectPage("missing"), {
    calls: [{ method: "GET", path: "/api/v1/rota-inexistente-para-controle", file: "src/Paginated.ts", line: 5 }], unresolved: [],
  });
  assert.equal(collectPage("dynamic").unresolved[0]?.reason, "dynamic-path");
  assert.equal(collectPage("dynamicMethod").unresolved[0]?.reason, "dynamic-method");
});
