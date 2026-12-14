#!/usr/bin/env node
// B-LEG-M12-08H (CA-02) — censo determinístico das rotas de saída do módulo financeiro.
// Envolve o censo OFICIAL de módulos/rotas; sem dependência nova.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "tests", "fixtures", "san3-18-route-modules.json");

execFileSync(process.execPath, ["--import", "tsx", "scripts/san3-18-censo-modulos.mjs", "--gravar", out], {
  cwd: root,
  stdio: "inherit",
});
