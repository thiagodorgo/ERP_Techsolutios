// B-OPERADOR-VE-DEBITOS-LIBERACAO, T-04 repartido — sem banco: as fatias somadas são a lista inteira de rotas do aplicativo, sem
// repetir nem faltar, e cada fatia tem o arquivo que a percorre.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { fatiaDasRotas, FATIAS, OPENED, rotasDoPercurso } from "./helpers/operador-ve-debitos-fatias.js";
import { instalarRegistroDeCaminhos } from "./helpers/route-walk.js";

test("a uniao das fatias do percurso e a lista inteira de rotas", async () => {
  instalarRegistroDeCaminhos(); // antes de o aplicativo nascer
  Object.assign(process.env, { LOG_LEVEL: "silent", CORE_SAAS_PERSISTENCE: "memory" });
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const all = rotasDoPercurso(createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())))).map((route) => `${route.method} ${route.path}`);
  assert.ok(all.length > 500, `censo estreito demais: ${all.length}`);
  const slices = Array.from({ length: FATIAS }, (_, index) => fatiaDasRotas(all, index));
  assert.deepEqual(slices.flat().sort(), [...all].sort(), "nada falta e nada se repete");
  for (const slice of slices) assert.ok(slice.length > 0, "fatia vazia");
  assert.deepEqual(OPENED.filter((route) => !all.includes(route)), [], "toda rota aberta esperada está no aplicativo");
});

test("cada fatia tem o arquivo que a percorre", () => {
  const files = readdirSync(new URL(".", import.meta.url)).filter((name) => /^b-operador-ve-debitos-rotas-fatia-.*-db\.test\.ts$/.test(name)).sort();
  assert.deepEqual(files, Array.from({ length: FATIAS }, (_, index) => `b-operador-ve-debitos-rotas-fatia-${index + 1}-db.test.ts`));
  for (const [index, name] of files.entries()) {
    const calls = readFileSync(new URL(name, import.meta.url), "utf8").match(/^ +registrarFatiaDoPercurso\(\d+\);/gm);
    assert.deepEqual(calls?.map((call) => call.trim()), [`registrarFatiaDoPercurso(${index});`], name);
  }
});
