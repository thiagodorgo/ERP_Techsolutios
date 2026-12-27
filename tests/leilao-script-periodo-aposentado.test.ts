import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

for (const args of [[], ["--aplicar"]]) {
  const modo = ["--abrir-periodo-leilao", ...args];
  test(`CLI recusa ${modo.join(" ")} sem banco`, () => {
    const result = spawnSync(process.execPath, [
      "--import", "tsx", "scripts/patio-fechar-diarias-congelados.ts",
      "--organizacao", "00000000-0000-4000-8000-000000000001",
      ...modo,
    ], {
      env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", DOTENV_CONFIG_PATH: "./tests/.env-inexistente" },
      encoding: "utf8",
      timeout: 60_000,
    });

    assert.ifError(result.error);
    assert.match(result.stderr, /opção aposentada: --abrir-periodo-leilao/);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
  });
}
