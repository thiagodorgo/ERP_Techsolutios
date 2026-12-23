import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compileLegacyDictionary,
  LEGACY_DICTIONARY_EXPECTED_COUNTS,
  LEGACY_DICTIONARY_EXPECTED_TOTAL,
  LEGACY_DICTIONARY_NAMES,
  normalizeLegacySourceKey,
  persistLegacyDictionaryCatalog,
  resolveLegacyDictionaryCode,
  type LegacyDictionaryName,
  type LegacyDictionaryRow,
} from "../src/modules/legacy-import/dictionaries/index.js";
import {
  compareLegacyRecordMapRuleIds,
  LEGACY_RECORD_MAP_RULE_IDS,
  LEGACY_RECORD_MAP_RULES,
} from "../src/modules/legacy-import/mapping-rules.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function rows(name: LegacyDictionaryName): readonly LegacyDictionaryRow[] {
  return Array.from({ length: LEGACY_DICTIONARY_EXPECTED_COUNTS[name] }, (_, index) => {
    const code = name === "status_veiculos" && index === 4 ? "5" : `synthetic-${index + 1}`;
    return {
      sourceCode: code,
      label: name === "status_veiculos" && code === "5" ? "Em Pátio" : `Valor sintético ${index + 1}`,
      targetId: randomUUID(),
    };
  });
}

test("B-LEG-M14-04 D1: os sete dicionários têm censo exato por grupo e total 128", () => {
  assert.deepEqual(LEGACY_DICTIONARY_NAMES, [
    "status_veiculos",
    "situacoes",
    "bloqueios",
    "status_notificacao",
    "tipo_veiculo_empresa",
    "tipo_veiculo_fipe",
    "origem_veiculos_uf",
  ]);
  const compiled = LEGACY_DICTIONARY_NAMES.map((name) => compileLegacyDictionary(name, "study@2026-11-18.v1", rows(name)));
  assert.deepEqual(
    Object.fromEntries(compiled.map((dictionary) => [dictionary.name, dictionary.rows.length])),
    LEGACY_DICTIONARY_EXPECTED_COUNTS,
  );
  assert.equal(compiled.reduce((total, dictionary) => total + dictionary.rows.length, 0), LEGACY_DICTIONARY_EXPECTED_TOTAL);
});
test("B-LEG-M14-04 D2: status 5 resolve literalmente como Em Pátio", () => {
  const dictionary = compileLegacyDictionary("status_veiculos", "study@2026-11-18.v1", rows("status_veiculos"));
  const resolution = resolveLegacyDictionaryCode(dictionary, "5");
  assert.equal(resolution.kind, "MAPPED");
  assert.equal(resolution.label, "Em Pátio");
});

test("B-LEG-M14-04 D3: código ausente retorna UNKNOWN_CODE sem destino inventado", () => {
  const dictionary = compileLegacyDictionary("situacoes", "study@2026-11-18.v1", rows("situacoes"));
  const resolution = resolveLegacyDictionaryCode(dictionary, "absent-code");
  assert.deepEqual(resolution, {
    kind: "UNKNOWN_CODE",
    dictionary: "situacoes",
    version: "study@2026-11-18.v1",
    sourceCode: "absent-code",
  });
  assert.equal("targetId" in resolution, false);
});

test("B-LEG-M14-04 D4: uma versão compilada é imutável e duplicata de código falha fechada", () => {
  const source = [...rows("tipo_veiculo_fipe")];
  const dictionary = compileLegacyDictionary("tipo_veiculo_fipe", "v1", source);
  assert.equal(Object.isFrozen(dictionary), true);
  assert.equal(Object.isFrozen(dictionary.rows), true);
  assert.equal(Object.isFrozen(dictionary.rows[0]), true);
  const duplicate = source.map((row, index) => (index === 1 ? { ...row, sourceCode: source[0]!.sourceCode } : row));
  assert.throws(() => compileLegacyDictionary("tipo_veiculo_fipe", "v1", duplicate), /duplicate_code/);
});

test("B-LEG-M14-04 D5: o catálogo persistível contém as 128 traduções com versão e chave auxiliar", async () => {
  const dictionaries = LEGACY_DICTIONARY_NAMES.map((name) =>
    compileLegacyDictionary(name, "study@2026-11-18.v1", rows(name)),
  );
  const written: Array<{
    dictionary: LegacyDictionaryName;
    dictionaryVersion: string;
    sourceCode: string;
    sourceKeyNormalized: string;
  }> = [];

  await persistLegacyDictionaryCatalog(dictionaries, {
    persistDictionaryEntry: async (entry) => {
      written.push(entry);
    },
  });

  assert.equal(written.length, 128);
  assert.deepEqual(
    Object.fromEntries(
      LEGACY_DICTIONARY_NAMES.map((name) => [name, written.filter((entry) => entry.dictionary === name).length]),
    ),
    LEGACY_DICTIONARY_EXPECTED_COUNTS,
  );
  assert.ok(written.every((entry) => entry.dictionaryVersion === "study@2026-11-18.v1"));
  assert.ok(written.every((entry) => entry.sourceKeyNormalized === normalizeLegacySourceKey(entry.sourceCode)));
});

test("B-LEG-M14-04 D6: normalização auxilia busca sem substituir a chave original", () => {
  assert.equal(normalizeLegacySourceKey("  0005  "), "5");
  assert.equal(normalizeLegacySourceKey(" código   antigo "), "CÓDIGO ANTIGO");
  assert.equal(normalizeLegacySourceKey("00A5"), "00A5");
});

test("B-LEG-M14-04 C1: as regras compiladas correspondem exatamente às 44 colunas do inventário", () => {
  const csv = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m14.csv"), "utf8");
  const inventory = csv
    .replace(/\r\n/g, "\n")
    .split("\n")
    .slice(1)
    .filter(Boolean)
    .map((line) => line.split(";"))
    .filter((columns) => columns[3] === "correspondencia → LegacyRecordMap")
    .map((columns) => columns[0]!);

  assert.equal(LEGACY_RECORD_MAP_RULE_IDS.length, 44);
  assert.deepEqual(compareLegacyRecordMapRuleIds(inventory), { missing: [], unknown: [] });
  assert.equal(LEGACY_RECORD_MAP_RULES.filter((rule) => rule.structureOnly).length, 3);
  assert.deepEqual(
    LEGACY_RECORD_MAP_RULES.filter((rule) => rule.structureOnly).map((rule) => rule.itemId),
    ["log_navegacao.lg_id", "log_navegacao.lg_empresa", "log_navegacao.lg_matriz"],
  );
});

test("B-LEG-M14-04 C2: remover uma regra e acrescentar outra nomeia as duas diferenças", () => {
  const mutated = [...LEGACY_RECORD_MAP_RULE_IDS.slice(1), "inventada.coluna"];
  assert.deepEqual(compareLegacyRecordMapRuleIds(mutated), {
    missing: [LEGACY_RECORD_MAP_RULE_IDS[0]],
    unknown: ["inventada.coluna"],
  });
});
