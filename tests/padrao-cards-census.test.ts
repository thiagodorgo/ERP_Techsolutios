// B-PADRAO-TRAVA · guarda estática das linhas de cards. A lista congelada de
// `tests/fixtures/padrao-cards-fora.json` SÓ diminui. Cada regra tem amostra que acusa e controle que não acusa.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { achadosCss, varrerCards, compararCards, mensagemDeConserto, PISO_LINHAS, PISO_PONTOS } from "../scripts/padrao-cards-census.mjs";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const ler = (arquivo: string) => readFileSync(`${RAIZ}/${arquivo}`, "utf8");

// Varre uma amostra em pasta temporária, com um app.css mínimo, e devolve só os sufixos das chaves.
function achar(codigo: string, css = ".pat-kpi {} .pat-kpi-row {}"): string[] {
  const raiz = mkdtempSync(path.join(os.tmpdir(), "padrao-cards-"));
  try {
    mkdirSync(path.join(raiz, "frontend/src/styles"), { recursive: true });
    writeFileSync(path.join(raiz, "frontend/src/T.tsx"), codigo);
    const colunas = [2, 3, 4].map((n) => `.pat-kpi-row--${n} { grid-template-columns: repeat(${n}, 1fr); }`).join("\n")
      + "\n.pat-kpi-row--5 { grid-template-columns: repeat(5, 1fr); }\n.pat-kpi-row--6 { grid-template-columns: repeat(6, 1fr); }\n.pat-kpi-row--7 { grid-template-columns: repeat(7, 1fr); }"
      + "\n@media (max-width: 1240px) { .pat-kpi-row--7 { grid-template-columns: repeat(4, 1fr); } }"
      + "\n@media (max-width: 1180px) { .pat-kpi-row--5, .pat-kpi-row--6 { grid-template-columns: repeat(3, 1fr); } }";
    writeFileSync(path.join(raiz, "frontend/src/styles/app.css"), `${css}\n${colunas}`);
    return varrerCards(raiz, ["frontend/src/T.tsx"]).chaves.map((chave) => chave.split("#").slice(1).join("#"));
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
}

const LINHA = 'className="pat-kpi-row pat-kpi-row--3"';

test("censo de cards: a árvore é igual à lista congelada e os pisos anti-vacuidade valem", () => {
  const congelado = JSON.parse(ler("tests/fixtures/padrao-cards-fora.json"));
  const atual = varrerCards(RAIZ);
  assert.ok(atual.linhasComCards >= PISO_LINHAS, `piso de linhas: ${atual.linhasComCards} < ${PISO_LINHAS}`);
  assert.ok(atual.pontos >= PISO_PONTOS, `piso de pontos de card: ${atual.pontos} < ${PISO_PONTOS}`);
  for (const nome of ["IndicatorCard", "KpiBlock"]) assert.ok(atual.portadores.includes(nome), `portador sumiu: ${nome}`);
  const { novos, mortos } = compararCards(congelado, atual);
  assert.deepEqual(novos, [], `card novo fora do padrão:\n${novos.map((c) => `  ${c} — ${mensagemDeConserto(c)}`).join("\n")}`);
  assert.deepEqual(mortos, [], `entrada morta (node scripts/padrao-cards-census.mjs --write):\n${mortos.join("\n")}`);
});

test("ancestralidade: card fora de linha acusa; dentro da linha, com invólucro, map e componente, passa", () => {
  assert.deepEqual(achar('export const P = () => <div className="kpi-grid"><KpiStatCard /><KpiStatCard /></div>;'),
    ["fora-da-linha:KpiStatCard@kpi-grid", "fora-da-linha:KpiStatCard@kpi-grid (2)"]);
  assert.deepEqual(achar('export const foraDaLinha = <div className="kpi-grid"><KpiStatCard /></div>;'), ["em-variavel:foraDaLinha"]);
  // componente que só devolve o card vira portador: o uso dele é que é conferido
  assert.deepEqual(achar('function Bloco() { return <KpiStatCard />; }\nexport const P = () => <section><Bloco /><Bloco /></section>;'),
    ["fora-da-linha:Bloco@(sem classe)", "fora-da-linha:Bloco@(sem classe) (2)"]);
  assert.deepEqual(achar(`function Bloco() { return <KpiStatCard />; }
export const P = (p: { l: string[] }) => <div ${LINHA}>{p.l.map((i) => <div key={i}><Bloco /></div>)}<KpiStatCard /></div>;`), []);
  assert.deepEqual(achar("export const P = (n: 3) => <div className={kpiRowClass(n)}><KpiStatCard /><KpiStatCard /></div>;"), []);
});

test("modificador obrigatório: sem modificador, concatenado, template e cn() acusam", () => {
  assert.deepEqual(achar('export const P = () => <div className="pat-kpi-row"><span /></div>;'), ["forma:pat-kpi-row"]);
  assert.equal(achar('export const P = (n: number) => <div className={"pat-kpi-row pat-kpi-row--" + n} />;').length, 1);
  assert.equal(achar("export const P = (n: number) => <div className={`pat-kpi-row pat-kpi-row--${n}`} />;").length, 1);
  assert.equal(achar('const c = cn("pat-kpi-row", "pat-kpi-row--4");').length, 2);
  assert.deepEqual(achar(`// pat-kpi-row sem modificador, em comentário\nexport const P = () => <div ${LINHA}><span /></div>;`), []);
});

test("estilo da linha: grade, gap, variável e espalhamento acusam; margem passa", () => {
  for (const estilo of ['style={{ gap: 4 }}', 'style={{ gridTemplateColumns: "1fr" }}', "style={s}", "{...resto}"]) {
    assert.equal(achar(`export const P = () => <div ${LINHA} ${estilo} />;`).length, 1, estilo);
  }
  assert.deepEqual(achar(`export const P = () => <div ${LINHA} style={{ marginTop: 14 }} />;`), []);
});

test("classes contra o CSS: classe sem regra acusa; classe com regra passa", () => {
  assert.deepEqual(achar('export const P = () => <div className="pat-kpis" />;'), ["classe-sem-regra:pat-kpis"]);
  assert.deepEqual(achar('export const P = () => <div className="pat-kpis" />;', ".pat-kpi {} .pat-kpis {}"), []);
});

test("CSS: regra posterior que sobrescreve as colunas por faixa e seletor vizinho com grade acusam", () => {
  const bloco = "@media (max-width: 1180px) { .pat-kpi-row--5 { grid-template-columns: repeat(3, 1fr); } }";
  const base = [2, 3, 4, 5, 6, 7].map((n) => `.pat-kpi-row--${n} { grid-template-columns: repeat(${n}, 1fr); }`).join("\n")
    + "\n@media (max-width: 1240px) { .pat-kpi-row--7 { grid-template-columns: repeat(4, 1fr); } }"
    + "\n@media (max-width: 1180px) { .pat-kpi-row--6 { grid-template-columns: repeat(3, 1fr); } }";
  assert.deepEqual(achadosCss(`${base}\n${bloco}`), [], "controle: faixa depois da base");
  assert.deepEqual(achadosCss(`${bloco}\n${base}`), ["css-colunas:--5 924px=5≠3 1180px=5≠3"]);
  assert.equal(achadosCss(`${base}\n${bloco}\n.pat-kpi-row--4:hover { max-width: 900px; }`).length, 1);
  assert.deepEqual(achadosCss(`${base}\n${bloco}\n.users-appearance .pat-kpi-row { margin-bottom: 12px; }`), []);
});

test("comparador: chave nova reprova, chave morta reprova", () => {
  const congelado = { chaves: ["a.tsx#forma:x", "b.tsx#em-variavel:y"] };
  assert.deepEqual(compararCards(congelado, { chaves: [...congelado.chaves, "c.tsx#forma:z"] }).novos, ["c.tsx#forma:z"]);
  assert.deepEqual(compararCards(congelado, { chaves: ["a.tsx#forma:x"] }).mortos, ["b.tsx#em-variavel:y"]);
});
