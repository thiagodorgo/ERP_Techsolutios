import {
  normalizeLegacyProfileKey,
  parseLegacyProfileMap,
  type LegacyProfileMapInput,
} from "./legacy-permission-mapping.js";

export type LegacyProfileMapArtifact = {
  readonly version?: string;
  readonly approvedByRole?: string;
  readonly entries: readonly {
    readonly legacyProfileKey: string | number;
    readonly userKind?: string;
    readonly categories: string;
    readonly capabilities?: readonly string[];
    readonly undetermined?: readonly string[];
  }[];
};

/** Converte as linhas já extraídas do artefato sanitizado. */
export function convertLegacyProfileMapInput(artifact: LegacyProfileMapArtifact): LegacyProfileMapInput {
  const { version, approvedByRole } = artifact;
  if (typeof version !== "string" || typeof approvedByRole !== "string") {
    throw new Error("legacy_profile_map_unapproved");
  }

  const keys = new Set<string>();
  const entries = artifact.entries.map((row) => {
    const userKind = row.userKind === "empresa" ? "company" : row.userKind === "autoridade" ? "authority" : null;
    if (userKind === null) throw new Error("legacy_profile_map_user_kind_invalid");

    const legacyProfileKey = normalizeLegacyProfileKey(row.legacyProfileKey);
    if (legacyProfileKey === null) throw new Error("legacy_profile_map_profile_key_invalid");

    const key = `${userKind}:${legacyProfileKey}`;
    if (keys.has(key)) throw new Error("legacy_profile_map_duplicate_entry");
    keys.add(key);

    const { capabilities, undetermined } = row;
    if (!Array.isArray(capabilities) || !Array.isArray(undetermined)) {
      throw new Error("legacy_profile_map_capability_invalid");
    }

    const fiscalReadUndetermined = undetermined.includes("F10");
    const lacksReceivables = !capabilities.includes("F01") && !capabilities.includes("F02");
    const categories = row.categories.split("+")
      .map((code) => code.trim())
      .filter((code) => code !== "FISCV" || !fiscalReadUndetermined)
      .map((code) => code === "TIT" && lacksReceivables ? "PAGAR" : code);

    return {
      legacyProfileKey,
      userKind,
      categories,
      capabilities: [...capabilities],
      undetermined: [...undetermined],
    };
  });

  const input = { version, approvedByRole, entries };
  parseLegacyProfileMap(input);
  return input;
}
