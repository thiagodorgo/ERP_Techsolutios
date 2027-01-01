import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// M09-06a T-A08 — as telas operacionais leem e gravam pela API de sempre. A carga do sistema antigo tem um dono só
// (`src/modules/legacy-import`): tela nenhuma importa esse módulo, nem só o tipo, nem chama carga ou reconciliação.
const FRONT = fileURLToPath(new URL("../frontend/src/", import.meta.url));
const SCREENS = [
  "modules/patios/processes", "modules/patios/requests", "modules/process-reports", "modules/dispatch", "modules/fleet/guincheiros",
  "modules/fleet/reboques", "modules/registry/authority-credentials", "modules/registry/authority-units", "modules/users",
];
// `platform:legacy-import` é a chave de permissão da tela de acessos, não um carregador.
const FORBIDDEN = [/(?<!["'`]platform:)legacy-import/, /applyLegacy\w*/, /reconcileLegacy\w*/, /["'`]\/legacy-(?:import|load|reconciliation)/];

const filesOf = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? filesOf(path) : /\.tsx?$/.test(name) ? [path] : [];
});
const violations = (source: string) => FORBIDDEN.filter((pattern) => pattern.test(source)).map(String);

test("M09-06a T-A08: tela não cria segundo carregador M09", () => {
  for (const screen of SCREENS) {
    const files = filesOf(join(FRONT, screen));
    assert.ok(files.length > 0, `${screen}: nenhuma fonte encontrada`);
    for (const file of files) assert.deepEqual(violations(readFileSync(file, "utf8")), [], file.slice(FRONT.length));
  }
});

test("M09-06a T-A08: a guarda reconhece importação de tipo, chamada de carga e rota", () => {
  assert.equal(violations('import type { x } from "../../../../../src/modules/legacy-import/importers/m09.import";').length, 1);
  assert.equal(violations('import { x } from "../platform/legacy-import/x";').length, 1);
  assert.equal(violations('"platform:legacy-import": "x"').length, 0);
  assert.equal(violations("await applyLegacyM09Foundation(rows);").length, 1);
  assert.equal(violations("await reconcileLegacyProcesses();").length, 1);
  assert.equal(violations('apiRequest("/legacy-load")').length, 1);
});
