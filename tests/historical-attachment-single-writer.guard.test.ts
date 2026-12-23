// B-LEG-M02-15b-fix (PR-1, R5/R6) — guarda do escritor único de `historical_attachments`.
// G1: só o helper de origem insere linhas (Prisma `create`/`createMany`/`upsert` e SQL `INSERT INTO`), em todo `src/`.
// G2: o censo dos arquivos do caminho M02 que usam o helper é fixo: escritor novo = teste vermelho.
// G3: o caminho de peça M02 chama o armazenamento SEMPRE com a chave de identidade (`objectKey`), sem criar chave própria.
// Varredura lexical sobre o texto de `src/**`; nenhum banco.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const HELPER = "src/modules/legacy-archive/historical-attachment-origin.ts";

function listSource(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir))) {
    const relative = `${dir}/${entry}`;
    const absolute = path.join(ROOT, relative);
    if (statSync(absolute).isDirectory()) listSource(relative, out);
    else if (/\.(ts|tsx|mts)$/.test(entry)) out.push(relative);
  }
  return out;
}

const sources = listSource("src");
const read = (file: string): string => readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const strip = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const INSERT_PATTERNS: readonly RegExp[] = [
  /historicalAttachment\s*\.\s*(create|createMany|createManyAndReturn|upsert)\s*\(/,
  /INSERT\s+INTO\s+"?historical_attachments"?/i,
];

test("T-R5-G1: only the origin helper inserts historical attachments", () => {
  const writers = sources.filter((file) => INSERT_PATTERNS.some((pattern) => pattern.test(strip(read(file))))).sort();
  assert.deepEqual(writers, [HELPER], `escritores de historical_attachments: ${writers.join(", ")}`);
  // O INSERT do helper é o condicional por origem (nunca um INSERT cego). Emenda B (F3): o alvo do conflito é
  // bifurcado — 7 colunas (com `variant`) para variante não-nula e 6 colunas `WHERE "variant" IS NULL` para a linha
  // legada, que conserva a chave de 6 colunas. Metade de M-19 morre aqui (o outro alvo além da chave legada).
  const helper = strip(read(HELPER));
  assert.match(helper, /ON CONFLICT \("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role", "variant"\)\s*DO NOTHING/);
  assert.match(helper, /ON CONFLICT \("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role"\)\s*WHERE "variant" IS NULL\s*DO NOTHING/);
  const notDistinct = (helper.match(/"variant"\s+IS NOT DISTINCT FROM/g) ?? []).length;
  assert.equal(notDistinct, 2, 'os dois SELECT ... FOR UPDATE usam `"variant" IS NOT DISTINCT FROM` (nunca `=`)');
  assert.doesNotMatch(helper, /ON CONFLICT[^;]*DO UPDATE/i, "o helper nunca reescreve a linha existente");
});

test("T-R5-G2: m02 write path census is frozen", () => {
  const users = sources.filter((file) => file !== HELPER && /historical-attachment-origin(\.js)?["']/.test(strip(read(file)))).sort();
  assert.deepEqual(users, [
    "src/modules/legacy-archive/legacy-archive.repository.ts",
    "src/modules/legacy-import/importers/m02-media.import.ts",
    "src/modules/legacy-import/importers/m02.import.ts",
    "src/modules/legacy-import/legacy-import-prisma.repository.ts",
    "src/modules/legacy-import/media/ingest.ts", // só tipos (assinatura da porta do importador)
    "src/modules/legacy-import/media/pending-object-reconciler.ts",
  ]);
  // Nenhum escritor do dossiê no caminho da peça M02: a peça do legado não entra em `attachments`.
  const importer = strip(read("src/modules/legacy-import/importers/m02-media.import.ts"));
  assert.doesNotMatch(importer, /\battachment\s*\.\s*(create|createMany|upsert)\s*\(/, "0 attachment.create no importador de mídia");
  assert.doesNotMatch(importer, /storeOpenAttachment/, "a custódia aberta não grava no dossiê");
});

test("T-R6-G3: every M02 piece storeVerified passes the identity key from the origin helper chain", () => {
  const importer = strip(read("src/modules/legacy-import/importers/m02-media.import.ts"));
  const calls = [...importer.matchAll(/\.storeVerified\(\{([\s\S]*?)\}\)/g)];
  assert.equal(calls.length, 1, "uma chamada de armazenamento no caminho da peça M02");
  for (const call of calls) assert.match(call[1]!, /\bobjectKey\b/, "storeVerified com objectKey");
  assert.match(importer, /const objectKey = legacyAttachmentObjectKey\(origin\);/, "a chave vem da identidade, não de lote");
  assert.doesNotMatch(importer, /importBatchId[^\n]*objectKey|objectKey[^\n]*importBatchId/, "o lote não entra na chave");
  assert.doesNotMatch(importer, /randomUUID|Math\.random/, "nenhuma chave aleatória");
});
