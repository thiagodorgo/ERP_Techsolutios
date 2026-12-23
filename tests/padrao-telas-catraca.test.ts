import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  avaliarTela,
  compararCores,
  compararTelas,
  contarHex,
  entradasMortasCores,
  entradasMortasTelas,
  listarFontes,
  mapearRotas,
  normalizarHex,
  valoresHex,
  varrerCores,
  varrerTelas,
} from "../scripts/padrao-telas-census.mjs";

// -----------------------------------------------------------------------------------------------
// B-PADRAO-00 — CATRACA DO PADRÃO ÚNICO DE TELAS (P12: trava no `npm test`).
//
// O QUE ELE AFIRMA: dois censos congelados em `tests/fixtures/` (telas fora do padrão e hex fora de
// token) só DIMINUEM. Rota/arquivo/valor novo é regressão; entrada congelada que sumiu é entrada
// morta e falha fechado; encolher é permitido e é o objetivo. O censo de cores é por VALOR
// normalizado (versao 2), então troca 1:1 de hex (`#112233` por `#445566`) também é acusada.
//
// COMO ELE LÊ: pelas funções puras de `scripts/padrao-telas-census.mjs` (Apêndice A v2 do plano), as
// MESMAS que geram os fixtures — o teste não reimplementa o scanner. Piso anti-vacuidade dentro dos
// comparadores (`rotasTotal`/`arquivosTotal` atuais >= congelado).
//
// LIMITAÇÃO DECLARADA (§2 do plano): o critério é presença de sinal TEXTUAL no fecho da tela, não
// prova de renderização. O aceite visual continua pelo Claude (`ui-ux-pro-max`).
// -----------------------------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_TELAS = path.join(ROOT, "tests/fixtures/padrao-telas-telas-fora.json");
const FIXTURE_CORES = path.join(ROOT, "tests/fixtures/padrao-telas-cores.json");
const ARQUIVOS_TOKEN = ["frontend/src/styles/tokens/tokens.css", "frontend/src/styles/marca.css"];
const CAMINHOS_ANTIGOS = [
  "work-orders/components/StatePanel",
  "work-orders/components/StaleDataBanner",
];
const DIRS_PULADOS = new Set(["node_modules", "dist", "coverage", ".vite"]);
const EXTENSOES_VARRIDAS = /\.(tsx?|jsx?|mjs|cjs|css|md|json|html|svg)$/;

function lerCongelado(arquivo: string): any {
  assert.ok(
    existsSync(arquivo),
    `falta o congelado ${path.relative(ROOT, arquivo)} — gere por SCRIPT: node scripts/padrao-telas-census.mjs`,
  );
  return JSON.parse(readFileSync(arquivo, "utf8"));
}

function rotasAtuais(): Set<string> {
  const fontes = listarFontes(ROOT).filter((arquivo: string) => /\.tsx?$/.test(arquivo));
  const app = readFileSync(path.join(ROOT, "frontend/src/App.tsx"), "utf8");
  return new Set(mapearRotas(app, new Set(fontes)).map((rota: any) => rota.rota));
}

function arquivosDoFrontend(dir = "frontend"): string[] {
  const saida: string[] = [];
  for (const nome of readdirSync(path.join(ROOT, dir))) {
    if (DIRS_PULADOS.has(nome)) continue;
    const relativo = `${dir}/${nome}`;
    if (statSync(path.join(ROOT, relativo)).isDirectory()) saida.push(...arquivosDoFrontend(relativo));
    else if (EXTENSOES_VARRIDAS.test(nome)) saida.push(relativo);
  }
  return saida.sort();
}

test("B-PADRAO-00: catraca de telas — censo atual só diminui vs congelado", () => {
  const congelado = lerCongelado(FIXTURE_TELAS);
  assert.equal(congelado.geradoPor, "scripts/padrao-telas-census.mjs", "congelado não vem do gerador canônico");
  assert.ok(Object.keys(congelado.telas).length > 0, "congelado de telas vazio: a catraca ficaria verde por vacuidade");

  const atual = varrerTelas(ROOT);
  assert.ok(atual.rotasTotal > 0, "censo atual sem rotas: o fecho não achou o App.tsx");

  const problemas = compararTelas(congelado, atual);
  assert.deepEqual(problemas, [], `catraca de telas violada: ${problemas.join(" | ")}`);

  const mortas = entradasMortasTelas(congelado, rotasAtuais());
  assert.deepEqual(mortas, [], `entrada congelada morta (a rota sumiu; remova a entrada no mesmo PR): ${mortas.join(", ")}`);
});

test("B-PADRAO-00: catraca de cores por VALOR — hex só diminui vs congelado (versao 2)", () => {
  const congelado = lerCongelado(FIXTURE_CORES);
  assert.equal(congelado.geradoPor, "scripts/padrao-telas-census.mjs", "congelado não vem do gerador canônico");
  assert.equal(congelado.versao, 2, "congelado em forma antiga (versao != 2): regenere por script, não à mão");

  const entradas = Object.entries(congelado.cores);
  assert.ok(entradas.length > 0, "congelado de cores vazio: a catraca ficaria verde por vacuidade");
  for (const [arquivo, valores] of entradas) {
    assert.equal(typeof valores, "object", `forma esperada { arquivo: { "#valor": count } }; ${arquivo} = ${JSON.stringify(valores)}`);
    for (const [valor, quantidade] of Object.entries(valores as Record<string, number>)) {
      assert.match(valor, /^#[0-9a-f]{6}$/, `valor não normalizado no congelado: ${arquivo} ${valor}`);
      assert.ok(Number.isInteger(quantidade) && quantidade > 0, `contagem inválida no congelado: ${arquivo} ${valor} = ${quantidade}`);
    }
  }

  const atual = varrerCores(ROOT);
  const problemas = compararCores(congelado, atual);
  assert.deepEqual(problemas, [], `catraca de cores violada: ${problemas.join(" | ")}`);

  const mortas = entradasMortasCores(congelado, atual.cores);
  assert.deepEqual(mortas, [], `entrada congelada morta (o arquivo sumiu; remova a entrada no mesmo PR): ${mortas.join(", ")}`);
});

test("B-PADRAO-00: controle positivo de telas — fixture com violações produz os códigos", () => {
  const telaViolada = [
    `<div className="page-heading"><h1>Cadastros</h1></div>`,
    `<ClickableKpiCard onPress={abrirModal} /><KpiDetailModal open={aberto} />`,
    `const colunas = [{ key: "actions", header: "Ações", cell:acoes }];`,
    `<DenseTable rows={linhas} columns={colunas} /><DenseListPagination page={pagina} />`,
  ];
  const codigos = avaliarTela(telaViolada);
  for (const esperado of [
    "header-ausente",
    "header-proprio",
    "acoes-na-linha",
    "kpi-popup",
    "sem-acesso",
    "desatualizado",
    "vazio",
    "erro",
    "carregando",
    "lista-sem-detalhe",
  ]) {
    assert.ok(codigos.includes(esperado), `o scanner não acusou "${esperado}"; produziu: [${codigos.join(", ")}]`);
  }
  assert.ok(!codigos.includes("header-copiado"), "header-copiado acusou sem `pat-page-header__`: falso positivo");

  const telaComHeaderCopiado = avaliarTela([`<div className="pat-page-header__title">Título</div>`]);
  assert.ok(telaComHeaderCopiado.includes("header-copiado"), `header-copiado não acusou; produziu: [${telaComHeaderCopiado.join(", ")}]`);
});

test("B-PADRAO-00: controle positivo de cores — contarHex exato, normalização e exclusão de token", () => {
  assert.equal(contarHex("#FF0000 #00ff00"), 2, "contarHex de 2 hex de 6 dígitos");
  assert.equal(contarHex("#F00 #abc"), 2, "contarHex de hex curto (3 dígitos)");
  assert.equal(normalizarHex("#ABC"), "#aabbcc", "hex curto expandido e em minúsculo");
  assert.deepEqual(valoresHex("#FFF #ffffff #AbC"), { "#ffffff": 2, "#aabbcc": 1 }, "multiset de valores normalizados");

  const atual = varrerCores(ROOT);
  assert.ok(atual.arquivosTotal > 0, "censo de cores sem arquivos varridos");
  let hexNosTokens = 0;
  for (const arquivo of ARQUIVOS_TOKEN) {
    const absoluto = path.join(ROOT, arquivo);
    assert.ok(existsSync(absoluto), `arquivo de token não encontrado: ${arquivo}`);
    hexNosTokens += contarHex(readFileSync(absoluto, "utf8"));
    assert.equal(Object.hasOwn(atual.cores, arquivo), false, `${arquivo} devia ficar FORA do censo de cores (exclusão deliberada)`);
  }
  // Anti-vacuidade da exclusão: medido na origin/main df6e522cb — tokens.css tem 106 hex e marca.css tem 0.
  assert.ok(hexNosTokens > 0, `controle inválido: os arquivos de token somam ${hexNosTokens} hex; a exclusão não provaria nada`);
});

test("B-PADRAO-00: controle negativo — tela conforme e arquivo sem hex não acusam", () => {
  const telaConforme = [
    `<PageHeader kicker="OPERAÇÃO" title="Ordens de Serviço" subtitle="Uma frase de negócio." actions={acoes} />`,
    `{state.stale ? <StaleDataBanner lastUpdatedAt={state.lastUpdatedAt} onRetry={refazer} /> : null}`,
    `<StatePanel tone="forbidden" title="Acesso não permitido" detail="Fale com o gestor." />`,
    `<StatePanel tone="empty" title="Nada para mostrar" detail="Sem registros." />`,
    `<StatePanel tone="error" title="Não foi possível carregar" detail="Tente de novo." actions={<StatePanelAction label="Tentar de novo" onClick={refazer} />} />`,
    `<div className="pat-skel" aria-busy="true" />`,
    `<DenseTable rows={linhas} renderSummary={(linha) => <Resumo linha={linha} />} renderDetail={(linha) => <Detalhe linha={linha} />} expandedKey={chave} />`,
  ];
  assert.deepEqual(avaliarTela(telaConforme), [], "tela conforme não pode acusar código nenhum");
  assert.equal(contarHex("background: var(--color-status-success); /* nenhum hex aqui */"), 0, "texto sem hex conta 0");
  assert.deepEqual(valoresHex("cor por token var(--ps-sb-ativo-fundo)"), {}, "texto sem hex não produz valor");
});

test("B-PADRAO-00: regras de comparação — nova fora, regressão, morta, encolhimento, troca 1:1, pisos", () => {
  const telasCongelado = { rotasTotal: 3, telas: { "/a": ["erro"], "/b": ["vazio", "erro"], "/c": ["header-ausente"] } };

  const telaNova = compararTelas(telasCongelado, { rotasTotal: 4, telas: { ...telasCongelado.telas, "/d": ["erro"] } });
  assert.equal(telaNova.length, 1, `rota nova fora do padrão devia acusar 1 problema: ${telaNova.join(" | ")}`);
  assert.match(telaNova[0], /tela nova fora do padrão: \/d \(erro\)/);

  const regressao = compararTelas(telasCongelado, { rotasTotal: 3, telas: { ...telasCongelado.telas, "/a": ["erro", "vazio"] } });
  assert.equal(regressao.length, 1, `código novo em rota congelada devia acusar: ${regressao.join(" | ")}`);
  assert.match(regressao[0], /regressão em \/a: vazio/);

  const encolhimento = compararTelas(telasCongelado, { rotasTotal: 3, telas: { "/a": [], "/b": ["vazio"], "/c": [] } });
  assert.deepEqual(encolhimento, [], "encolher (rota que passou a conformar) é permitido");

  const mortas = entradasMortasTelas(telasCongelado, new Set(["/a", "/c"]));
  assert.deepEqual(mortas, ["/b"], "entrada congelada cuja rota sumiu é entrada morta");

  const pisoRotas = compararTelas(telasCongelado, { rotasTotal: 2, telas: telasCongelado.telas });
  assert.equal(pisoRotas.length, 1, `piso de rotas devia acusar: ${pisoRotas.join(" | ")}`);
  assert.match(pisoRotas[0], /piso de rotas violado: 2 < 3/);

  const coresCongelado = { arquivosTotal: 2, cores: { "frontend/src/x.tsx": { "#112233": 2 }, "frontend/src/y.css": { "#aabbcc": 1 } } };

  const arquivoNovo = compararCores(coresCongelado, { arquivosTotal: 3, cores: { ...coresCongelado.cores, "frontend/src/novo.tsx": { "#123456": 4 } } });
  assert.equal(arquivoNovo.length, 1, `arquivo novo com hex devia acusar: ${arquivoNovo.join(" | ")}`);
  assert.match(arquivoNovo[0], /arquivo novo com hex fora de token: frontend\/src\/novo\.tsx \(4\)/);

  const trocaUmPorUm = compararCores(coresCongelado, { arquivosTotal: 2, cores: { "frontend/src/x.tsx": { "#445566": 2 }, "frontend/src/y.css": { "#aabbcc": 1 } } });
  assert.ok(trocaUmPorUm.some((problema: string) => /cor nova em frontend\/src\/x\.tsx: #445566 \(2\)/.test(problema)), `troca 1:1 de valor (mesmo total) devia acusar cor nova: ${trocaUmPorUm.join(" | ")}`);

  const valorAcrescentado = compararCores(coresCongelado, { arquivosTotal: 2, cores: { "frontend/src/x.tsx": { "#112233": 2, "#99aabb": 1 }, "frontend/src/y.css": { "#aabbcc": 1 } } });
  assert.ok(valorAcrescentado.some((problema: string) => /cor nova em frontend\/src\/x\.tsx: #99aabb \(1\)/.test(problema)), `valor acrescentado devia acusar: ${valorAcrescentado.join(" | ")}`);

  const contagemMaior = compararCores(coresCongelado, { arquivosTotal: 2, cores: { "frontend/src/x.tsx": { "#112233": 3 }, "frontend/src/y.css": { "#aabbcc": 1 } } });
  assert.equal(contagemMaior.length, 1, `contagem maior por valor devia acusar: ${contagemMaior.join(" | ")}`);
  assert.match(contagemMaior[0], /regressão de cor em frontend\/src\/x\.tsx: #112233 2 -> 3/);

  const migradoParaToken = compararCores(coresCongelado, { arquivosTotal: 2, cores: { "frontend/src/x.tsx": { "#112233": 1 }, "frontend/src/y.css": {} } });
  assert.deepEqual(migradoParaToken, [], "baixar contagem ou migrar para token é permitido");

  const coresMortas = entradasMortasCores(coresCongelado, { "frontend/src/x.tsx": { "#112233": 1 } });
  assert.deepEqual(coresMortas, ["frontend/src/y.css"], "entrada congelada cujo arquivo sumiu é entrada morta");

  const pisoArquivos = compararCores(coresCongelado, { arquivosTotal: 1, cores: coresCongelado.cores });
  assert.equal(pisoArquivos.length, 1, `piso de arquivos devia acusar: ${pisoArquivos.join(" | ")}`);
  assert.match(pisoArquivos[0], /piso de arquivos violado: 1 < 2/);
});

test("B-PADRAO-00: componentes no novo caminho, sem import antigo, barrel exporta", () => {
  for (const arquivo of [
    "frontend/src/components/patterns/StatePanel.tsx",
    "frontend/src/components/patterns/StaleDataBanner.tsx",
  ]) {
    assert.ok(existsSync(path.join(ROOT, arquivo)), `o componente não está na biblioteca: ${arquivo}`);
  }
  for (const arquivo of [
    "frontend/src/modules/work-orders/components/StatePanel.tsx",
    "frontend/src/modules/work-orders/components/StaleDataBanner.tsx",
  ]) {
    assert.equal(existsSync(path.join(ROOT, arquivo)), false, `o caminho antigo ainda existe (sem shim, §3.2): ${arquivo}`);
  }

  const universo = arquivosDoFrontend();
  assert.ok(universo.length > 0, "universo vazio em frontend/: a varredura não provaria nada");
  const restantes: string[] = [];
  for (const arquivo of universo) {
    const texto = readFileSync(path.join(ROOT, arquivo), "utf8");
    for (const agulha of CAMINHOS_ANTIGOS) {
      if (texto.includes(agulha)) restantes.push(`${arquivo} -> ${agulha}`);
    }
  }
  assert.deepEqual(restantes, [], `import/caminho antigo remanescente em frontend/: ${restantes.join(" | ")}`);

  const barrel = readFileSync(path.join(ROOT, "frontend/src/components/patterns/index.ts"), "utf8");
  for (const linha of [
    'export { StatePanel, StatePanelAction } from "./StatePanel";',
    'export type { StatePanelTone } from "./StatePanel";',
    'export { StaleDataBanner, formatClockTime } from "./StaleDataBanner";',
  ]) {
    assert.ok(barrel.includes(linha), `o barrel da biblioteca não traz: ${linha}`);
  }
});

test("B-PADRAO-00: documento e registro da biblioteca publicados", () => {
  const documento = path.join(ROOT, "docs/padrao-de-telas.md");
  assert.ok(existsSync(documento), "falta docs/padrao-de-telas.md (P1: o padrão mora em docs/)");
  const padrao = readFileSync(documento, "utf8");
  for (let resposta = 1; resposta <= 12; resposta += 1) {
    assert.ok(new RegExp(`\\bP${resposta}\\b`).test(padrao), `docs/padrao-de-telas.md não cita a resposta do dono P${resposta}`);
  }
  for (const marcador of ["48 px", "44 px", "TablePager"]) {
    assert.ok(padrao.includes(marcador), `docs/padrao-de-telas.md não traz "${marcador}" (P6/P7)`);
  }

  const biblioteca = readFileSync(path.join(ROOT, "COMPONENT_LIBRARY.md"), "utf8");
  const inicio = biblioteca.search(/^### Registro[^\n]*componentes React/m);
  assert.ok(inicio >= 0, "COMPONENT_LIBRARY.md sem a seção '### Registro — componentes React'");
  const fim = biblioteca.indexOf("\n## ", inicio);
  const secao = biblioteca.slice(inicio, fim === -1 ? undefined : fim);
  for (const arquivo of ["components/patterns/StatePanel.tsx", "components/patterns/StaleDataBanner.tsx"]) {
    const linha = secao.split("\n").find((candidata) => candidata.includes(arquivo));
    assert.ok(linha, `COMPONENT_LIBRARY.md não registra ${arquivo} na seção de registro React`);
    assert.match(linha as string, /B-PADRAO-00/, `o registro de ${arquivo} não cita o bloco B-PADRAO-00`);
  }
});