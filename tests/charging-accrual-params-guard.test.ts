import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-LEG-M03-03a — T-05/A-06 do plano v3: GUARDA DE FONTE do construtor único dos parâmetros do motor.
//
// R-6 fecha com "todo ponto que chama o motor monta os parâmetros por UMA função, buildAccrualParams(ctx, asOf)".
// O motivo é dinheiro: os quatro termos do retrato (as duas regras de data, a franquia F e o teto C do item diária)
// só chegam ao motor se quem monta AccrualParams os copiar. Um ponto que montar o objeto à mão compila, passa nos
// testes do motor puro e cobra SEM franquia, SEM teto do item ou SEM a regra de data — silêncio, não erro.
//
//   (i)   nenhum arquivo de src/** que importe o motor tem propriedade `t0:` (objeto de parâmetros montado à mão);
//   (ii)  todo call site de summarizeAccrual/computeDuePeriods em src/** recebe o argumento de buildAccrualParams —
//         inline, ou por identificador declarado no mesmo arquivo como `const X = buildAccrualParams(`;
//   (iii) buildAccrualParams é definido UMA vez, no motor;
//   (iv)  o elenco de arquivos que chamam o motor é o medido (a guarda não zerou por rename/refactor silencioso).
//
// ALCANCE DECLARADO: src/** em .ts. Comentários são removidos antes da varredura (charge.service.ts cita o motor num
// comentário, e comentário não é call site). Testes ficam fora do alcance: eles exercitam o motor puro de propósito.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const MOTOR = "src/modules/charging/charge.accrual.ts";
const MOTOR_FUNCTIONS = ["summarizeAccrual", "computeDuePeriods"] as const;

// Medido na fatia 03a (git grep -n -E "(summarizeAccrual|computeDuePeriods)\(" -- src): 6 call sites em
// charge.service.ts, 2 em charge.repository.ts, 2 em charge-prisma.repository.ts.
const CALL_SITES_MIN = 10;
const MOTOR_CALLERS: readonly string[] = [
  // Diárias encerradas no dia da venda (e3a512cd9): auctionDailiesAfterStop separa as diárias posteriores ao corte pelo
  // MOTOR, com computeDuePeriods(buildAccrualParams({ ...context }, stop)); nenhum parâmetro é montado à mão.
  "src/modules/auction/auction.repository.ts",
  "src/modules/charging/charge-prisma.repository.ts",
  "src/modules/charging/charge.repository.ts",
  "src/modules/charging/charge.service.ts",
  "src/modules/charging/charge.settlement-core.ts",
  // B-LEG-M13-03 F1: o leitor READ-ONLY do estoque em custódia é o 4º chamador — `stockDays` monta os
  // parâmetros por buildAccrualParams e chama summarizeAccrual, como o plano §3.1/Emenda C747 F2 exigem.
  "src/modules/charging/charge.stock.ts",
  // B-LEG-M03-CONFERENCIA-PERIODO F2: a revisão da conferência do sistema antigo mostra o efeito pelo MOTOR, nunca por conta
  // própria — as diárias que o ERP cobraria (dto) e o último dia do teto (validators), ambos por buildAccrualParams.
  "src/modules/release/legacy-billed-period-check.dto.ts",
  "src/modules/release/legacy-billed-period-check.validators.ts",
  "src/modules/release/legacy-billed-period-evidence.ts",
];

function relative(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...sourceFiles(full));
    else if (entry.endsWith(".ts")) files.push(full);
  }
  return files;
}

// Remove comentários preservando as quebras de linha (a linha reportada no achado continua sendo a linha real).
function withoutComments(content: string): string {
  let out = "";
  let index = 0;
  let state: "code" | "line" | "block" | "quote" | "template" = "code";
  let quoteChar = "";
  while (index < content.length) {
    const ch = content[index]!;
    const next = content[index + 1] ?? "";
    if (state === "code") {
      if (ch === "/" && next === "/") { state = "line"; out += "  "; index += 2; continue; }
      if (ch === "/" && next === "*") { state = "block"; out += "  "; index += 2; continue; }
      if (ch === '"' || ch === "'") { state = "quote"; quoteChar = ch; out += ch; index += 1; continue; }
      if (ch === "`") { state = "template"; out += ch; index += 1; continue; }
      out += ch; index += 1; continue;
    }
    if (state === "line") {
      if (ch === "\n") { state = "code"; out += "\n"; } else out += " ";
      index += 1; continue;
    }
    if (state === "block") {
      if (ch === "*" && next === "/") { state = "code"; out += "  "; index += 2; continue; }
      out += ch === "\n" ? "\n" : " "; index += 1; continue;
    }
    out += ch;
    if (ch === "\\") { out += next; index += 2; continue; }
    if ((state === "quote" && ch === quoteChar) || (state === "template" && ch === "`")) state = "code";
    index += 1;
  }
  return out;
}

function lineOf(content: string, index: number): number {
  return content.slice(0, index).split("\n").length;
}

// Argumento balanceado de uma chamada cujo "(" está em `open`.
function argumentOf(content: string, open: number): string {
  let depth = 0;
  for (let i = open; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return content.slice(open + 1, i).trim();
    }
  }
  throw new Error(`chamada sem fechamento a partir do índice ${open}`);
}

type CallSite = { readonly file: string; readonly line: number; readonly fn: string; readonly arg: string };

function readSources(): Map<string, string> {
  const sources = new Map<string, string>();
  for (const file of sourceFiles(SRC)) sources.set(relative(file), withoutComments(readFileSync(file, "utf8")));
  return sources;
}

function callSites(sources: Map<string, string>): CallSite[] {
  const sites: CallSite[] = [];
  for (const [file, content] of sources) {
    if (file === MOTOR) continue; // computeDuePeriods chama summarizeAccrual dentro do próprio motor
    for (const fn of MOTOR_FUNCTIONS) {
      const re = new RegExp(`\\b${fn}\\s*\\(`, "g");
      let match: RegExpExecArray | null;
      while ((match = re.exec(content)) !== null) {
        const open = match.index + match[0].length - 1;
        sites.push({ file, line: lineOf(content, match.index), fn, arg: argumentOf(content, open) });
      }
    }
  }
  return sites.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b)));
}

test("T-05/A-06 (i): nenhum importador do motor monta AccrualParams à mão (zero propriedade t0: fora do motor)", () => {
  const sources = readSources();
  const offenders: string[] = [];
  for (const [file, content] of sources) {
    if (file === MOTOR) continue;
    if (!content.includes("charge.accrual.js")) continue;
    const re = /\bt0\s*:/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) offenders.push(`${file}:${lineOf(content, match.index)}`);
  }
  assert.deepEqual(offenders, [], "parâmetros do motor montados à mão (t0:) fora de charge.accrual.ts");
});

test("T-05/A-06 (ii): todo call site do motor recebe os parâmetros de buildAccrualParams", () => {
  const sources = readSources();
  const sites = callSites(sources);
  assert.ok(sites.length >= CALL_SITES_MIN, `no mínimo ${CALL_SITES_MIN} call sites do motor; achados ${sites.length}`);
  for (const site of sites) {
    const content = sources.get(site.file) ?? "";
    const inline = site.arg.startsWith("buildAccrualParams(");
    const identifier = /^[A-Za-z_$][\w$]*$/.test(site.arg);
    const declared =
      identifier && new RegExp(`(?:const|let)\\s+${site.arg}\\s*=\\s*buildAccrualParams\\s*\\(`).test(content);
    assert.ok(
      inline || declared,
      `${site.file}:${site.line} chama ${site.fn}(...) sem buildAccrualParams — argumento: ${site.arg}`,
    );
  }
});

test("T-05/A-06 (iii): buildAccrualParams é definido uma única vez, no motor", () => {
  const sources = readSources();
  const definitions = [...sources.entries()]
    .filter(([, content]) => /(?:export\s+)?function\s+buildAccrualParams\s*\(/.test(content))
    .map(([file]) => file)
    .sort();
  assert.deepEqual(definitions, [MOTOR]);
});

test("T-05/A-06 (iv): o elenco de chamadores do motor é o medido (a guarda não zerou)", () => {
  const sources = readSources();
  const callers = [...new Set(callSites(sources).map((site) => site.file))].sort();
  assert.deepEqual(callers, [...MOTOR_CALLERS].sort());
  for (const caller of callers) {
    const content = sources.get(caller) ?? "";
    assert.ok(content.includes("buildAccrualParams"), `${caller} chama o motor sem importar buildAccrualParams`);
  }
});
