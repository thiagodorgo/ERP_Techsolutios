import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { avaliarTela } from "../scripts/padrao-telas-census.mjs";
const file = "frontend/src/modules/fleet/shared/ReviewOldExpenses.tsx";
const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
test("catraca: seleção financeira em lote aprovada conserva o checkbox", () => {
  assert.equal(avaliarTela([source], file).includes("acoes-na-linha"), false);
});
test("catraca: a exceção não alcança outra tela nem outra coluna de ação", () => {
  assert.equal(avaliarTela([source], "frontend/src/modules/exemplo/Lista.tsx").includes("acoes-na-linha"), true);
  assert.equal(avaliarTela([source.replace('header: "Gasto"', 'header: "Ações"')], file).includes("acoes-na-linha"), true);
});
test("catraca: botão acrescentado à seleção continua proibido", () => {
  const needle = 'onChange={(event) => toggle(row.id, event.target.checked)}';
  assert.ok(source.includes(needle));
  const changed = source.replace(needle, needle + ' onClick={() => editar()}');
  assert.equal(avaliarTela([changed], file).includes("acoes-na-linha"), true);
});
