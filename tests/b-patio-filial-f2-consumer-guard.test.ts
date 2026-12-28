// B-PATIO-FILIAL-OBRIGATORIA F2 — restringe o ponto de entrada da carga de pessoas (M08).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("T-09g · CA-09 · o M08 tem apenas o ponto de entrada autorizado pelo CA-41", () => {
  const users = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => `src/${file.replaceAll("\\", "/")}`)
    .filter((file) => file.endsWith(".ts") && /\bapplyLegacyM08People\b/.test(readFileSync(file, "utf8")))
    .sort();
  assert.deepEqual(users, [
    "src/modules/legacy-import/importers/m08-prisma.target.ts",
    "src/modules/legacy-import/importers/m08.import.ts",
    // CA-41: o repositório inicia a passada de pessoas no mesmo lote e sob a mesma lease da projeção M01.
    "src/modules/legacy-import/legacy-import-prisma.repository.ts",
  ]);
});
