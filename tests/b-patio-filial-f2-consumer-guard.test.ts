// B-PATIO-FILIAL-OBRIGATORIA F2 — somente a porta de pessoas do repositório consome a carga M08 em produção.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("T-09g · CA-09 · a porta de pessoas do repositório é o único consumidor de produção do M08", () => {
  const users = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => `src/${file.replaceAll("\\", "/")}`)
    .filter((file) => file.endsWith(".ts") && /\bapplyLegacyM08People\b/.test(readFileSync(file, "utf8")))
    .sort();
  assert.deepEqual(users, [
    "src/modules/legacy-import/importers/m08-prisma.target.ts",
    "src/modules/legacy-import/importers/m08.import.ts",
    "src/modules/legacy-import/legacy-import-prisma.repository.ts",
  ]);
});
