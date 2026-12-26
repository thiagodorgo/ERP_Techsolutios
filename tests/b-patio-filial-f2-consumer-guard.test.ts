// B-PATIO-FILIAL-OBRIGATORIA F2 — a carga de pessoas (M08) não passa pela vinculação porque não tem chamador de produção.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("T-09g · CA-09 · o M08 segue sem chamador de produção", () => {
  const users = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => `src/${file.replaceAll("\\", "/")}`)
    .filter((file) => file.endsWith(".ts") && /\bapplyLegacyM08People\b/.test(readFileSync(file, "utf8")))
    .sort();
  assert.deepEqual(users, [
    "src/modules/legacy-import/importers/m08-prisma.target.ts",
    "src/modules/legacy-import/importers/m08.import.ts",
  ]);
});
