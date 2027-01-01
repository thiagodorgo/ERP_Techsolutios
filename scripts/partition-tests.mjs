// Partição determinística da suíte de testes em N fatias equilibradas por tempo.
// Usada por run-backend-tests.mjs e run-postgres-tests.mjs quando a CI pede `--part i/N`
// (matriz de 4 partes), para que cada job rode UMA fatia e o job final agregue tudo.
//
// PROPRIEDADES (provadas em tests/ci-partition-guard.test.ts):
//   P1 · TODO arquivo entra em EXATAMENTE uma parte: união das partes == conjunto de entrada,
//        sem repetido e sem perda (cada arquivo é empurrado uma única vez).
//   P2 · Determinístico: mesma entrada + mesmos pesos => mesma partição (ordem estável).
//   P3 · Arquivo NOVO (sem peso) entra pelo peso de reserva, NUNCA é descartado.
//   P4 · Balanceamento: algoritmo LPT (maior-tempo-primeiro) espalha o custo total pelos
//        bins, minimizando o makespan; SÓ otimiza a distribuição, nunca a cobertura.
//
// PESOS — scripts/ci-test-weights.json. `files` traz o tempo medido por arquivo (ms) do
// job 159007428567; arquivo fora do mapa usa `reserve_db_ms` (suíte `-db`, cara) ou
// `reserve_non_db_ms` (suíte em memória, barata). Reserva explícita: arquivo novo que
// nascer depois desta medição continua entrando na fatia certa.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_WEIGHTS_FILE = path.join(scriptsDir, "ci-test-weights.json");

/** Lê o arquivo de pesos; falha ALTO se o arquivo estiver ausente ou malformado. */
export function loadWeights(weightsFile = DEFAULT_WEIGHTS_FILE) {
  let raw;
  try {
    raw = readFileSync(weightsFile, "utf8");
  } catch (error) {
    throw new Error(`[partition-tests] não consegui ler o arquivo de pesos "${weightsFile}": ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`[partition-tests] arquivo de pesos inválido "${weightsFile}": ${error.message}`);
  }
  const reserveDbMs = Number(parsed.reserve_db_ms);
  const reserveNonDbMs = Number(parsed.reserve_non_db_ms);
  if (!Number.isFinite(reserveDbMs) || reserveDbMs < 0 || !Number.isFinite(reserveNonDbMs) || reserveNonDbMs < 0) {
    throw new Error(`[partition-tests] reservas inválidas em "${weightsFile}": reserve_db_ms/reserve_non_db_ms têm de ser números >= 0`);
  }
  const files = parsed.files ?? {};
  if (typeof files !== "object" || Array.isArray(files)) {
    throw new Error(`[partition-tests] "files" tem de ser um objeto ${weightsFile}`);
  }
  return { reserveDbMs, reserveNonDbMs, files };
}

/** Normaliza caminho para a chave do mapa de pesos (separador `/`, sem barras invertidas). */
export function normalizeTestPath(value) {
  return String(value).split("\\").join("/");
}

/** Peso (ms) de um arquivo: medido, senão a reserva conforme o sufixo. */
export function weighFile(file, weights) {
  const key = normalizeTestPath(file);
  return filesGet(weights, key);
}

function filesGet(weights, key) {
  // O mapa guarda "tests/<arquivo>"; o chamador pode passar o caminho ABSOLUTO, o caminho
  // relativo "tests/<arquivo>" ou só "<arquivo>". Casa em qualquer das três formas.
  const candidates = [key];
  if (key.startsWith("tests/")) candidates.push(key.slice("tests/".length));
  else {
    const idx = key.lastIndexOf("tests/");
    if (idx >= 0) candidates.push(key.slice(idx));
  }
  for (const candidate of candidates) {
    const measured = weights.files[candidate];
    if (typeof measured === "number" && Number.isFinite(measured) && measured >= 0) return measured;
  }
  return key.endsWith("-db.test.ts") ? weights.reserveDbMs : weights.reserveNonDbMs;
}

/**
 * Fatia `files` em `parts` listas disjuntas, cada arquivo exatamente uma vez.
 * Ordena por peso descrescente (empate pelo caminho) e atribui a cada vez ao bin de MENOR
 * custo acumulado (empate pelo menor índice). Cada parte mantém a ordem de custo decrescente
 * (empate pelo caminho), para iniciar cedo as suítes caras sem perder estabilidade. Não altera `files`.
 *
 * @param {string[]} files caminhos (absolutos ou relativos) da suíte completa
 * @param {ReturnType<typeof loadWeights>} weights
 * @param {number} parts número de fatias (>= 1)
 * @returns {string[][]} fatias; fatias[i] é a lista de arquivos da fatia i
 */
export function partitionFiles(files, weights, parts) {
  if (!Number.isInteger(parts) || parts < 1) throw new Error(`[partition-tests] partes inválidas: ${parts}`);
  const entries = [...new Set(files.map(normalizeTestPath))].sort();
  const withWeight = entries.map((file) => ({ file, weight: weighFile(file, weights) }));
  // LPT: maior peso primeiro; empate pelo caminho (ordem total, determinística).
  withWeight.sort((a, b) => (b.weight - a.weight) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  const bins = Array.from({ length: parts }, () => ({ sum: 0, files: [] }));
  for (const { file, weight } of withWeight) {
    let target = 0;
    for (let i = 1; i < bins.length; i++) if (bins[i].sum < bins[target].sum) target = i;
    bins[target].sum += weight;
    bins[target].files.push(file);
  }
  return bins.map((bin) => bin.files);
}

/** Cobre o conjunto de entrada a partir das partes (só para conferência do guard). */
export function unionOfParts(parts) {
  return parts.flat().map(normalizeTestPath).sort();
}

/** Analisa `--part i/N` na lista de argumentos, devolvendo {index, total, rest}. Ou null. */
export function resolvePartArg(argv) {
  const idx = argv.indexOf("--part");
  if (idx === -1) return null;
  const value = argv[idx + 1];
  const match = typeof value === "string" ? /^(\d+)\/(\d+)$/.exec(value) : null;
  if (!match) throw new Error(`[partition-tests] --part exige o formato i/N (ex.: --part 1/4); veio "${value}"`);
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index < 1 || total < 1 || index > total) throw new Error(`[partition-tests] --part fora do intervalo: ${index}/${total}`);
  return {
    index: index - 1,
    total,
    rest: argv.filter((_, k) => k !== idx && k !== idx + 1),
  };
}
