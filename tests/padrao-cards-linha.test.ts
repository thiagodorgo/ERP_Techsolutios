// B-PADRAO-TRAVA · fatia a — linha de cards de KPI com largura igual
// Testes de raiz T-01..T-07, T-10 (T-08 vive em frontend/tests/padrao-cards-kpi-row.test.ts;
// T-09 é um script de navegador, não node:test).
//
// A guarda é `scripts/padrao-cards-census.mjs` (congelada neste bloco, só leitura). Estes testes
// a exercitam através das funções exportadas e dos mesmos caminhos de arquivo reais do repositório.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MODIFICADORES,
  FAIXAS,
  avaliarCss,
  avaliarFonte,
  avaliarG4,
  censoLinhas,
  compararCongelado,
  varrer,
} from "../scripts/padrao-cards-census.mjs";
import { listarFontes, mapearRotas } from "../scripts/padrao-telas-census.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Constantes NÃO exportadas pela guarda (teste cita o valor por escrito, à prova de refatoração).
// Se uma delas mudar sem tocar aqui, o teste relevante fica vermelho de propósito.
const ARQUIVO_CSS = "frontend/src/styles/app.css";
const PISO_PONTOS = 60;
const PISO_PORTADORES = ["IndicatorCard", "KpiBlock"];
const ARQUIVO_CSS_FS = path.join(ROOT, ARQUIVO_CSS);

// Bloco canônico do §3.1 + a linha `--auto` dentro do @media(560) acrescentada pela errata E-3.
// A guarda `avaliarCss` com `modificadoresUsados = MODIFICADORES` deve devolver `[]` sobre ele.
function cssCanonico() {
  return `/* ---- padrão de linha de KPI (B-PADRAO-TRAVA) — versão canônica §3.1 ---- */
.pat-kpi-row {
  --pat-kpi-max: 280px;
  --pat-kpi-gap: 12px;
  display: grid;
  gap: var(--pat-kpi-gap);
  margin-bottom: 14px;
  max-width: calc(var(--pat-kpi-cols) * var(--pat-kpi-max) + (var(--pat-kpi-cols) - 1) * var(--pat-kpi-gap));
}
.pat-kpi-row--2 { --pat-kpi-cols: 2; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.pat-kpi-row--3 { --pat-kpi-cols: 3; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.pat-kpi-row--4 { --pat-kpi-cols: 4; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.pat-kpi-row--5 { --pat-kpi-cols: 5; grid-template-columns: repeat(5, minmax(0, 1fr)); }
.pat-kpi-row--6 { --pat-kpi-cols: 6; grid-template-columns: repeat(6, minmax(0, 1fr)); }
.pat-kpi-row--auto { grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); max-width: none; }
@media (max-width: 1180px) {
  .pat-kpi-row--5, .pat-kpi-row--6 { --pat-kpi-cols: 3; grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  .pat-kpi-row--4 { --pat-kpi-cols: 2; grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 560px) {
  .pat-kpi-row--3, .pat-kpi-row--5, .pat-kpi-row--6 { --pat-kpi-cols: 2; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pat-kpi-row--auto { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`;
}

// ---------------- T-01 — bloco canônico e app.css real sem G5 ----------------
test("T-01a — bloco canônico (§3.1 + E-3) não gera G5", () => {
  assert.deepEqual(avaliarCss(cssCanonico(), [...MODIFICADORES]), []);
});

test("T-01 — app.css real aplica somente o bloco canônico (sem G5)", () => {
  const texto = readFileSync(ARQUIVO_CSS_FS, "utf8");
  assert.deepEqual(avaliarCss(texto, [...MODIFICADORES]), []);
});

// ---------------- T-02 — G1: linha de cards com modificador dinâmico ----------------
test("T-02 — varrer(ROOT) não acusa G1 (linha canônica/mold sem modificador solto)", () => {
  const result = varrer(ROOT);
  const g1 = result.achados.filter((a) => a.tipo === "G1");
  assert.deepEqual(g1, [], `G1 pendentes: ${JSON.stringify(g1, null, 2)}`);
});

// ---------------- T-03 — G3: linha de cards com style/espalhamento proibido ----------------
test("T-03 — varrer(ROOT) não acusa G3 (sem style/sem {...} em linha de cards)", () => {
  const result = varrer(ROOT);
  const g3 = result.achados.filter((a) => a.tipo === "G3");
  assert.deepEqual(g3, [], `G3 pendentes: ${JSON.stringify(g3, null, 2)}`);
});

// ---------------- T-04 — G4: token de classes órfão ----------------
test("T-04 — varrer(ROOT) não acusa G4 (todo token pat-kpi-* tem seletor no app.css)", () => {
  const result = varrer(ROOT);
  const g4 = result.achados.filter((a) => a.tipo === "G4");
  assert.deepEqual(g4, [], `G4 pendentes: ${JSON.stringify(g4, null, 2)}`);
});

// ---------------- T-05 — G2: complemento de linha com ``pat-kpi-row--N`` solto ----------------
test("T-05 — varrer(ROOT) não acusa G2 (nenhum `pat-kpi-row--${...}` sem constante canônica)", () => {
  const result = varrer(ROOT);
  const g2 = result.achados.filter((a) => a.tipo === "G2");
  assert.deepEqual(g2, [], `G2 pendentes: ${JSON.stringify(g2, null, 2)}`);
});

// ---------------- T-06 — G6/G7: portadores e manifesto gerado ----------------
test("T-06 — pontos e portadores atingem o piso, e o congelado bate com o censo", () => {
  const result = varrer(ROOT);
  assert.ok(result.pontos >= PISO_PONTOS, `pontos=${result.pontos} abaixo do piso ${PISO_PONTOS}`);
  for (const p of PISO_PORTADORES) {
    assert.ok(result.portadores.includes(p), `portador ausente do elenco: ${p} (achados: ${result.portadores.join(", ")})`);
  }

  const foraP = path.join(ROOT, "tests/fixtures/padrao-cards-fora.json");
  assert.ok(existsSync(foraP), "gere por SCRIPT: node scripts/padrao-cards-census.mjs --write");
  const congelado = JSON.parse(readFileSync(foraP, "utf8"));
  assert.deepEqual(compararCongelado(result, congelado), { novos: [], mortos: [] });
});

// ---------------- T-07 — 30 amostras da guarda (grupos A–F) ----------------
const porTipo = (achados, tipo) => achados.filter((a) => a.tipo === tipo).length;

const CSS_BASE_D = [
  ".pat-kpi-titulo { font-weight: 600; }",
  ".pat-kpi-row { display: grid; }",
  ".pat-kpi-row--2 { grid-template-columns: repeat(2, 1fr); }",
  ".pat-kpi-row--3 { grid-template-columns: repeat(3, 1fr); }",
  ".pat-kpi-row--4 { grid-template-columns: repeat(4, 1fr); }",
  ".pat-kpi-row--5 { grid-template-columns: repeat(5, 1fr); }",
  ".pat-kpi-row--6 { grid-template-columns: repeat(6, 1fr); }",
  ".pat-kpi-row--auto { grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); }",
].join("\n");

const ROTAS_OBRIGATORIAS = [
  "/cadastros/credenciais-autoridade",
  "/cadastros/financeiras",
  "/cadastros/pessoas",
  "/cadastros/filiais",
  "/work-orders",
  "/cadastros/equipes",
  "/audit",
  "/dispatch/console",
  "/patios/patios",
];
const MOTIVOS_EXCLUSAO = new Set(["sem-importador"]);
const ROTAS_RETIRADAS = new Map([
  ["/cadastros/centros-de-custo", "D-DONO-2012-UMA-TELA-CENTRO-DE-CUSTO"],
]);
const sha256 = (texto) => createHash("sha256").update(texto).digest("hex");

function urlCasaComRota(url, rota) {
  const padrao = rota
    .split("/")
    .map((segmento) => (segmento.startsWith(":") ? "[^/]+" : segmento.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`^${padrao}/?$`).test(url);
}

// Validador do manifesto `tests/fixtures/padrao-cards-alvos.json` (T-10).
// Checagens (a)–(f): bidirecional censo×manifesto, balizas por linha_fonte+âNCora, rota/url,
// aparência para *View[ABC], motivo fechado de exclusão, as 9 rotas obrigatórias e retiradas nomeadas.
function validarManifesto(manifesto, censo, rotasDoApp) {
  const erros = [];
  const { rotas_retiradas: rotasRetiradas = [], ...alvosPorArquivo } = manifesto;
  const linhasPorArquivo = new Map();
  for (const l of censo.linhas) {
    if (!linhasPorArquivo.has(l.arquivo)) linhasPorArquivo.set(l.arquivo, []);
    linhasPorArquivo.get(l.arquivo).push(l);
  }

  // (a) arquivo do censo sem chave no manifesto — reprova (e vice-versa em "contagem").
  for (const arquivo of linhasPorArquivo.keys()) {
    if (!(arquivo in alvosPorArquivo)) erros.push({ codigo: "no-key", detalhe: arquivo });
  }

  for (const [arquivo, entrada] of Object.entries(alvosPorArquivo)) {
    if (entrada.exclusao) {
      if (!MOTIVOS_EXCLUSAO.has(entrada.exclusao.motivo)) {
        erros.push({ codigo: "motivo-invalido", detalhe: String(entrada.exclusao.motivo) });
      }
      continue;
    }
    const linhas = entrada.linhas || [];
    const doCenso = linhasPorArquivo.get(arquivo) || [];
    if (doCenso.length === 0 || doCenso.length !== linhas.length) {
      erros.push({ codigo: "contagem", detalhe: `${arquivo}: manifesto ${linhas.length} × censo ${doCenso.length}` });
    }
    for (const alvo of linhas) {
      const registro = doCenso.find((r) => r.linha === alvo.linha_fonte);
      if (!registro) {
        erros.push({ codigo: "ancora", detalhe: `${arquivo}: linha_fonte ${alvo.linha_fonte} sem registro no censo` });
        continue;
      }
      if (!registro.fonte.includes(alvo.ancora)) {
        erros.push({ codigo: "ancora", detalhe: `${arquivo}: âncora "${alvo.ancora}" ausente na fonte de L${alvo.linha_fonte}` });
      }
      const grupoIdentico = doCenso.filter((r) => sha256(r.fonte) === sha256(registro.fonte));
      const repetidaForaDoGrupo = doCenso.filter(
        (r) => sha256(r.fonte) !== sha256(registro.fonte) && r.fonte.includes(alvo.ancora),
      );
      if (grupoIdentico.length > 1) {
        const ordem = [...grupoIdentico].sort((a, b) => a.linha - b.linha);
        const esperada = ordem.findIndex((r) => r.linha === registro.linha) + 1;
        if (alvo.ocorrencia !== esperada) {
          erros.push({ codigo: "ocorrencia", detalhe: `${arquivo}: L${registro.linha} exige ocorrencia ${esperada}` });
        }
        if (grupoIdentico.some((r) => !r.fonte.includes(alvo.ancora)) || repetidaForaDoGrupo.length > 0) {
          erros.push({ codigo: "ancora", detalhe: `${arquivo}: âncora "${alvo.ancora}" não identifica só o grupo SHA ${sha256(registro.fonte)}` });
        }
      } else if (alvo.ocorrencia !== undefined || repetidaForaDoGrupo.length > 0) {
        erros.push({ codigo: "ancora", detalhe: `${arquivo}: âncora "${alvo.ancora}" precisa ser exclusiva` });
      }
      // (c)
      if (!rotasDoApp.includes(alvo.alvo.rota)) {
        erros.push({ codigo: "rota-invalida", detalhe: `${arquivo}: rota ${alvo.alvo.rota}` });
      }
      if (!urlCasaComRota(alvo.alvo.url, alvo.alvo.rota)) {
        erros.push({ codigo: "url-invalida", detalhe: `${arquivo}: url ${alvo.alvo.url} não casa com ${alvo.alvo.rota}` });
      }
      if (/\/(?:[A-Za-z0-9]+)View[ABC]\.tsx$/.test(arquivo) && !entrada.aparencia) {
        erros.push({ codigo: "aparencia-faltando", detalhe: arquivo });
      }
    }
  }

  // (e)
  const rotasNoManifesto = new Set();
  for (const entrada of Object.values(alvosPorArquivo)) {
    for (const l of entrada.linhas || []) rotasNoManifesto.add(l.alvo.rota);
  }
  for (const r of ROTAS_OBRIGATORIAS) {
    if (!rotasNoManifesto.has(r)) erros.push({ codigo: "rota-obrigatoria-faltando", detalhe: r });
  }
  const retiradasInformadas = new Map(
    rotasRetiradas.map((item) => [item?.rota, item?.motivo]),
  );
  for (const [rota, motivo] of ROTAS_RETIRADAS) {
    if (retiradasInformadas.get(rota) !== motivo) {
      erros.push({ codigo: "rota-retirada-faltando", detalhe: `${rota}: ${motivo}` });
    }
    if (rotasNoManifesto.has(rota)) {
      erros.push({ codigo: "rota-retirada-com-linha", detalhe: rota });
    }
  }
  for (const [rota, motivo] of retiradasInformadas) {
    if (ROTAS_RETIRADAS.get(rota) !== motivo) {
      erros.push({ codigo: "rota-retirada-invalida", detalhe: `${rota}: ${motivo}` });
    }
  }

  return erros;
}

function censoDe(arquivos) {
  return censoLinhas(
    Object.entries(arquivos).map(([arquivo, texto]) => ({ arquivo, texto })),
  );
}

test("T-07 — 30 amostras da guarda (grupos A–F)", async (t) => {
  // ---- Grupo A — G1 via avaliarFonte (complemento sem modificador canônico) ----
  const casosA = [
    ["A1", 'const El = () => <div className="pat-kpi-row" />;', 1],
    ["A2", 'const El = () => <div className="pat-kpi-row pat-kpi-row--4" />;', 0],
    ["A3", 'const cn = (...a) => a.join(" "); const El = () => <div className={cn("pat-kpi-row", "pat-kpi-row--8")} />;', 1],
    ["A4", 'const El = ({ cond }) => <div className={`pat-kpi-row ${cond ? "pat-kpi-row--4" : "pat-kpi-row--3"}`} />;', 0],
    ["A5", 'const El = ({ x }) => <div className={`pat-kpi-row ${x}`} />;', 1],
    ["A6", 'const El = () => <div />;\n// <div className="pat-kpi-row" />', 0],
    ["A7", 'const s = "pat-kpi-row";', 1],
  ];
  for (const [nome, texto, esperado] of casosA) {
    await t.test(`G1 ${nome} -> ${esperado}`, () => {
      assert.equal(porTipo(avaliarFonte(`${nome}.tsx`, texto), "G1"), esperado);
    });
  }

  // ---- Grupo B — G2 (prefixo solto ``pat-kpi-row--``) com G1 zerado ----
  const casosB = [
    ["B1", 'const El = ({ n }) => <div className={"pat-kpi-row--" + n} />;', 1],
    ["B2", 'const El = ({ n }) => <div className={`pat-kpi-row--${n}`} />;', 1],
    ["B3", 'const El = () => <div className="pat-kpi-row pat-kpi-row--4" />;', 0],
    ["B4", 'const x = "pat-kpi-row--";', 1],
    ["B5", 'const x = "pat-kpi-row--4";', 0],
  ];
  for (const [nome, texto, esperado] of casosB) {
    await t.test(`G2 ${nome} -> ${esperado} (G1=0)`, () => {
      const ach = avaliarFonte(`${nome}.tsx`, texto);
      assert.equal(porTipo(ach, "G2"), esperado);
      assert.equal(porTipo(ach, "G1"), 0, "amostra G2 não pode somar G1");
    });
  }

  // ---- Grupo C — G3 (style fora da lista branca / espalhamento {...}) ----
  const casosC = [
    ["C1", 'const El = () => <div className="pat-kpi-row pat-kpi-row--3" style={{gridTemplateColumns: "1fr 1fr"}} />;', 1],
    ["C2", 'const El = (props) => <div className="pat-kpi-row pat-kpi-row--2" {...props} />;', 1],
    ["C3", 'const El = (base) => <div className="pat-kpi-row pat-kpi-row--2" style={{...base, marginTop: 4}} />;', 1],
    ["C4", 'const El = () => <div className="pat-kpi-row pat-kpi-row--2" style={{ marginTop: 8, marginBottom: 4 }} />;', 0],
    ["C5", 'const El = () => <div className="outra-classe" style={{ gridTemplateColumns: "1fr" }} />;', 0],
  ];
  for (const [nome, texto, esperado] of casosC) {
    await t.test(`G3 ${nome} -> ${esperado}`, () => {
      assert.equal(porTipo(avaliarFonte(`${nome}.tsx`, texto), "G3"), esperado);
    });
  }

  // ---- Grupo D — G4 (token pat-kpi-* órfão contra CSS_BASE_D) ----
  const casosD = [
    ["D1", 'const x = "pat-kpi-extra";', 1],
    ["D2", 'const x = "pat-kpi-titulo";', 0],
    ["D3", 'const x = "pat-kpi-a pat-kpi-b";', 2],
    ["D4", 'const x = 1; /* pat-kpi-comentado */', 0],
    ["D5", 'const x = "pat-kpi-row pat-kpi-row--4";', 0],
  ];
  for (const [nome, texto, esperado] of casosD) {
    await t.test(`G4 ${nome} -> ${esperado}`, () => {
      assert.equal(avaliarG4(`${nome}.tsx`, texto, CSS_BASE_D).length, esperado);
    });
  }

  // ---- Grupo E — censoLinhas + validarManifesto ----
  await t.test("E1 — arquivo no censo sem chave no manifesto -> no-key", () => {
    const censo = censoDe({ "e1.tsx": 'const A = () => <div className="pat-kpi-row pat-kpi-row--3" />;' });
    const erros = validarManifesto({}, censo, []);
    assert.ok(erros.some((e) => e.codigo === "no-key"), JSON.stringify(erros));
  });

  await t.test("E2 — chave no manifesto sem linha no censo -> contagem", () => {
    const censo = censoDe({ "e2.tsx": "const A = () => <div />;" });
    const manifesto = { "e2.tsx": { linhas: [{ linha_fonte: 1, ancora: "z", alvo: { rota: "/r", url: "/r" } }] } };
    const erros = validarManifesto(manifesto, censo, ["/r"]);
    assert.ok(erros.some((e) => e.codigo === "contagem"), JSON.stringify(erros));
  });

  await t.test("E3 — âncora ausente da fonte -> ancora", () => {
    const censo = censoDe({ "e3.tsx": 'const A = () => <div className="pat-kpi-row pat-kpi-row--3">oi</div>;' });
    const reg = censo.linhas[0];
    assert.ok(reg, "censo do E3 precisa de 1 linha");
    const manifesto = { "e3.tsx": { linhas: [{ linha_fonte: reg.linha, ancora: "NAOEXISTE", alvo: { rota: "/r", url: "/r" } }] } };
    const erros = validarManifesto(manifesto, censo, ["/r"]);
    assert.ok(erros.some((e) => e.codigo === "ancora"), JSON.stringify(erros));
  });

  await t.test("E4 — motivo de exclusão fora da lista fechada -> motivo-invalido", () => {
    const censo = censoDe({ "e4.tsx": "const A = () => <div />;" });
    const manifesto = { "e4.tsx": { exclusao: { motivo: "tela-complexa" } } };
    const erros = validarManifesto(manifesto, censo, []);
    assert.ok(erros.some((e) => e.codigo === "motivo-invalido"), JSON.stringify(erros));
  });

  await t.test("E5 — forma do censoLinhas é {arquivos,total,linhas} com linhas em forma L", () => {
    const censo = censoDe({
      "e5a.tsx": 'const A = () => <div className="pat-kpi-row pat-kpi-row--2" />;',
      "e5b.tsx": 'const B = () => (<>\n  <div className="pat-kpi-row pat-kpi-row--3" />\n  <div className="pat-kpi-row pat-kpi-row--4" />\n</>);',
    });
    assert.equal(censo.arquivos, 2);
    assert.equal(censo.total, 3);
    assert.ok(Array.isArray(censo.linhas));
    assert.equal(censo.linhas.length, 3);
    for (const l of censo.linhas) assert.equal(l.forma, "L");
  });

  await t.test("E6 — subárvores idênticas exigem ocorrências ordenadas", () => {
    const fonte = 'const A = () => (<>\n<div className="pat-kpi-row pat-kpi-row--3">igual</div>\n<div className="pat-kpi-row pat-kpi-row--3">igual</div>\n</>);';
    const censo = censoDe({ "e6.tsx": fonte });
    const [primeira, segunda] = censo.linhas;
    const alvo = (linha_fonte, ocorrencia) => ({ linha_fonte, ancora: "igual", ocorrencia, alvo: { rota: "/r", url: "/r" } });
    const correto = { "e6.tsx": { linhas: [alvo(primeira.linha, 1), alvo(segunda.linha, 2)] } };
    assert.equal(validarManifesto(correto, censo, ["/r"]).some((e) => e.codigo === "ocorrencia"), false);
    const trocado = { "e6.tsx": { linhas: [alvo(primeira.linha, 2), alvo(segunda.linha, 1)] } };
    assert.ok(validarManifesto(trocado, censo, ["/r"]).some((e) => e.codigo === "ocorrencia"));
  });

  // ---- Grupo F — G5 via avaliarCss (mutações no CSS) ----
  await t.test("F1 — CSS vazio -> sem-regra-base", () => {
    const ach = avaliarCss("", [...MODIFICADORES]);
    assert.ok(ach.some((a) => a.chave === "sem-regra-base"));
  });

  await t.test(`F2 — --5 sem mídia -> colunas: --5@${FAIXAS[1]}`, () => {
    const base = `.pat-kpi-row { --pat-kpi-max: 280px; --pat-kpi-gap: 12px; display: grid; gap: var(--pat-kpi-gap); max-width: calc(var(--pat-kpi-cols) * var(--pat-kpi-max) + (var(--pat-kpi-cols) - 1) * var(--pat-kpi-gap)); }\n.pat-kpi-row--5 { --pat-kpi-cols: 5; grid-template-columns: repeat(5, minmax(0, 1fr)); }`;
    const ach = avaliarCss(base, [...MODIFICADORES]);
    assert.ok(ach.some((a) => a.chave.startsWith(`colunas: --5@${FAIXAS[1]}`)), JSON.stringify(ach.map((a) => a.chave)));
  });

  await t.test("F3 — vizinho .pat-kpi-row--x declarando grade -> vizinho-grade", () => {
    const ach = avaliarCss(`${cssCanonico()}\n.pat-kpi-row--x { grid-template-columns: repeat(3, minmax(0, 1fr)); }\n`, [...MODIFICADORES]);
    assert.ok(ach.some((a) => a.chave === "vizinho-grade: .pat-kpi-row--x declara grid-template-columns"));
  });
});

// ---------------- T-10 — manifesto padrao-cards-alvos.json (checks a–f) ----------------
test("T-10 — manifesto padrao-cards-alvos.json válido (checks a–f)", () => {
  const appFonte = readFileSync(path.join(ROOT, "frontend/src/App.tsx"), "utf8");
  const existentes = new Set(listarFontes(ROOT).filter((f) => /\.tsx?$/.test(f)));
  const rotas = mapearRotas(appFonte, existentes).map((r) => r.rota);

  const fontes = listarFontes(ROOT)
    .filter((f) => /\.tsx?$/.test(f))
    .map((a) => ({ arquivo: a.replace(/\\/g, "/"), texto: readFileSync(path.join(ROOT, a), "utf8") }));
  const censo = censoLinhas(fontes);

  const manifestoP = path.join(ROOT, "tests/fixtures/padrao-cards-alvos.json");
  assert.ok(existsSync(manifestoP), "gere o manifesto padrao-cards-alvos.json (C-34)");
  const manifesto = JSON.parse(readFileSync(manifestoP, "utf8"));

  const erros = validarManifesto(manifesto, censo, rotas);
  assert.deepEqual(erros, [], `manifesto inválido:\n${JSON.stringify(erros, null, 2)}`);

  // (f) anti-vacuidade: o censo precisa enxergar um elenco real de telas.
  assert.ok(censo.arquivos >= 30, `anti-vacuidade: só ${censo.arquivos} arquivos com linha (piso 30)`);
  assert.ok(censo.total >= 40, `anti-vacuidade: só ${censo.total} linhas (piso 40)`);
});
