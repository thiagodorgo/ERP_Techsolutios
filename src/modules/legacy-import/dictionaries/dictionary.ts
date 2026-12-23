import {
  LEGACY_DICTIONARY_EXPECTED_COUNTS,
  LEGACY_DICTIONARY_EXPECTED_TOTAL,
  LEGACY_DICTIONARY_NAMES,
  LegacyDictionaryError,
  type LegacyDictionaryName,
  type LegacyDictionaryEntryWriter,
  type LegacyDictionaryResolution,
  type LegacyDictionaryRow,
  type LegacyDictionaryVersion,
} from "./dictionary.types.js";

export function normalizeLegacySourceKey(sourceKey: string): string {
  const normalized = sourceKey.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
  return /^\d+$/.test(normalized) ? normalized.replace(/^0+(?=\d)/, "") : normalized;
}

export async function persistLegacyDictionaryCatalog(
  dictionaries: readonly LegacyDictionaryVersion[],
  writer: LegacyDictionaryEntryWriter,
): Promise<void> {
  const names = dictionaries.map((dictionary) => dictionary.name);
  if (
    names.length !== LEGACY_DICTIONARY_NAMES.length ||
    LEGACY_DICTIONARY_NAMES.some((name) => names.filter((candidate) => candidate === name).length !== 1)
  ) {
    throw new LegacyDictionaryError("catalog_requires_each_dictionary_once");
  }

  const total = dictionaries.reduce((sum, dictionary) => sum + dictionary.rows.length, 0);
  if (total !== LEGACY_DICTIONARY_EXPECTED_TOTAL) {
    throw new LegacyDictionaryError(`catalog_expected_${LEGACY_DICTIONARY_EXPECTED_TOTAL}_rows_received_${total}`);
  }

  for (const dictionary of dictionaries) {
    for (const row of dictionary.rows) {
      await writer.persistDictionaryEntry({
        dictionary: dictionary.name,
        dictionaryVersion: dictionary.version,
        sourceCode: row.sourceCode,
        sourceKeyNormalized: normalizeLegacySourceKey(row.sourceCode),
        label: row.label,
        targetId: row.targetId,
        inactive: row.inactive === true,
      });
    }
  }
}

export function compileLegacyDictionary(
  name: LegacyDictionaryName,
  version: string,
  rows: readonly LegacyDictionaryRow[],
): LegacyDictionaryVersion {
  if (!version.trim()) throw new LegacyDictionaryError(`${name}:version_required`);
  if (rows.length !== LEGACY_DICTIONARY_EXPECTED_COUNTS[name]) {
    throw new LegacyDictionaryError(
      `${name}:expected_${LEGACY_DICTIONARY_EXPECTED_COUNTS[name]}_rows_received_${rows.length}`,
    );
  }

  const codes = new Set<string>();
  const immutableRows = rows.map((row) => {
    if (!row.sourceCode.length) throw new LegacyDictionaryError(`${name}:source_code_required`);
    if (codes.has(row.sourceCode)) throw new LegacyDictionaryError(`${name}:duplicate_code:${row.sourceCode}`);
    if (!row.label.trim()) throw new LegacyDictionaryError(`${name}:label_required:${row.sourceCode}`);
    if (!row.targetId.trim()) throw new LegacyDictionaryError(`${name}:target_id_required:${row.sourceCode}`);
    codes.add(row.sourceCode);
    return Object.freeze({ ...row });
  });

  return Object.freeze({ name, version, rows: Object.freeze(immutableRows) });
}
export function resolveLegacyDictionaryCode(
  dictionary: LegacyDictionaryVersion,
  sourceCode: string,
): LegacyDictionaryResolution {
  const row = dictionary.rows.find((candidate) => candidate.sourceCode === sourceCode);
  if (!row) {
    return Object.freeze({
      kind: "UNKNOWN_CODE",
      dictionary: dictionary.name,
      version: dictionary.version,
      sourceCode,
    });
  }
  return Object.freeze({
    kind: "MAPPED",
    dictionary: dictionary.name,
    version: dictionary.version,
    sourceCode,
    label: row.label,
    targetId: row.targetId,
    inactive: row.inactive === true,
  });
}
