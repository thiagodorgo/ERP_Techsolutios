// B-PADRAO-00 — censo do padrão de telas (gerador da lista congelada + funções da catraca).
// B-PADRAO-TRAVA-b — as checagens estruturais usam a árvore do TypeScript do repositório.
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// O job do frontend na CI só instala frontend/node_modules: tenta o typescript da raiz e, se faltar, o do frontend.
function carregarTypescript() {
  try {
    return createRequire(new URL("../package.json", import.meta.url))("typescript");
  } catch (erro) {
    if (erro.code !== "MODULE_NOT_FOUND") throw erro;
    return createRequire(new URL("../frontend/package.json", import.meta.url))("typescript");
  }
}
const ts = carregarTypescript();

const SRC = "frontend/src";
const BIBLIOTECA = `${SRC}/components/`;
export const EXTENSOES_CODIGO = [".tsx", ".ts", ".jsx", ".js"];
const EXTENSOES_IGNORADAS = [".css", ".svg", ".png", ".json"];
const eCodigo = (arquivo) => EXTENSOES_CODIGO.includes(path.posix.extname(arquivo));
const INICIO_COR_FUNCIONAL = /\b(?:rgba?|hsla?)\(/gi;
const ARQUIVOS_TOKEN = new Set(["frontend/src/styles/tokens/tokens.css", "frontend/src/styles/marca.css"]);
export const HEX_RE = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;

export function normalizarHex(valor) {
  const minusculo = valor.toLowerCase();
  if (minusculo.length === 4) {
    const [, r, g, b] = minusculo;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return minusculo;
}

function contarValores(valores) {
  const contagem = {};
  for (const valor of valores) contagem[valor] = (contagem[valor] ?? 0) + 1;
  return contagem;
}

export function valoresHex(texto) {
  return contarValores((texto.match(HEX_RE) ?? []).map(normalizarHex));
}

// Cor formada SÓ por token (ex.: rgb(var(--surface-glass-navy-rgb)/94%)) é uso de token,
// não cor crua: o censo não a congela (a opacidade "/alpha" não é canal de cor). Cor literal
// com token no meio continua contada, porque sobra canal numérico depois de remover o var(...).
function corSoDeToken(normalizado) {
  let conteudo = normalizado.slice(normalizado.indexOf("(") + 1, normalizado.lastIndexOf(")"));
  // Remove o alpha de nível 0 (sintaxe moderna "… / A"): a opacidade não é canal de cor.
  let nivel = 0;
  for (let i = conteudo.length - 1; i >= 0; i--) {
    const caractere = conteudo[i];
    if (caractere === ")") nivel++;
    else if (caractere === "(") nivel--;
    else if (caractere === "/" && nivel === 0) { conteudo = conteudo.slice(0, i); break; }
  }
  // Remove as referências var(...) inteiras; o que sobra só pode ser separador (vírgula).
  const resto = conteudo.replace(/var\([^)]*\)/g, "");
  return conteudo.length > 0 && /^[,\s]*$/.test(resto);
}

function coresFuncionais(texto) {
  const cores = [];
  for (const inicio of texto.matchAll(INICIO_COR_FUNCIONAL)) {
    let nivel = 1;
    for (let fim = inicio.index + inicio[0].length; fim < texto.length; fim++) {
      if (texto[fim] === "(") nivel++;
      if (texto[fim] === ")" && --nivel === 0) {
        const normalizado = texto.slice(inicio.index, fim + 1).toLowerCase().replace(/\s/g, "");
        if (!corSoDeToken(normalizado)) cores.push(normalizado);
        break;
      }
    }
  }
  return cores;
}

export function valoresCor(texto) {
  return contarValores([
    ...(texto.match(HEX_RE) ?? []).map(normalizarHex),
    ...coresFuncionais(texto),
  ]);
}

export function listarFontes(raiz, relativo = SRC) {
  const saida = [];
  for (const nome of readdirSync(path.join(raiz, relativo))) {
    const rel = `${relativo}/${nome}`;
    if (statSync(path.join(raiz, rel)).isDirectory()) saida.push(...listarFontes(raiz, rel));
    else if (eCodigo(nome) || nome.endsWith(".css")) saida.push(rel);
  }
  return saida.sort();
}

export function resolverImportacao(de, especificador, existentes) {
  const base = path.posix.normalize(`${path.posix.dirname(de)}/${especificador}`);
  const candidatos = eCodigo(base) ? [base] : [
    ...EXTENSOES_CODIGO.map((ext) => base + ext),
    ...EXTENSOES_CODIGO.map((ext) => `${base}/index${ext}`),
  ];
  for (const candidato of candidatos) {
    if (existentes.has(candidato)) return candidato;
  }
  return null;
}

// O fecho segue os imports relativos DENTRO de frontend/src, menos a infraestrutura compartilhada
// (biblioteca, hooks, providers, shell, mocks, serviços e tipos globais, aparência): esses não são a tela.
export const DIRS_COMPARTILHADOS = [
  "frontend/src/brand/", "frontend/src/components/", "frontend/src/config/", "frontend/src/guards/",
  "frontend/src/hooks/", "frontend/src/layouts/", "frontend/src/lib/", "frontend/src/mocks/",
  "frontend/src/navigation/", "frontend/src/providers/", "frontend/src/services/", "frontend/src/styles/",
  "frontend/src/types/", "frontend/src/modules/appearance/",
];

function percorrer(no, visitar) {
  visitar(no);
  ts.forEachChild(no, (filho) => percorrer(filho, visitar));
}

function fonte(arquivo, texto) {
  // JS com JSX também precisa ser aceito pelo censo, independentemente da configuração do app.
  return ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

// O frontend usa estes contratos de domínio diretamente. O censo visita os
// destinos e continua reprovando qualquer ligação externa que não esteja declarada.
const CONTRATOS_COMPARTILHADOS = new Map([
  // Lista fechada das telas da Frota por perfil, a mesma do servidor.
  ["frontend/src/layouts/appSidebarNav.ts", new Map([
    ["../../../src/modules/core-saas/permissions/fleet-profile-policy", "src/modules/core-saas/permissions/fleet-profile-policy.ts"],
  ])],
  ["frontend/src/modules/checklists/checklist-collection.ts", new Map([
    ["../../../../src/modules/checklists/checklist.types", "src/modules/checklists/checklist.types.ts"],
  ])],
  ["frontend/src/modules/navigation/report-navigation.access.ts", new Map([
    ["../../../../src/modules/reports/billing/billing.access", "src/modules/reports/billing/billing.access.ts"],
  ])],
  ["frontend/src/modules/patios/release/release.adapter.ts", new Map([
    ["../../../../../src/modules/release/release-document-requirements", "src/modules/release/release-document-requirements.ts"],
  ])],
  // Regra pura do local do pedido, a mesma do servidor.
  ["frontend/src/modules/patios/requests/requests.adapter.ts", new Map([
    ["../../../../../src/modules/authority/authority-removal-text", "src/modules/authority/authority-removal-text.ts"],
  ])],
  ["src/modules/release/release-document-requirements.ts", new Map([
    ["../jurisdiction/jurisdiction.defaults.js", "src/modules/jurisdiction/jurisdiction.defaults.ts"],
  ])],
]);

function extrairImports(arvore) {
  const imports = new Set();
  const contrato = arvore.fileName.startsWith("src/");
  percorrer(arvore, (no) => {
    let especificador;
    if (ts.isImportDeclaration(no)) {
      if (contrato && no.importClause?.isTypeOnly) return;
      especificador = no.moduleSpecifier;
    }
    if (ts.isExportDeclaration(no)) {
      if (contrato && no.isTypeOnly) return;
      especificador = no.moduleSpecifier;
    }
    if (ts.isCallExpression(no) && (no.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (contrato && ts.isIdentifier(no.expression) && no.expression.text === "require"))) {
      especificador = no.arguments[0];
      if (contrato && (!especificador || !ts.isStringLiteralLike(especificador))) {
        imports.add(no.getText());
      }
    }
    if (especificador && ts.isStringLiteralLike(especificador) && (contrato || especificador.text.startsWith("."))) {
      imports.add(especificador.text);
    }
  });
  return imports;
}

function fecho(pagina, existentes, lerImports, parar, problemas) {
  const vistos = new Set([pagina]);
  const fila = [pagina];
  for (const atual of fila) {
    for (const esp of lerImports(atual)) {
      const ext = path.posix.extname(esp);
      const contrato = atual.startsWith("src/");
      if (!contrato && EXTENSOES_IGNORADAS.includes(ext)) continue;
      const destinoDeclarado = problemas && CONTRATOS_COMPARTILHADOS.get(atual)?.get(esp);
      const alvo = destinoDeclarado
        ? (existentes.has(destinoDeclarado) ? destinoDeclarado : null)
        : resolverImportacao(atual, esp, existentes);
      if (!alvo || (!alvo.startsWith(`${SRC}/`) && alvo !== destinoDeclarado)) {
        const motivo = ext && !eCodigo(esp) ? "extensão de import sem regra no fecho" : "import sem destino no fecho";
        problemas?.add(`${motivo}: ${atual} -> ${esp}`);
        continue;
      }
      if (!parar(alvo) && !vistos.has(alvo)) {
        vistos.add(alvo);
        fila.push(alvo);
      }
    }
  }
  return [...vistos].sort();
}

export function fechoDaTela(pagina, existentes, ler) {
  return fecho(pagina, existentes, (arquivo) => extrairImports(fonte(arquivo, ler(arquivo))),
    (arquivo) => DIRS_COMPARTILHADOS.some((dir) => arquivo.startsWith(dir)));
}

export function fechoDeAcoes(pagina, existentes, ler, problemas = new Set()) {
  return fecho(pagina, existentes, (arquivo) => extrairImports(fonte(arquivo, ler(arquivo))),
    (arquivo) => arquivo.startsWith(BIBLIOTECA), problemas);
}

// Títulos de estado do §7 usados pela aplicação. StatePanel exige título explícito.
const TITULOS_DE_ESTADO = new Set(["acesso não permitido", "dados desatualizados", "sem conexão"]);
const NOMES_DE_PECA = new Set(["Card", "Prop", "Chip", "KpiCard", "StatCard", "FilterChip", "StatusChip", "AnalyticCard"]);
const PECAS_DE_ESTADO = new Set(["StatePanel", "StaleDataBanner"]);
const ESTADOS_ANTIGOS = new Set(["EmptyState", "ErrorState"]);
const ETIQUETAS_DE_ACAO = new Set(["button", "Button", "IconButton", "a", "Link"]);

function desempacotar(no) {
  while (no && (ts.isParenthesizedExpression(no) || ts.isAsExpression(no) ||
      ts.isSatisfiesExpression(no) || ts.isTypeAssertionExpression(no))) no = no.expression;
  return no;
}

function temAcao(raiz) {
  let acao = false;
  percorrer(raiz, (no) => {
    if (!ts.isJsxOpeningElement(no) && !ts.isJsxSelfClosingElement(no)) return;
    acao ||= ETIQUETAS_DE_ACAO.has(no.tagName.getText()) ||
      no.attributes.properties.some((attr) => ts.isJsxAttribute(attr) && attr.name.getText() === "onClick");
  });
  return acao;
}

function tituloDeAcoes(no) {
  return no && ts.isStringLiteralLike(no) &&
    no.text.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase() === "acoes";
}

function colunaComAcao(no) {
  return no.properties.some((prop) => {
    if (!ts.isMethodDeclaration(prop) && !ts.isPropertyAssignment(prop)) return false;
    const chave = ts.isComputedPropertyName(prop.name) ? desempacotar(prop.name.expression) : prop.name;
    const nome = ts.isStringLiteralLike(chave) || (chave === prop.name && ts.isIdentifier(chave)) ? chave.text : undefined;
    if (ts.isMethodDeclaration(prop)) return ["render", "cell"].includes(nome) && !!prop.body && temAcao(prop.body);
    const valor = desempacotar(prop.initializer);
    if (["header", "title"].includes(nome)) return tituloDeAcoes(valor);
    return ["render", "cell"].includes(nome) && (ts.isArrowFunction(valor) || ts.isFunctionExpression(valor)) && temAcao(valor.body);
  });
}

// Exceção aprovada: a seleção financeira em lote fica em ReviewOldExpenses, byte a byte.
// Só a coluna select/Lançar com Checkbox e bloqueio de propagação entra; botões e outras ações continuam cobrados.
function selecaoFinanceiraEmLote(arquivo, no) {
  if (arquivo !== "frontend/src/modules/fleet/shared/ReviewOldExpenses.tsx") return false;
  const literal = (nome, valor) => no.properties.some((prop) => ts.isPropertyAssignment(prop) && prop.name.getText() === nome && ts.isStringLiteralLike(prop.initializer) && prop.initializer.text === valor);
  if (!literal("key", "select") || !literal("header", "Lançar")) return false;
  let checkbox = false;
  let outraAcao = false;
  percorrer(no, (item) => {
    if (!ts.isJsxOpeningElement(item) && !ts.isJsxSelfClosingElement(item)) return;
    const etiqueta = item.tagName.getText();
    checkbox ||= etiqueta === "Checkbox";
    outraAcao ||= ETIQUETAS_DE_ACAO.has(etiqueta);
    for (const attr of item.attributes.properties) {
      if (!ts.isJsxAttribute(attr) || attr.name.getText() !== "onClick") continue;
      const texto = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression?.getText() : "";
      outraAcao ||= !/^\(event\)\s*=>\s*event\.stopPropagation\(\)$/.test(texto ?? "");
    }
  });
  return checkbox && !outraAcao;
}

function textoDeEstado(no) {
  return ts.isStringLiteralLike(no) || ts.isJsxText(no) ||
    [ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail].includes(no.kind);
}

function atributoDeEstado(no, nomes) {
  for (let pai = no.parent; pai; pai = pai.parent) {
    if (ts.isJsxAttribute(pai)) return PECAS_DE_ESTADO.has(nomes.get(pai.parent.parent.tagName.getText()) ?? pai.parent.parent.tagName.getText());
  }
  return false;
}

function analisarArquivo(arquivo, arvore, existentes = new Set()) {
  const nomes = new Map();
  const objetosDeEstilo = new Set();
  const objetosExportados = new Set();
  const importsDeEstilo = new Map();
  const estilosUsados = new Set();
  let estadoAntigo = false;
  let componenteLocal = false;
  let acoes = false;

  for (const no of arvore.statements) {
    if (ts.isImportDeclaration(no) && ts.isStringLiteralLike(no.moduleSpecifier)) {
      const caminho = no.moduleSpecifier.text;
      const destino = resolverImportacao(arquivo, caminho, existentes);
      const importacaoBiblioteca = caminho.startsWith(".") &&
        (destino ?? path.posix.normalize(`${path.posix.dirname(arquivo)}/${caminho}`)).startsWith(BIBLIOTECA);
      const clausula = no.importClause;
      const bindings = clausula?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const entrada of bindings.elements) {
          const local = entrada.name.text;
          if (!destino && !importacaoBiblioteca && !clausula.isTypeOnly && !entrada.isTypeOnly) objetosDeEstilo.add(local);
          nomes.set(local, entrada.propertyName?.text ?? local);
          componenteLocal ||= !importacaoBiblioteca && NOMES_DE_PECA.has(local);
          if (destino && !clausula.isTypeOnly && !entrada.isTypeOnly) {
            importsDeEstilo.set(local, { destino, nome: entrada.propertyName?.text ?? local });
          }
        }
      }
      if (clausula?.name && !importacaoBiblioteca) objetosDeEstilo.add(clausula.name.text);
      if (clausula?.name) componenteLocal ||= !importacaoBiblioteca && NOMES_DE_PECA.has(clausula.name.text);
      if (bindings && ts.isNamespaceImport(bindings)) componenteLocal ||= !importacaoBiblioteca && NOMES_DE_PECA.has(bindings.name.text);
    }
    if (ts.isVariableStatement(no) && (no.declarationList.flags & ts.NodeFlags.Const)) {
      for (const decl of no.declarationList.declarations) {
        const valor = desempacotar(decl.initializer);
        if (ts.isIdentifier(decl.name) && valor && ts.isObjectLiteralExpression(valor)) {
          objetosDeEstilo.add(decl.name.text);
          if (no.modifiers?.some((modificador) => modificador.kind === ts.SyntaxKind.ExportKeyword)) {
            objetosExportados.add(decl.name.text);
          }
        }
      }
    }
  }

  percorrer(arvore, (no) => {
    if ((ts.isVariableDeclaration(no) || ts.isFunctionDeclaration(no) || ts.isClassDeclaration(no)) &&
        no.name && ts.isIdentifier(no.name)) componenteLocal ||= NOMES_DE_PECA.has(no.name.text);
    if (ts.isJsxOpeningElement(no) || ts.isJsxSelfClosingElement(no)) {
      const etiqueta = no.tagName.getText();
      estadoAntigo ||= ESTADOS_ANTIGOS.has(nomes.get(etiqueta) ?? etiqueta);
    }
    if (textoDeEstado(no) && TITULOS_DE_ESTADO.has(no.text.trim().toLowerCase())) {
      estadoAntigo ||= !atributoDeEstado(no, nomes);
    }
    if (ts.isObjectLiteralExpression(no)) acoes ||= colunaComAcao(no) && !selecaoFinanceiraEmLote(arquivo, no);
    if (ts.isJsxAttribute(no) && no.name.getText() === "style" && no.initializer && ts.isJsxExpression(no.initializer)) {
      const valor = desempacotar(no.initializer.expression);
      if (!valor) return;
      const referencias = ts.isObjectLiteralExpression(valor)
        ? valor.properties.filter(ts.isSpreadAssignment).map((prop) => desempacotar(prop.expression))
        : [valor];
      for (const referencia of referencias) {
        if (referencia && ts.isIdentifier(referencia)) estilosUsados.add(referencia.text);
      }
    }
  });
  return { estadoAntigo, componenteLocal, acoes, objetosDeEstilo, objetosExportados, importsDeEstilo, estilosUsados };
}

export const CHECAGENS = [
  ["header-ausente", (t) => !/<PageHeader\b/.test(t)],
  ["header-proprio", (t) => /className="page-heading/.test(t)],
  ["header-copiado", (t) => /pat-page-header__/.test(t)],
  ["kpi-popup", (t) => /ClickableKpiCard|KpiDetailModal/.test(t)],
  ["sem-acesso", (t) => !/tone="forbidden"/.test(t)],
  ["desatualizado", (t) => !/StaleDataBanner/.test(t)],
  ["vazio", (t) => !/tone="empty"/.test(t)],
  ["erro", (t) => !/tone="error"/.test(t)],
  ["carregando", (t) => !/pat-skel|<Skeleton\b/.test(t)],
  ["lista-sem-detalhe", (t) => /<DenseTable\b|<table\b|DenseListPagination/.test(t) && !/renderDetail=|<DenseExpandableRow|renderSummary=/.test(t)],
];

// D-DONO-2012-BESPOKE-REFERENCIA ("Vale a referência", 20/12): nestas rotas o layout é o da referência renderizada,
// então os códigos de LAYOUT não são dívida. Estados, cor e peça continuam cobrados. Isenção por rota nomeada.
export const BESPOKE_COM_REFERENCIA = [
  "/dispatch/console", "/operations/dispatches", "/platform/overview", "/platform/tenants/:tenantId",
];
// D-DONO-2811-MAPA-SEM-TITULO ("Sem título, como o seu desenho", 28/11): o mapa não tem cabeçalho visível (o h1 para
// leitor de tela continua). Só este código, só esta rota.
export const SEM_TITULO_VISIVEL = ["/operations/map"];
// B-PADRAO-ONDAS-WEB 3G — paradas honestas: telas só com aviso, sem fonte de dado nenhuma (o teste
// padrao-ondas-onda3g prova). Não há o que carregar, falhar, envelhecer ou recusar (o acesso é da rota).
export const PARADAS_HONESTAS = [
  "/platform/plans-modules", "/platform/audit", "/platform/apis",
];
export const CODIGOS_DE_DADOS = ["sem-acesso", "desatualizado", "erro", "carregando"];
export const CODIGOS_DE_LAYOUT = ["header-ausente", "header-proprio", "header-copiado", "acoes-na-linha", "kpi-popup", "lista-sem-detalhe"];

// Dispensados nominalmente: cada critério conserva os estados que continuam aplicáveis.
export const DISPENSAS_NOMINAIS = {
  "/work-orders/new": { codigos: ["vazio", "desatualizado"], motivo: "Formulário novo; mantém carga dos seletores, erro, recusa e envio." },
  "/patios/processos/qr/:code": { codigos: ["vazio", "desatualizado"], motivo: "Resolvedor que navega; mantém erro, não encontrado e recusa." },
  "/legacy-import/batches/:batchId/reconciliation": { codigos: ["desatualizado"], motivo: "Leitura única por carga, sem atualização de fundo; os demais estados continuam cobrados." },
};
// A folha de impressão tem composição própria. Só estes arquivos saem da contagem de estilos,
// nunca a tela consumidora ou os formulários que cadastram documentos; uma impressão nova continua na catraca.
export const ESTILOS_DE_IMPRESSAO = {
  "frontend/src/modules/patios/processes/components/documents/ExitDocumentPrint.tsx": "Documento de saída preservado; composição própria de impressão.",
  "frontend/src/modules/fleet/fines/components/PrintFineModal.tsx": "Impresso de multas preservado.",
  "frontend/src/modules/fleet/maintenance/components/PrintMaintenanceOrderModal.tsx": "Impresso de manutenção preservado.",
  "frontend/src/modules/patios/notifications/components/NotificacaoProprietarioDocument.tsx": "Documento de notificação.",
  "frontend/src/modules/patios/processes/components/DossiePrintDocument.tsx": "Documento do dossiê.",
  "frontend/src/modules/patios/release/components/ComprovanteLiberacao.tsx": "Comprovante de liberação.",
  "frontend/src/modules/patios/release/components/ReciboQuitacao.tsx": "Folha do recibo de quitação.",
  "frontend/src/modules/patios/settlement/components/ComprovanteLeilao.tsx": "Comprovante da liquidação.",
  "frontend/src/modules/process-reports/components/ProcessReportPrint.tsx": "Documento do relatório do processo.",
  "frontend/src/modules/patios/presentations/components/RepairTermPrint.tsx": "Termo de reparo e reapresentação.",
  "frontend/src/modules/audit/components/FinancialAdjustmentsPrint.tsx": "Folha da auditoria de ajustes.",
  "frontend/src/modules/work-orders/components/PrintWorkOrderModal.tsx": "Impressão da ordem de serviço.",
};

const ISENTAS_FORA_DO_SHELL = {
  "/login": "entrada antes da sessão",
  "/change-password": "troca de senha antes de entrar na organização",
  "/select-context": "seleção da organização antes do shell",
};

function totalEstilosDaTela(arquivos, analisar) {
  const estilos = new Set();
  const arquivosDaTela = new Set(arquivos);
  for (const arquivo of arquivosDaTela) {
    if (Object.hasOwn(ESTILOS_DE_IMPRESSAO, arquivo)) continue;
    const { objetosDeEstilo, importsDeEstilo, estilosUsados } = analisar(arquivo);
    for (const nome of estilosUsados) {
      if (objetosDeEstilo.has(nome)) {
        estilos.add(JSON.stringify([arquivo, nome]));
      }
      const importacao = importsDeEstilo.get(nome);
      if (importacao && !Object.hasOwn(ESTILOS_DE_IMPRESSAO, importacao.destino) && arquivosDaTela.has(importacao.destino) &&
          analisar(importacao.destino).objetosExportados.has(importacao.nome)) {
        estilos.add(JSON.stringify([importacao.destino, importacao.nome]));
      }
    }
  }
  return estilos.size;
}

function codigosDaTela(textos, analises, acoes, totalEstilos) {
  const junto = textos.join("\n");
  const codigos = CHECAGENS.filter(([, falha]) => falha(junto)).map(([codigo]) => codigo);
  if (analises.some((item) => item.estadoAntigo)) codigos.push("estado-antigo");
  if (analises.some((item) => item.componenteLocal)) codigos.push("componente-local");
  if (acoes) codigos.push("acoes-na-linha");
  if (totalEstilos > 0) codigos.push("estilo-local");
  return codigos;
}

export function aplicarIsencoes(rota, codigos) {
  return codigos.filter((codigo) => {
    if (DISPENSAS_NOMINAIS[rota]?.codigos.includes(codigo)) return false;
    if (Object.hasOwn(ISENTAS_FORA_DO_SHELL, rota)) return codigo === "componente-local";
    if (PARADAS_HONESTAS.includes(rota) && CODIGOS_DE_DADOS.includes(codigo)) return false;
    if (BESPOKE_COM_REFERENCIA.includes(rota) && CODIGOS_DE_LAYOUT.includes(codigo)) return false;
    return codigo !== "header-ausente" || !SEM_TITULO_VISIVEL.includes(rota);
  });
}

export function avaliarTela(textos, arquivo = `${SRC}/modules/exemplo/Tela.tsx`) {
  const analises = textos.map((texto) => analisarArquivo(arquivo, fonte(arquivo, texto)));
  const totalEstilos = Object.hasOwn(ESTILOS_DE_IMPRESSAO, arquivo) ? 0 : totalEstilosDaTela(analises.map((_, indice) => indice), (indice) => analises[indice]);
  return codigosDaTela(textos, analises, analises.some((item) => item.acoes), totalEstilos);
}

export function mapearRotas(fonteApp, existentes) {
  const importacoes = new Map();
  for (const m of fonteApp.matchAll(/import\s+\{([^}]+)\}\s+from\s+"(\.[^"]+)"/g)) {
    const alvo = resolverImportacao("frontend/src/App.tsx", m[2], existentes);
    for (const nome of m[1].split(",")) {
      const limpo = nome.trim().replace(/^type\s+/, "");
      if (limpo && alvo) importacoes.set(limpo, alvo);
    }
  }
  for (const m of fonteApp.matchAll(/const\s+(\w+)\s*=\s*lazy\(\(\)\s*=>\s*import\("(\.[^"]+)"\)/g)) {
    const alvo = resolverImportacao("frontend/src/App.tsx", m[2], existentes);
    if (alvo) importacoes.set(m[1], alvo);
  }
  const paginasDeRotas = new Map(importacoes);
  for (const declaracao of fonte("App.tsx", fonteApp).statements) {
    if (!ts.isFunctionDeclaration(declaracao) || !declaracao.name?.text.endsWith("Route") || !declaracao.body) continue;
    for (const [, nome] of declaracao.body.getText().matchAll(/<([A-Z]\w*Page)\b/g)) {
      if (!importacoes.has(nome)) continue;
      paginasDeRotas.set(declaracao.name.text, importacoes.get(nome));
      break;
    }
  }
  const rotas = [];
  for (const pedaco of fonteApp.split(/<Route\b/).slice(1)) {
    const rota = pedaco.match(/path="([^"]+)"/);
    if (!rota || rota[1] === "*" || /<Navigate\b/.test(pedaco)) continue;
    let pagina = null;
    for (const m of pedaco.matchAll(/<([A-Z]\w*(?:Page|Route))\b/g)) {
      if (paginasDeRotas.has(m[1])) { pagina = paginasDeRotas.get(m[1]); break; }
    }
    const destino = pedaco.match(/\{\/\* destino: ([A-Z]\w*Page) \*\/\}/)?.[1];
    rotas.push({ rota: rota[1], pagina: pagina ?? paginasDeRotas.get(destino) ?? null });
  }
  return rotas;
}

// Dependências medidas em frontend/package.json. Nenhuma fabrica colunas do produto.
const PACOTES_CONHECIDOS = new Set([
  "@vitejs/plugin-react", "lucide-react", "maplibre-gl", "qrcode.react", "react", "react-dom", "react-router-dom", "vite",
]);

export function validarBordas(tsconfig, vite, pacote) {
  const problemas = [];
  const config = ts.parseConfigFileTextToJson("tsconfig.json", tsconfig);
  if (config.error) problemas.push("tsconfig inválido no fecho de ações");
  const opcoes = config.config?.compilerOptions ?? {};
  let temAlias = Object.hasOwn(opcoes, "paths") || Object.hasOwn(opcoes, "baseUrl");
  percorrer(fonte("vite.config.ts", vite), (no) => {
    if (ts.isPropertyAssignment(no) && no.name.getText().replace(/^['"]|['"]$/g, "") === "alias") temAlias = true;
  });
  if (temAlias) problemas.push("apelido de caminho novo: ensine o fecho antes");
  for (const dependencia of Object.keys(pacote.dependencies ?? {})) {
    if (!PACOTES_CONHECIDOS.has(dependencia)) problemas.push(`pacote novo no fecho de ações: ${dependencia}`);
  }
  return problemas;
}

export function varrerAcoesBiblioteca(raiz, arquivos = listarFontes(raiz), ler = (arquivo) => readFileSync(path.join(raiz, arquivo), "utf8")) {
  return arquivos.filter((arquivo) => arquivo.startsWith(BIBLIOTECA) && eCodigo(arquivo) &&
    analisarArquivo(arquivo, fonte(arquivo, ler(arquivo))).acoes);
}

export function varrerTelas(raiz, fontes = listarFontes(raiz), ler = (arquivo) => readFileSync(path.join(raiz, arquivo), "utf8")) {
  const arquivos = fontes.filter(eCodigo);
  const existentes = new Set(arquivos);
  for (const destinos of CONTRATOS_COMPARTILHADOS.values()) {
    for (const destino of destinos.values()) {
      if (existsSync(path.join(raiz, destino))) existentes.add(destino);
    }
  }
  const cache = new Map();
  const analisar = (arquivo) => {
    if (!cache.has(arquivo)) {
      const texto = ler(arquivo);
      const arvore = fonte(arquivo, texto);
      cache.set(arquivo, { texto, imports: extrairImports(arvore), ...analisarArquivo(arquivo, arvore, existentes) });
    }
    return cache.get(arquivo);
  };
  const rotas = mapearRotas(ler(`${SRC}/App.tsx`), existentes);
  const semPagina = rotas.filter((r) => !r.pagina).map((r) => r.rota);
  if (semPagina.length) throw new Error(`rotas sem página mapeada: ${semPagina.join(", ")}`);
  const bordas = validarBordas(ler("frontend/tsconfig.json"), ler("frontend/vite.config.ts"), JSON.parse(ler("frontend/package.json")));
  if (bordas.length) throw new Error(bordas.join("\n"));
  const problemas = new Set();
  const lerImports = (arquivo) => analisar(arquivo).imports;
  const telas = {};
  const estiloLocal = {};
  for (const { rota, pagina } of rotas) {
    const arquivosDaTela = fecho(pagina, existentes, lerImports, (arquivo) => DIRS_COMPARTILHADOS.some((dir) => arquivo.startsWith(dir)));
    const arquivosDeAcoes = fecho(pagina, existentes, lerImports, (arquivo) => arquivo.startsWith(BIBLIOTECA), problemas);
    const analises = arquivosDaTela.map(analisar);
    const acoes = arquivosDeAcoes.some((arquivo) => analisar(arquivo).acoes);
    const totalEstilos = totalEstilosDaTela(arquivosDaTela, analisar);
    const codigos = aplicarIsencoes(rota, codigosDaTela(analises.map(({ texto }) => texto), analises, acoes, totalEstilos));
    if (codigos.length) telas[rota] = codigos;
    if (codigos.includes("estilo-local")) estiloLocal[rota] = totalEstilos;
  }
  if (problemas.size) throw new Error([...problemas].sort().join("\n"));
  return { rotasTotal: rotas.length, telas, estiloLocal, biblioteca: varrerAcoesBiblioteca(raiz, arquivos, ler) };
}

export function contarHex(texto) {
  return (texto.match(HEX_RE) ?? []).length;
}

export function varrerCores(raiz) {
  const arquivos = listarFontes(raiz);
  const cores = {};
  for (const arquivo of arquivos) {
    if (ARQUIVOS_TOKEN.has(arquivo)) continue;
    const valores = valoresCor(readFileSync(path.join(raiz, arquivo), "utf8"));
    if (Object.keys(valores).length) cores[arquivo] = valores;
  }
  return { arquivosTotal: arquivos.length, cores };
}

export function varrerTokens(raiz) {
  const definidos = new Set();
  const usos = new Map();
  for (const arquivo of listarFontes(raiz)) {
    const texto = readFileSync(path.join(raiz, arquivo), "utf8");
    if (arquivo.endsWith(".css")) {
      const css = texto.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, nome] of css.matchAll(/(?:^|[;{])\s*(--[\w-]+)\s*:/gm)) definidos.add(nome);
    } else {
      percorrer(fonte(arquivo, texto), (no) => {
        if (ts.isPropertyAssignment(no) && ts.isStringLiteral(no.name) && /^--[\w-]+$/.test(no.name.text)) definidos.add(no.name.text);
      });
    }
    for (const [, nome] of texto.matchAll(/\bvar\(\s*(--[\w-]+)\s*[,)]/g)) {
      const arquivos = usos.get(nome) ?? new Set();
      arquivos.add(arquivo);
      usos.set(nome, arquivos);
    }
  }
  return { tokens: Object.fromEntries(
    [...usos].sort(([a], [b]) => a.localeCompare(b)).filter(([nome]) => !definidos.has(nome))
      .map(([nome, arquivos]) => [nome, [...arquivos].sort()]),
  ) };
}

export function compararTokens(congelado, atual) {
  return Object.entries(atual.tokens).flatMap(([nome, arquivos]) => arquivos
    .filter((arquivo) => !(congelado.tokens[nome] ?? []).includes(arquivo))
    .map((arquivo) => `token sem definição: ${nome} em ${arquivo}`));
}

export function compararTelas(congelado, atual) {
  const problemas = [];
  if (atual.rotasTotal < congelado.rotasTotal) problemas.push(`piso de rotas violado: ${atual.rotasTotal} < ${congelado.rotasTotal}`);
  for (const [rota, codigos] of Object.entries(atual.telas)) {
    if (!Object.hasOwn(congelado.telas, rota)) {
      problemas.push(`tela nova fora do padrão: ${rota} (${codigos.join(", ")})`);
      continue;
    }
    const novos = codigos.filter((c) => !congelado.telas[rota].includes(c));
    if (novos.length) problemas.push(`regressão em ${rota}: ${novos.join(", ")}`);
  }
  for (const [rota, codigos] of Object.entries(congelado.telas)) {
    const resolvidos = codigos.filter((codigo) => !(atual.telas[rota] ?? []).includes(codigo));
    if (resolvidos.length) problemas.push(`ganho solto em ${rota}: ${resolvidos.join(", ")} — regenere a lista`);
  }
  const estilosAnteriores = congelado.estiloLocal ?? {};
  const estilosAtuais = atual.estiloLocal ?? {};
  for (const rota of new Set([...Object.keys(estilosAnteriores), ...Object.keys(estilosAtuais)])) {
    const antes = estilosAnteriores[rota] ?? 0;
    const depois = estilosAtuais[rota] ?? 0;
    if (depois > antes) problemas.push(`regressão em ${rota}: estilo-local ${antes} -> ${depois}`);
    if (depois < antes) problemas.push(`ganho solto em ${rota}: estilo-local ${antes} -> ${depois} — regenere a lista`);
  }
  const bibliotecaAnterior = new Set(congelado.biblioteca ?? []);
  const bibliotecaAtual = new Set(atual.biblioteca ?? []);
  for (const arquivo of bibliotecaAtual) {
    if (!bibliotecaAnterior.has(arquivo)) problemas.push(`acoes-na-linha-biblioteca: ${arquivo}`);
  }
  for (const arquivo of bibliotecaAnterior) {
    if (!bibliotecaAtual.has(arquivo)) problemas.push(`ganho solto em ${arquivo}: acoes-na-linha-biblioteca — regenere a lista`);
  }
  return problemas;
}

export function entradasMortasTelas(congelado, rotasAtuais) {
  return Object.keys(congelado.telas).filter((r) => !rotasAtuais.has(r));
}

export function compararCores(congelado, atual) {
  const problemas = [];
  if (atual.arquivosTotal < congelado.arquivosTotal) problemas.push(`piso de arquivos violado: ${atual.arquivosTotal} < ${congelado.arquivosTotal}`);
  for (const [arquivo, valores] of Object.entries(atual.cores)) {
    const n = Object.values(valores).reduce((a, b) => a + b, 0);
    if (!Object.hasOwn(congelado.cores, arquivo)) {
      problemas.push(`arquivo novo com cor fora de token: ${arquivo} (${n})`);
      continue;
    }
    for (const [valor, qtd] of Object.entries(valores)) {
      if (!Object.hasOwn(congelado.cores[arquivo], valor)) {
        problemas.push(`cor nova em ${arquivo}: ${valor} (${qtd})`);
        continue;
      }
      if (qtd > congelado.cores[arquivo][valor]) problemas.push(`regressão de cor em ${arquivo}: ${valor} ${congelado.cores[arquivo][valor]} -> ${qtd}`);
    }
  }
  return problemas;
}

export function entradasMortasCores(congelado, atuais) {
  return Object.keys(congelado.cores).filter((a) => !Object.hasOwn(atuais, a));
}

function main() {
  const argv = process.argv.slice(2);
  const raiz = argv.includes("--root") ? argv[argv.indexOf("--root") + 1] : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const saida = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : path.join(raiz, "tests/fixtures");
  const telas = varrerTelas(raiz);
  const cores = varrerCores(raiz);
  const tokens = varrerTokens(raiz);
  mkdirSync(saida, { recursive: true });
  writeFileSync(path.join(saida, "padrao-telas-telas-fora.json"), `${JSON.stringify({ geradoPor: "scripts/padrao-telas-census.mjs", ...telas }, null, 2)}\n`);
  writeFileSync(path.join(saida, "padrao-telas-cores.json"), `${JSON.stringify({ geradoPor: "scripts/padrao-telas-census.mjs", versao: 3, ...cores }, null, 2)}\n`);
  writeFileSync(path.join(saida, "padrao-telas-tokens.json"), `${JSON.stringify({ geradoPor: "scripts/padrao-telas-census.mjs", ...tokens }, null, 2)}\n`);
  console.log(`[padrao-telas-census] rotas=${telas.rotasTotal} telasFora=${Object.keys(telas.telas).length} arquivos=${cores.arquivosTotal} arquivosComCor=${Object.keys(cores.cores).length} coresTotal=${Object.values(cores.cores).reduce((a, valores) => a + Object.values(valores).reduce((x, y) => x + y, 0), 0)}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "padrao-telas-census.mjs") main();
