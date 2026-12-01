import {
  LEGACY_DICTIONARY_EXPECTED_COUNTS,
  LegacyDictionaryError,
  type LegacyDictionaryName,
  type LegacyDictionaryResolution,
  type LegacyDictionaryRow,
  type LegacyDictionaryVersion,
} from "./dictionary.types.js";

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
