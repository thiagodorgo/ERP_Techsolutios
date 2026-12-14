// B-LEG-M11-08b — T-T13: todo rótulo do acervo existe no front e não é a própria chave.
// As listas vêm do servidor (fontes, campos do perfil, motivos da reconciliação), nunca de uma cópia no teste.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { SCREEN_SOURCES } from "../src/modules/legacy-archive/legacy-archive.validators.js";

const LABELS = readFileSync(new URL("../frontend/src/modules/legacy-archive/legacy-archive.labels.ts", import.meta.url), "utf8");
const RECONCILIATION = readFileSync(new URL("../src/modules/legacy-import/legacy-user-reconciliation.ts", import.meta.url), "utf8");
const RECONCILIATION_REPOSITORY = readFileSync(
  new URL("../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.ts", import.meta.url),
  "utf8",
);

/** Corpo literal de `export const <name> … = { … };` no arquivo de rótulos, lido como texto. */
function labelBlock(name: string): Map<string, string> {
  const start = LABELS.indexOf(`export const ${name}`);
  assert.ok(start >= 0, `${name} existe em legacy-archive.labels.ts`);
  const open = LABELS.indexOf("{", LABELS.indexOf("=", start));
  const close = LABELS.indexOf("\n};", open);
  const body = LABELS.slice(open + 1, close);
  const entries = new Map<string, string>();
  for (const match of body.matchAll(/^\s*"?([a-z0-9_]+)"?\s*:\s*"([^"]*)"/gm)) entries.set(match[1]!, match[2]!);
  return entries;
}

function assertLabeled(block: Map<string, string>, keys: readonly string[], what: string): void {
  const missing = keys.filter((key) => !block.has(key));
  assert.deepEqual(missing, [], `${what} sem rótulo`);
  const same = keys.filter((key) => block.get(key)!.trim() === "" || block.get(key)!.trim() === key);
  assert.deepEqual(same, [], `${what} com rótulo vazio ou igual à chave`);
}

test("T-T13 todo rótulo do acervo existe e não é a chave", () => {
  const sources = [...new Set(Object.values(SCREEN_SOURCES).flat())].sort();
  assert.ok(sources.length >= 35, `fontes do servidor: ${sources.length}`);
  assert.ok(sources.includes("pessoas"), "a fonte financeira de pessoas faz parte da lista");
  assertLabeled(labelBlock("LEGACY_SOURCE_LABELS"), sources, "fonte");

  const fields = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.perfil.payloadFields as readonly string[];
  const meta = new Set(["pe_id", "pe_empresa", "pe_cod", "pe_descricao", "pe_apagado"]);
  const bases = fields.filter((field) => !meta.has(field) && !(/_(i|a|e)$/.test(field) && fields.includes(field.replace(/_(i|a|e)$/, ""))));
  assert.equal(bases.length, 62, "áreas do perfil antigo");
  assertLabeled(labelBlock("LEGACY_PROFILE_AREA_LABELS"), bases, "área do perfil");

  const reasons = new Set<string>();
  for (const match of RECONCILIATION.matchAll(/decision\(base,\s*"[a-z_]+",\s*([^,]+?),\s*"[a-z_0-9]+"\)/g)) {
    for (const literal of match[1]!.matchAll(/"([a-z_]+)"/g)) reasons.add(literal[1]!);
  }
  for (const match of RECONCILIATION_REPOSITORY.matchAll(/reason\s*=\s*"([a-z_]+)"/g)) reasons.add(match[1]!);
  assert.ok(reasons.size >= 13, `motivos da reconciliação: ${[...reasons].join(", ")}`);
  assertLabeled(labelBlock("LEGACY_DESTINATION_REASON_LABELS"), [...reasons].sort(), "motivo");
});
