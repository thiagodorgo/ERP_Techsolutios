#!/usr/bin/env node
// B-LEG-M12-08H (CA-02) — censo determinístico das vias de classificação financeira.
// Envolve o gerador OFICIAL do instantâneo; sem dependência nova.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "tests", "fixtures", "o6r07c-classificacao-vias.json");

execFileSync(process.execPath, ["--import", "tsx", "tests/helpers/o6r07c-census.ts", "gravar", out], {
  cwd: root,
  stdio: "inherit",
});
