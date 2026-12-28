import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";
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
