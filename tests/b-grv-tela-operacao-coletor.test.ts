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
