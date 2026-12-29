// B-PADRAO-TRAVA · guarda estática das linhas de cards ("cards que se movem").
// Faz o censo da árvore e compara com a lista congelada de `tests/fixtures/padrao-cards-fora.json`,
// que SÓ diminui: chave nova reprova, chave congelada que sumiu reprova. Casos-controle prendem cada
// regra (montado e grade-inline) com uma amostra errada e uma certa — nada de assert.fail fixo.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  achadosMontado,
  achadosGradeInline,
  varrerCards,
  compararCards,
  mensagemDeConserto,
  PISO_LINHAS,
} from "../scripts/padrao-cards-census.mjs";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const ler = (arquivo: string) => readFileSync(`${RAIZ}/${arquivo}`, "utf8");

test("B-PADRAO-TRAVA: censo de cards — árvore é igual à lista congelada e o piso anti-vacuidade vale", () => {
  const congelado = JSON.parse(ler("tests/fixtures/padrao-cards-fora.json"));
  const atual = varrerCards(RAIZ);
  assert.ok(atual.linhasComCards >= PISO_LINHAS, `piso de linhas de cards: ${atual.linhasComCards} < ${PISO_LINHAS}`);
  const { novos, mortos } = compararCards(congelado, atual);
  assert.deepEqual(novos, [], `card novo fora do padrão (regra nova reprova):\n${novos.map((c) => `  ${c} — ${mensagemDeConserto(c.split(" ")[1])}`).join("\n")}`);
  assert.deepEqual(mortos, [], `entrada morta na lista congelada (regenere a lista com node scripts/padrao-cards-census.mjs --write):\n${mortos.join("\n")}`);
});

test("R1 montado: modificador montado por template reprova; kpiRowClass e comentário passam", () => {
  const errada = '<div className={`pat-kpi-row pat-kpi-row--${n}`}><KpiStatCard/></div>';
  assert.deepEqual(achadosMontado(errada).map((a) => a.linha), [1], "amostra montada tem de ser acusada");
  const certa = '<div className={kpiRowClass(n)}><KpiStatCard/></div>';
  assert.equal(achadosMontado(certa).length, 0, "kpiRowClass(n) é a forma certa e não acusa");
  const comentario = '// o template `pat-kpi-row--${n}` é proibido\n<div className={kpiRowClass(n)}/>';
  assert.equal(achadosMontado(comentario).length, 0, "comentário que cita o template não acusa");
});

test("R2 grade-inline: grade própria no style de uma linha de cards reprova; margem passa", () => {
  const errada = '<div className="pat-kpi-row" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}><KpiStatCard/></div>';
  assert.deepEqual(achadosGradeInline("T.tsx", errada).map((a) => a.linha), [1], "grade inline tem de ser acusada");
  const erradaConst = 'const g = { gridTemplateColumns: "1fr" };\n<div className="pat-kpi-row pat-kpi-row--4" style={g}><KpiStatCard/></div>';
  assert.deepEqual(achadosGradeInline("T.tsx", erradaConst).map((a) => a.linha), [2], "const com grade usada em style acusa");
  const certa = '<div className="pat-kpi-row pat-kpi-row--4" style={{ marginBottom: 0 }}><KpiStatCard/></div>';
  assert.equal(achadosGradeInline("T.tsx", certa).length, 0, "margem no style é permitida e não acusa");
});

test("R1/R2 comparador: chave nova reprova, chave morta reprova e encolher é permitido", () => {
  const congelado = { chaves: ["a.tsx:1 montado", "b.tsx:2 grade-inline"] };
  assert.deepEqual(compararCards(congelado, { chaves: ["a.tsx:1 montado", "b.tsx:2 grade-inline", "c.tsx:3 montado"] }).novos, ["c.tsx:3 montado"]);
  assert.deepEqual(compararCards(congelado, { chaves: ["a.tsx:1 montado"] }).mortos, ["b.tsx:2 grade-inline"]);
  assert.deepEqual(compararCards(congelado, { chaves: ["a.tsx:1 montado"] }).novos, [], "lista menor (só diminui) não pode acusar chave nova");
});