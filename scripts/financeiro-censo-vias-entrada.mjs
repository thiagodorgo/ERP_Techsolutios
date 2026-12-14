#!/usr/bin/env node
// B-LEG-M12-08H (CA-02) — censo determinístico das vias de entrada/leitura financeira.
// Envolve o gerador OFICIAL do instantâneo; sem dependência nova.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "tests", "fixtures", "wo-leitura-classificacao.json");

execFileSync(process.execPath, ["--import", "tsx", "tests/helpers/wo-leitura-census.ts", "gravar", out], {
  cwd: root,
  stdio: "inherit",
});
