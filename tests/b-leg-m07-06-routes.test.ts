import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { instalarRegistroDeCaminhos, percorrerApp } from "./helpers/route-walk.js";

instalarRegistroDeCaminhos();

const routes = [
  ["GET /api/v1/impound-processes/:processId/charges/:chargeId/nfse/pdf", "{patios}"],
  ["GET /api/v1/impound-processes/:processId/fiscal-documents", "{patios}"],
  ["GET /api/v1/fiscal/process-summaries", "NUCLEO"],
] as const;

test("T-10 fixa família caminho e classe das três rotas", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, moduleClassifier] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/navigation/route-modules.js"),
  ]);
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const mounted = new Set(percorrerApp(app).rotas.map((route) => `${route.method} ${route.path}`));
  const san = JSON.parse(fs.readFileSync(new URL("./fixtures/san3-18-route-modules.json", import.meta.url), "utf8")) as Record<string, string>;
  const via = JSON.parse(fs.readFileSync(new URL("./fixtures/o6r07c-classificacao-vias.json", import.meta.url), "utf8")) as Record<string, { classe: string }>;
  const wo = JSON.parse(fs.readFileSync(new URL("./fixtures/wo-leitura-classificacao.json", import.meta.url), "utf8")) as Record<string, { classe: string }>;
  for (const [route, expectedClass] of routes) {
    assert.ok(mounted.has(route), `${route} deve estar montada`);
    const [method, path] = route.split(" ");
    assert.equal(moduleClassifier.formatRouteModuleClass(moduleClassifier.classifyApiRoute(method!, path!)), expectedClass);
    assert.equal(san[route], expectedClass);
    assert.deepEqual(via[`ROTA ${route}`], { classe: "LEITURA", n: 1 });
    assert.deepEqual(wo[route], { classe: "NAO-ALCANCADA" });
  }
  assert.ok(!mounted.has("GET /api/v1/fiscal/documents/summary"));
  assert.ok(!Object.hasOwn(san, "GET /api/v1/fiscal/documents/summary"));
});
