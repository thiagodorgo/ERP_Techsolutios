import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { varrerTelas } from "../scripts/padrao-telas-census.mjs";

const censo = varrerTelas(fileURLToPath(new URL("..", import.meta.url)));
for (const route of ["/patios/patios/:yardId", "/patios/processos", "/patios/processos/:processId", "/patios/caixa", "/patios/notificacoes", "/patios/apresentacoes", "/inventory/:id"]) {
  test(`ondas: estados vivos e mensagens compartilhadas de ${route} vêm da biblioteca`, () => {
    assert.equal(censo.telas[route]?.includes("estado-antigo") ?? false, false, route);
  });
}
