import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { varrerTelas } from "../scripts/padrao-telas-census.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const censo = varrerTelas(root);
for (const route of ["/operations/quotes", "/work-orders", "/work-orders/:workOrderId"]) {
  test(`ondas: ${route} usa os estilos compartilhados do sistema`, () => {
    assert.equal(censo.telas[route]?.includes("estilo-local") ?? false, false,
      `${route}: nenhum formulário transitivo pode reintroduzir estilo próprio`);
    assert.equal(censo.estiloLocal[route] ?? 0, 0);
  });
}
