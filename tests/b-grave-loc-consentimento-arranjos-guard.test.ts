import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

// B-GRAVE-LOC-CONSENTIMENTO (em-loc-q4-869, E5) — CATRACA DOS ARRANJOS QUE CRIAM PERFIL COM CONSENTIMENTO.
//
// Varre `tests/` e `frontend/tests/` por SUPERFÍCIE DE CRIAÇÃO de perfil de operador: `create(` do serviço,
// a rota de coleção `/api/v1/operator-profiles` (literal ou atrás de `const NOME = "..."`) e a janela de cada
// chamada até o `;` de profundidade 0. R1 flagra chave de consentimento com valor diferente de false/undefined/null
// na janela de uma âncora de criação; R2 flagra spread SÓ no objeto `body:` da janela de uma âncora de rota.
// Compara o resultado com a allowlist congelada `ARRANJOS_DECLARADOS`: arranjo NOVO fora da allowlist deixa a
// guarda vermelha, e entrada da allowlist que o código já não tem também (a lista só encolhe junto com o código).
//
// Limite declarado: guarda de FORMA sobre a superfície de criação; não cobre INSERT direto em SQL, o double do
// demo-isolado-motor nem fixture de leitura. A prova da propriedade é a execução: T-01..T-07, T-F1 e a telemetria.

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

type Regra = "R1" | "R2";
type Arranjo = {
  readonly arquivo: string;
  readonly regra: Regra;
  readonly texto: string;
  readonly motivo: string;
  readonly pendencia: string | null;
};

// A própria guarda cita os trechos de criação como DADO (allowlist); o scanner os acharia dentro das strings
// literais e a guarda nunca fecharia (auto-achado). Molde: FORA_DA_R1 de tests/b-o6r-12-regime-census.test.ts.
export const FORA_DO_CENSO: Readonly<Record<string, string>> = {
  "tests/b-grave-loc-consentimento-arranjos-guard.test.ts":
    "a própria guarda: a allowlist cita os trechos de criação como dado e o scanner os acharia na string literal (auto-achado)",
};

export const ARRANJOS_DECLARADOS: readonly Arranjo[] = [
  {
    arquivo: "tests/b-ens-p-operadores-escolha.test.ts",
    regra: "R1",
    texto: "const ana = await repository.create({",
    motivo: "dado de teste direto no repositório em memória, sem rota nem serviço: o teste afirma que o rastreamento não sai na lista curta",
    pendencia: null,
  },
  {
    arquivo: "tests/b-ens-p-operadores-escolha.test.ts",
    regra: "R1",
    texto: 'await repository.create({ tenantId: randomUUID(), userId: randomUUID(), fullName: "Ana de Outra Organização", trackingConsent: true, isActive: true });',
    motivo: "dado de teste direto no repositório em memória, sem rota nem serviço: o teste afirma que a outra organização não aparece",
    pendencia: null,
  },
  {
    arquivo: "tests/b-grave-loc-consentimento-create-db.test.ts",
    regra: "R1",
    texto: "const refused = await requestJson(h.baseUrl, ROUTE, {",
    motivo: "recusa intencional da guarda na rota real (T-06 e T-07, l.168 e 188); o teste afirma 422 e 0 linha",
    pendencia: null,
  },
  {
    arquivo: "tests/b-grave-loc-consentimento-create.test.ts",
    regra: "R1",
    texto: "() => svc.create(ctx, { user_id: profileUserId, tracking_consent: true }),",
    motivo: "recusa intencional por nao-titular (T-01 e T-05, l.39 e 95); o teste afirma 422 holder_only",
    pendencia: null,
  },
  {
    arquivo: "tests/b-grave-loc-consentimento-create.test.ts",
    regra: "R1",
    texto: "() => svc.create(ctx, { user_id: ctx.userId, tracking_consent: true }),",
    motivo: "recusa intencional pelo titular (T-02, l.54); o teste afirma 422 app_only",
    pendencia: null,
  },
  {
    arquivo: "tests/b-grave-loc-consentimento-create.test.ts",
    regra: "R1",
    texto: "() => svc.create(ctx, { user_id: profileUserId, trackingConsent: true }),",
    motivo: "recusa intencional na grafia camelCase (T-04, l.79)",
    pendencia: null,
  },
  {
    arquivo: "tests/bloc-gate-aceite-do-aviso.test.ts",
    regra: "R1",
    texto: 'const response = await harness.request("/api/v1/operator-profiles", harness.admin, "POST", {',
    motivo: "helper com parâmetro booleano; os 4 callers (l.100, 120, 136, 151) passam false. O aceite do titular entra pela rota do app",
    pendencia: null,
  },
  {
    arquivo: "tests/operator-profiles.test.ts",
    regra: "R1",
    texto: "() => svc.create(ctx, { user_id: profileUserId, tracking_consent: true }),",
    motivo: "recusa intencional do teste positivo reescrito (l.43); afirma 422 holder_only e perfil inexistente",
    pendencia: null,
  },
  {
    arquivo: "tests/stock-custody.test.ts",
    regra: "R2",
    texto: 'const created = await requestJson(baseUrl, "/api/v1/operator-profiles", {',
    motivo: "spread no corpo do create; nenhum caller manda consentimento (o único com corpo, l.400, manda full_name e cnh_number)",
    pendencia: null,
  },
];

export const REGRAS: Readonly<Record<Regra, RegExp>> = {
  // R1 — chave de consentimento com valor diferente de false/undefined/null. O lookahead vem DEPOIS dos
  // dois-pontos, com \s* dentro dele (armadilha R-a): a forma com \s* antes retrocede e dá falso positivo.
  R1: /(?:tracking_consent|trackingConsent)\s*:(?!\s*(?:false|undefined|null)\b)/,
  // R2 — spread de identificador (`...body`) SÓ no objeto body da chamada por rota (armadilha R-d).
  R2: /\.\.\.[A-Za-z_$]/,
};

const ROTA_LITERAL = /(["'`])\/api\/v1\/operator-profiles\1/g;
const CRIACAO = /\bcreate\s*\(/g;
const ALIAS_DECL = /const\s+([A-Za-z_$][\w$]*)\s*=\s*(["'`])\/api\/v1\/operator-profiles\2/g;

function escaparRegex(trecho: string): string {
  return trecho.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function listarTestes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, dir))) {
    const relative = `${dir}/${entry}`;
    if (statSync(path.join(ROOT, relative)).isDirectory()) out.push(...listarTestes(relative));
    else if (relative.endsWith(".ts") || relative.endsWith(".tsx")) out.push(relative);
  }
  return out.sort();
}

// Do índice da âncora até o primeiro `;` com profundidade <= 0, contando pares de parênteses, chaves e
// colchetes, com teto de 4000 caracteres (armadilha R-b: não fechar no primeiro grupo).
function extrairJanela(texto: string, indice: number): string {
  const max = Math.min(indice + 4000, texto.length);
  let profundidade = 0;
  for (let i = indice; i < max; i += 1) {
    const ch = texto[i]!;
    if (ch === "(" || ch === "{" || ch === "[") profundidade += 1;
    else if (ch === ")" || ch === "}" || ch === "]") profundidade -= 1;
    else if (ch === ";" && profundidade <= 0) return texto.slice(indice, i);
  }
  return texto.slice(indice, max);
}

function objetoBalanceado(texto: string, indice: number): string | undefined {
  let i = indice;
  while (i < texto.length && /\s/.test(texto[i]!)) i += 1;
  if (texto[i] !== "{") return undefined;
  let profundidade = 0;
  for (let j = i; j < texto.length; j += 1) {
    const ch = texto[j]!;
    if (ch === "{") profundidade += 1;
    else if (ch === "}") {
      profundidade -= 1;
      if (profundidade === 0) return texto.slice(i, j + 1);
    }
  }
  return undefined;
}

function ultimoObjetoProfundidade0(janela: string): string | undefined {
  let candidato: string | undefined;
  let chaves = 0;
  let inicio = -1;
  for (let i = 0; i < janela.length; i += 1) {
    const ch = janela[i]!;
    if (ch === "{") {
      if (chaves === 0) inicio = i;
      chaves += 1;
    } else if (ch === "}") {
      chaves -= 1;
      if (chaves === 0 && inicio >= 0) candidato = janela.slice(inicio, i + 1);
    }
  }
  return candidato;
}

// O objeto balanceado depois de `body:`; sem `body:`, o último objeto de profundidade 0 da janela.
function objetoDoBody(janela: string): string | undefined {
  const idx = janela.indexOf("body:");
  if (idx >= 0) return objetoBalanceado(janela, idx + "body:".length);
  return ultimoObjetoProfundidade0(janela);
}

function linhaDo(texto: string, indice: number): string {
  const inicio = texto.lastIndexOf("\n", indice - 1) + 1;
  let fim = texto.indexOf("\n", indice);
  if (fim === -1) fim = texto.length;
  const linha = texto.slice(inicio, fim).trim();
  if (linha.startsWith("//") || linha.startsWith("*") || linha.startsWith("/*")) return "";
  return linha;
}

function aliasesDe(texto: string): string[] {
  const nomes: string[] = [];
  for (const m of texto.matchAll(ALIAS_DECL)) nomes.push(m[1]!);
  return [...new Set(nomes)];
}

function varrerArquivo(
  registrar: (arquivo: string, regra: Regra, texto: string) => void,
  arquivo: string,
  texto: string,
  aliases: string[],
): void {
  for (const m of texto.matchAll(CRIACAO)) {
    const linha = linhaDo(texto, m.index);
    if (!linha) continue;
    if (REGRAS.R1.test(extrairJanela(texto, m.index))) registrar(arquivo, "R1", linha);
  }
  for (const m of texto.matchAll(ROTA_LITERAL)) {
    const linha = linhaDo(texto, m.index);
    if (!linha) continue;
    const janela = extrairJanela(texto, m.index);
    if (REGRAS.R1.test(janela)) registrar(arquivo, "R1", linha);
    const body = objetoDoBody(janela);
    if (body !== undefined && REGRAS.R2.test(body)) registrar(arquivo, "R2", linha);
  }
  for (const alias of aliases) {
    const re = new RegExp(`\\b${escaparRegex(alias)}\\b`, "g");
    for (const m of texto.matchAll(re)) {
      const linha = linhaDo(texto, m.index);
      if (!linha) continue;
      const janela = extrairJanela(texto, m.index);
      if (REGRAS.R1.test(janela)) registrar(arquivo, "R1", linha);
      const body = objetoDoBody(janela);
      if (body !== undefined && REGRAS.R2.test(body)) registrar(arquivo, "R2", linha);
    }
  }
}

export function varrerSuperficies(): Array<{ arquivo: string; regra: Regra; texto: string }> {
  const achados = new Map<string, { arquivo: string; regra: Regra; texto: string }>();
  const registrar = (arquivo: string, regra: Regra, texto: string): void => {
    const chave = `${arquivo} | ${regra} | ${texto}`;
    if (!achados.has(chave)) achados.set(chave, { arquivo, regra, texto });
  };
  for (const arquivo of listarTestes("tests")) {
    if (arquivo in FORA_DO_CENSO) continue;
    varrerArquivo(registrar, arquivo, read(arquivo), aliasesDe(read(arquivo)));
  }
  for (const arquivo of listarTestes("frontend/tests")) {
    varrerArquivo(registrar, arquivo, read(arquivo), aliasesDe(read(arquivo)));
  }
  return [...achados.values()].sort((a, b) => `${a.arquivo}|${a.regra}|${a.texto}`.localeCompare(`${b.arquivo}|${b.regra}|${b.texto}`));
}

const chave = (item: { arquivo: string; regra: string; texto: string }): string => `${item.arquivo} | ${item.regra} | ${item.texto}`;

test("censo de arranjos: a varredura R1-R2 dá exatamente ARRANJOS_DECLARADOS", () => {
  const achados = varrerSuperficies().map(chave).sort();
  const esperado = ARRANJOS_DECLARADOS.map(chave).sort();
  assert.deepEqual(
    achados,
    esperado,
    "arranjo de criação com consentimento fora da allowlist (ou allowlist com entrada que o código já não tem)",
  );
});

test("censo de arranjos: toda entrada declarada tem motivo e arquivo existente", () => {
  for (const arranjo of ARRANJOS_DECLARADOS) {
    assert.ok(arranjo.motivo.length > 0, `${chave(arranjo)} sem motivo`);
    assert.ok(
      existsSync(path.join(ROOT, arranjo.arquivo)),
      `${chave(arranjo)} aponta arquivo inexistente (${arranjo.arquivo})`,
    );
    assert.equal(arranjo.pendencia, null, `${chave(arranjo)} com pendência inesperada`);
  }
});