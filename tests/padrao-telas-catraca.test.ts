import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  aplicarIsencoes,
  avaliarTela,
  compararTokens,
  EXTENSOES_CODIGO,
  fechoDeAcoes,
  validarBordas,
  valoresCor,
  varrerAcoesBiblioteca,
  varrerTokens,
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
// O congelado guarda as telas, os fabricantes de ação da biblioteca, as cores e os tokens sem
// definição. Ganhos de tela e de biblioteca exigem regenerar a lista no mesmo trabalho.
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
const FIXTURE_TOKENS = path.join(ROOT, "tests/fixtures/padrao-telas-tokens.json");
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
  const fontes = listarFontes(ROOT).filter((arquivo: string) => EXTENSOES_CODIGO.includes(path.extname(arquivo)));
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

test("B-PADRAO-00: catraca de cores por VALOR — as cores só diminuem vs congelado (versão 3)", () => {
  const congelado = lerCongelado(FIXTURE_CORES);
  assert.equal(congelado.geradoPor, "scripts/padrao-telas-census.mjs", "congelado não vem do gerador canônico");
  assert.equal(congelado.versao, 3, "congelado em forma antiga (versão != 3): regenere por script, não à mão");

  const entradas = Object.entries(congelado.cores);
  assert.ok(entradas.length > 0, "congelado de cores vazio: a catraca ficaria verde por vacuidade");
  for (const [arquivo, valores] of entradas) {
    assert.equal(typeof valores, "object", `forma esperada { arquivo: { "#valor": count } }; ${arquivo} = ${JSON.stringify(valores)}`);
    for (const [valor, quantidade] of Object.entries(valores as Record<string, number>)) {
      assert.match(valor, /^(?:#[0-9a-f]{6}|(?:rgba?|hsla?)\((?:[^()\s]|\([^()\s]*\))*\))$/, `valor não normalizado no congelado: ${arquivo} ${valor}`);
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
  assert.deepEqual(encolhimento, [
    "ganho solto em /a: erro — regenere a lista",
    "ganho solto em /b: erro — regenere a lista",
    "ganho solto em /c: header-ausente — regenere a lista",
  ], "a melhoria precisa aparecer também no congelado");

  const mortas = entradasMortasTelas(telasCongelado, new Set(["/a", "/c"]));
  assert.deepEqual(mortas, ["/b"], "entrada congelada cuja rota sumiu é entrada morta");

  const pisoRotas = compararTelas(telasCongelado, { rotasTotal: 2, telas: telasCongelado.telas });
  assert.equal(pisoRotas.length, 1, `piso de rotas devia acusar: ${pisoRotas.join(" | ")}`);
  assert.match(pisoRotas[0], /piso de rotas violado: 2 < 3/);

  const coresCongelado = { arquivosTotal: 2, cores: { "frontend/src/x.tsx": { "#112233": 2 }, "frontend/src/y.css": { "#aabbcc": 1 } } };

  const arquivoNovo = compararCores(coresCongelado, { arquivosTotal: 3, cores: { ...coresCongelado.cores, "frontend/src/novo.tsx": { "#123456": 4 } } });
  assert.equal(arquivoNovo.length, 1, `arquivo novo com hex devia acusar: ${arquivoNovo.join(" | ")}`);
  assert.match(arquivoNovo[0], /arquivo novo com cor fora de token: frontend\/src\/novo\.tsx \(4\)/);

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
const congeladoVazio = { rotasTotal: 1, telas: {}, biblioteca: [] };
const paginaDeTeste = "frontend/src/modules/exemplo/Tela.tsx";
const colunaComBotao = "export const coluna = { key: 'acoes', cell: () => <button onClick={abrir} /> };";

function montarFecho(arquivos: Record<string, string>) {
  const ler = (arquivo: string) => arquivos[arquivo];
  const problemas = new Set<string>();
  const caminhos = fechoDeAcoes(paginaDeTeste, new Set(Object.keys(arquivos)), ler, problemas);
  return {
    problemas: [...problemas],
    acoes: caminhos.some((arquivo: string) => avaliarTela([ler(arquivo)], arquivo).includes("acoes-na-linha")),
    biblioteca: varrerAcoesBiblioteca(ROOT, Object.keys(arquivos), ler),
  };
}

test("T-01 estado-antigo reprova tela nova", () => {
  for (const amostra of ['<EmptyState />', '<ErrorState />', '<Alert title="Dados desatualizados" />']) {
    const codigos = avaliarTela([amostra]);
    assert.ok(codigos.includes("estado-antigo"), amostra);
    assert.match(compararTelas(congeladoVazio, { rotasTotal: 1, telas: { "/nova": codigos } })[0], /tela nova fora do padrão: \/nova .*estado-antigo/);
  }
});

test("T-02 componente local com nome de peça da biblioteca acusa componente-local", () => {
  assert.ok(avaliarTela(["function Card() { return <div/>; }"]).includes("componente-local"), "a declaração local de Card precisa ser acusada");
  assert.ok(!avaliarTela(['import { Card } from "../../components/patterns"; <Card />;']).includes("componente-local"));
});

test("T-03 acoes-na-linha exige coluna desenhada", () => {
  const coluna = 'const c = { key: "actions", header: "Ações", render: () => <button /> };';
  const seletor = 'const item = { key: "actions", label: "Ações", locked: true };';
  assert.ok(avaliarTela([coluna]).includes("acoes-na-linha"));
  assert.ok(!avaliarTela([seletor]).includes("acoes-na-linha"));
});

test("T-04 telas anteriores à sessão isentas dos códigos de dado", () => {
  const atual = varrerTelas(ROOT);
  for (const rota of ["/login", "/change-password", "/select-context"]) {
    assert.ok(rotasAtuais().has(rota), rota);
    assert.ok((atual.telas[rota] ?? []).every((codigo: string) => codigo === "componente-local"), rota);
    assert.deepEqual(aplicarIsencoes(rota, ["estado-antigo", "header-ausente", "componente-local"]), ["componente-local"]);
  }
});

test("T-05 cor em rgb, rgba e hsl entra no censo por valor", () => {
  assert.deepEqual(valoresCor("rgb(var(--r), 2, 3)"), { "rgb(var(--r),2,3)": 1 });
  assert.deepEqual(valoresCor("RGB(1, 2, 3) rgba(0, 0, 0, .5) hsl(1, 2%, 3%) HSLA(1, 2%, 3%, .5)"), {
    "rgb(1,2,3)": 1, "rgba(0,0,0,.5)": 1, "hsl(1,2%,3%)": 1, "hsla(1,2%,3%,.5)": 1,
  });
  const arquivo = "frontend/src/styles/app.css";
  const atual = varrerCores(ROOT);
  const cores = Object.fromEntries(Object.entries(atual.cores).map(([nome, valores]) => [nome, Object.fromEntries(
    Object.entries(valores as Record<string, number>).filter(([valor]) => !valor.startsWith("rgba(")),
  )]));
  assert.ok(
    compararCores({ ...atual, cores }, atual).some((problema: string) => problema.startsWith(`cor nova em ${arquivo}: rgba(`)),
    "o censo de app.css precisa reconhecer rgba retirado do congelado",
  );
});

test("T-06 token sem definição só diminui", () => {
  const congelado = lerCongelado(FIXTURE_TOKENS);
  const atual = varrerTokens(ROOT);
  assert.deepEqual(compararTokens(congelado, atual), []);
  assert.deepEqual(atual.tokens, congelado.tokens);
  const antigo = { tokens: { "--antigo": ["x.tsx", "y.tsx"] } };
  assert.deepEqual(compararTokens(antigo, { tokens: { "--antigo": ["x.tsx", "z.tsx"], "--inexistente": ["y.tsx"] } }), [
    "token sem definição: --antigo em z.tsx",
    "token sem definição: --inexistente em y.tsx",
  ]);
  assert.deepEqual(compararTokens(antigo, { tokens: { "--antigo": ["x.tsx"] } }), []);
});

test("T-07 ganho solto reprova até regenerar", () => {
  const atual = { rotasTotal: 2, telas: { "/x": ["vazio"] } };
  const antigo = { rotasTotal: 2, telas: { "/x": ["vazio", "header-proprio"], "/y": ["erro"] } };
  assert.deepEqual(compararTelas(antigo, atual), [
    "ganho solto em /x: header-proprio — regenere a lista",
    "ganho solto em /y: erro — regenere a lista",
  ]);
  assert.deepEqual(compararTelas(atual, atual), []);
});

test("T-08 os 3 fixtures são a medição da árvore", () => {
  const geradoPor = "scripts/padrao-telas-census.mjs";
  assert.deepEqual(lerCongelado(FIXTURE_TELAS), { geradoPor, ...varrerTelas(ROOT) });
  assert.deepEqual(lerCongelado(FIXTURE_CORES), { geradoPor, versao: 3, ...varrerCores(ROOT) });
  assert.deepEqual(lerCongelado(FIXTURE_TOKENS), { geradoPor, ...varrerTokens(ROOT) });
});

test("T-09 estado-antigo: título de estado fora de StatePanel reprova em qualquer forma", () => {
  for (const amostra of [
    '<Alert title={x ? "Dados desatualizados" : y} />;',
    'const t = " Acesso não permitido ";',
    'import { EmptyState as Vazio } from "../../components"; <Vazio/>;',
    'const aviso = `Sem conexão${sufixo}`;',
  ]) assert.ok(avaliarTela([amostra]).includes("estado-antigo"), amostra);
  assert.ok(!avaliarTela(['<StatePanel title="Acesso não permitido" />;']).includes("estado-antigo"));
});

test("T-10 componente-local: seta, memo, forwardRef e apelido de importação reprovam", () => {
  for (const amostra of [
    "const Card = () => <div/>;",
    "const Card = memo(() => <div/>);",
    "const Card = forwardRef(() => <div/>);",
    'import { Cartao as Card } from "./auxiliar";',
    "class Card {}",
  ]) assert.ok(avaliarTela([amostra]).includes("componente-local"), amostra);
  assert.ok(!avaliarTela(['import { KpiStatCard as Card } from "../../components/patterns";']).includes("componente-local"));
});

test("T-11 estilo-local: constante de estilo usada em style conta; cresce reprova; tela nova reprova", () => {
  assert.ok(avaliarTela(["import { card as caixa } from './estilos'; <div style={caixa}/>;"]).includes("estilo-local"));
  for (const atributo of ["style={card}", "style={{ ...card }}"]) {
    assert.ok(avaliarTela([`const card = { padding: 1 } as const; <div ${atributo}/>;`]).includes("estilo-local"), atributo);
  }
  assert.ok(!avaliarTela(['const card = { padding: 1 }; <div className="card"/>;']).includes("estilo-local"));
  const atual = { rotasTotal: 1, telas: { "/x": ["estilo-local"] }, estiloLocal: { "/x": 2 } };
  assert.ok(compararTelas(congeladoVazio, atual).some((problema: string) => problema.includes("tela nova fora do padrão: /x")));
  const antes = { ...atual, estiloLocal: { "/x": 1 } };
  assert.deepEqual(compararTelas(antes, atual), ["regressão em /x: estilo-local 1 -> 2"]);
  assert.deepEqual(compararTelas(atual, antes), ["ganho solto em /x: estilo-local 2 -> 1 — regenere a lista"]);
});

test("T-12 acoes-na-linha: botão em render reprova com qualquer chave, ordem e aspas", () => {
  for (const amostra of [
    "const c = { render: () => <button/>, key: 'x' };",
    "const c = { ['render']: () => <button/>, key: 'x' };",
    "const c = { ['cell']() { return <button/>; }, key: 'x' };",
    "const c = { render: () => <Link to='/x'/>, key: 'x' }; const lista = [{ ...c }];",
    "function colunas() { return [{ render: () => <Chip onClick={abrir}/>, key: 'x' }]; }",
    colunaComBotao,
    "const c = { cell() { return <div><IconButton /></div>; }, key: 'x' };",
  ]) assert.ok(avaliarTela([amostra]).includes("acoes-na-linha"), amostra);
  for (const amostra of [
    "const c = { key: 'actions', label: 'Ações', locked: true };",
    "const c = { key: 'x', render: () => <span>nome</span> };",
  ]) assert.ok(!avaliarTela([amostra]).includes("acoes-na-linha"), amostra);
});

test("T-ESTILO-IMPORTADO: conta o objeto exportado uma vez no fecho que o usa", () => {
  const arquivos = {
    "frontend/src/App.tsx": 'import { ExemploPage } from "./modules/exemplo/Tela"; <Route path="/exemplo" element={<ExemploPage />} />;',
    "frontend/tsconfig.json": "{}",
    "frontend/vite.config.ts": "",
    "frontend/package.json": "{}",
    [paginaDeTeste]: 'import { card as painel, semUso } from "./estilos"; import "./Detalhe"; <div style={painel} />;',
    "frontend/src/modules/exemplo/Detalhe.tsx": 'import { card } from "./estilos"; <div style={{ ...card }} />;',
    "frontend/src/modules/exemplo/estilos.ts": "export const card = { padding: 1 }; export const semUso = { margin: 1 };",
  };
  const censo = varrerTelas(ROOT, Object.keys(arquivos), (arquivo: keyof typeof arquivos) => arquivos[arquivo]);
  assert.deepEqual(censo.estiloLocal, { "/exemplo": 1 });
  assert.ok(censo.telas["/exemplo"].includes("estilo-local"));
});

test("T-COLUNA-COMPUTADA: chave literal em colchetes tem a mesma regra da chave simples", () => {
  const coluna = 'const c = { key: "x", ["render"]: () => <button /> };';
  const metodo = 'const c = { key: "x", ["cell"]() { return <button />; } };';
  const seletor = 'const c = { key: "actions", ["label"]: "Ações" };';
  const chaveDinamica = 'const c = { key: "x", [render]: () => <button /> };';
  for (const fonte of [coluna, metodo]) assert.ok(avaliarTela([fonte]).includes("acoes-na-linha"), fonte);
  for (const fonte of [seletor, chaveDinamica]) assert.ok(!avaliarTela([fonte]).includes("acoes-na-linha"), fonte);
});

test("T-COR-ANINHADA: a catraca compara o valor inteiro da cor com cálculo", () => {
  const arquivo = "frontend/src/exemplo.css";
  const cor = "rgb(1 2 3 / calc(1 / 2))";
  const antes = { arquivosTotal: 1, cores: { [arquivo]: valoresCor("rgb(1 2 3 / .5)") } };
  const atual = { arquivosTotal: 1, cores: { [arquivo]: valoresCor(cor + " hsl(1, 2%, 3%)") } };
  assert.deepEqual(atual.cores[arquivo], { "rgb(123/calc(1/2))": 1, "hsl(1,2%,3%)": 1 });
  assert.ok(compararCores(antes, atual).includes(`cor nova em ${arquivo}: rgb(123/calc(1/2)) (1)`));
});

test("T-COR-TOKEN: cor formada só por token não congela; literal com token no meio conta", () => {
  // Só token => uso de token, não cor crua (o /alpha é opacidade, não canal).
  assert.deepEqual(valoresCor("rgb(var(--surface-glass-navy-rgb) / 94%)"), {},
    "rgb(var()/alpha) é uso de token, não cor crua");
  assert.deepEqual(valoresCor("rgb(var(--token))"), {}, "rgb(var()) é uso de token");
  assert.deepEqual(valoresCor("hsl(var(--matiz) var(--sat) var(--luz))"), {},
    "todos os canais por token não congelam");
  // Literal com token no meio => continua cor crua.
  assert.deepEqual(valoresCor("rgb(255 var(--x) 0)"), { "rgb(255var(--x)0)": 1 },
    "literal com token no meio continua contada");
  assert.deepEqual(valoresCor("rgb(var(--x) 128 0)"), { "rgb(var(--x)1280)": 1 },
    "literal com token ainda conta");
});

test("T-13 telas com referência própria: só o layout é isento", () => {
  const codigos = ["header-ausente", "acoes-na-linha", "componente-local", "estado-antigo", "estilo-local"];
  for (const rota of ["/dispatch/console", "/operations/dispatches", "/platform/overview", "/platform/tenants/:tenantId"]) {
    assert.deepEqual(aplicarIsencoes(rota, codigos), ["componente-local", "estado-antigo", "estilo-local"], rota);
  }
  assert.deepEqual(aplicarIsencoes("/outro", codigos), codigos);
  assert.deepEqual(aplicarIsencoes("/operations/map", codigos), codigos.slice(1));
});

test("T-14 acoes-na-linha: helper em pasta compartilhada é lido, em qualquer número de saltos", () => {
  for (const [importacao, intermedios] of [
    ['import "../../lib/colunas";', {}],
    ['import "../../hooks/useColunas";', { "frontend/src/hooks/useColunas.ts": 'import("../lib/colunas");' }],
    ['import "../../services/colunas";', { "frontend/src/services/colunas.ts": 'export * from "../lib/colunas";' }],
  ] as const) {
    const arquivos = { [paginaDeTeste]: importacao, ...intermedios, "frontend/src/lib/colunas.tsx": colunaComBotao };
    assert.deepEqual(montarFecho(arquivos), { problemas: [], acoes: true, biblioteca: [] });
    assert.equal(montarFecho({ ...arquivos, "frontend/src/lib/colunas.tsx": "const x = { render: () => <span>nome</span> };" }).acoes, false);
  }
  const biblioteca = "frontend/src/components/acoes.tsx";
  assert.deepEqual(montarFecho({ [paginaDeTeste]: 'import "../../components/acoes";', [biblioteca]: colunaComBotao }), {
    problemas: [], acoes: false, biblioteca: [biblioteca],
  });
});

test("T-15 acoes-na-linha-biblioteca: fábrica de coluna com botão na biblioteca reprova", () => {
  const arquivo = "frontend/src/components/acoes.tsx";
  const { biblioteca } = montarFecho({
    [paginaDeTeste]: "",
    [arquivo]: colunaComBotao,
    "frontend/src/components/erp/index.tsx": "export const coluna = { cell: () => <Chip/> };",
  });
  const atual = { ...congeladoVazio, biblioteca };
  assert.deepEqual(compararTelas(congeladoVazio, atual), [`acoes-na-linha-biblioteca: ${arquivo}`]);
  assert.deepEqual(compararTelas(atual, congeladoVazio), [`ganho solto em ${arquivo}: acoes-na-linha-biblioteca — regenere a lista`]);
});

test("T-16 fecho de ações: borda fechada (apelido, import sem destino, pacote novo)", () => {
  assert.match(validarBordas('{"compilerOptions":{"paths":{"@/*":["src/*"]}}}', "", {})[0], /apelido de caminho novo/);
  assert.match(validarBordas("{}", "export default { resolve: { alias: {} } };", {})[0], /apelido de caminho novo/);
  assert.match(validarBordas("{}", "", { dependencies: { "@tanstack/react-table": "^1" } })[0], /pacote novo no fecho/);
  assert.deepEqual(validarBordas("{}", "", { dependencies: { react: "^19" } }), []);
  assert.deepEqual(montarFecho({ [paginaDeTeste]: 'import "./nao-existe"; import "./tela.css";' }).problemas, [
    `import sem destino no fecho: ${paginaDeTeste} -> ./nao-existe`,
  ]);
});

test("T-17 fronteira da biblioteca: censo e fecho cobrem as mesmas extensões de código", () => {
  for (const ext of EXTENSOES_CODIGO) {
    const arquivo = `frontend/src/components/acoes${ext}`;
    const { biblioteca } = montarFecho({ [paginaDeTeste]: "", [arquivo]: colunaComBotao });
    assert.deepEqual(compararTelas(congeladoVazio, { ...congeladoVazio, biblioteca }), [`acoes-na-linha-biblioteca: ${arquivo}`]);
  }
  const jsx = "frontend/src/components/acoes.jsx";
  const js = "frontend/src/components/acoes.js";
  const jsxMedido = montarFecho({ [paginaDeTeste]: 'import "../../components/acoes";', [jsx]: colunaComBotao });
  assert.deepEqual(jsxMedido.problemas, []);
  assert.deepEqual(compararTelas(congeladoVazio, { ...congeladoVazio, biblioteca: jsxMedido.biblioteca }), [`acoes-na-linha-biblioteca: ${jsx}`]);
  const jsMedido = montarFecho({ [paginaDeTeste]: "", [js]: colunaComBotao });
  assert.deepEqual(compararTelas(congeladoVazio, { ...congeladoVazio, biblioteca: jsMedido.biblioteca }), [`acoes-na-linha-biblioteca: ${js}`]);
  assert.deepEqual(montarFecho({ [paginaDeTeste]: 'import "../../lib/colunas";', "frontend/src/lib/colunas.jsx": colunaComBotao }), {
    problemas: [], acoes: true, biblioteca: [],
  });
  assert.deepEqual(montarFecho({ [paginaDeTeste]: 'import "./x.mjs";' }).problemas, [
    `extensão de import sem regra no fecho: ${paginaDeTeste} -> ./x.mjs`,
  ]);
  assert.deepEqual(montarFecho({ [paginaDeTeste]: 'import "./tela.css";' }), { problemas: [], acoes: false, biblioteca: [] });
});

test("T-16 fecho estrito segue os contratos da liberação e acusa uma ligação fora deles", () => {
  const pagina = "frontend/src/modules/patios/release/Tela.tsx";
  const adaptador = "frontend/src/modules/patios/release/release.adapter.ts";
  const contrato = "src/modules/release/release-document-requirements.ts";
  const regras = "src/modules/jurisdiction/jurisdiction.defaults.ts";
  const arquivos = {
    [pagina]: 'import "./release.adapter";',
    [adaptador]: 'import "../../../../../src/modules/release/release-document-requirements";',
    [contrato]: 'import type { Tipo } from "./apenas-tipo.js"; import "../jurisdiction/jurisdiction.defaults.js";',
    [regras]: colunaComBotao,
  };
  const destinos = new Set(Object.keys(arquivos));
  const problemas = new Set<string>();
  const ler = (arquivo: keyof typeof arquivos) => arquivos[arquivo];
  const fecho = fechoDeAcoes(pagina, destinos, ler, problemas);
  assert.deepEqual([...problemas], []);
  assert.ok(fecho.includes(regras), "as ações no destino transitivo precisam entrar no censo");
  assert.ok(avaliarTela([ler(regras)]).includes("acoes-na-linha"), "a fábrica de botão continua detectável");

  const novosProblemas = new Set<string>();
  fechoDeAcoes(pagina, destinos, (arquivo: keyof typeof arquivos) =>
    arquivo === regras ? 'import "./nao-declarado.js";' : ler(arquivo), novosProblemas);
  assert.deepEqual([...novosProblemas], [`import sem destino no fecho: ${regras} -> ./nao-declarado.js`]);
});

test("fecho estrito é obrigatório no gerador e na guarda", () => {
  const fonte = readFileSync(path.join(ROOT, "scripts/padrao-telas-census.mjs"), "utf8");
  assert.doesNotMatch(fonte, /verificarFecho/, "a fronteira estrita deve rodar sem precisar de flag");
});
