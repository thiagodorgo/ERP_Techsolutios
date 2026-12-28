import {
  LEGACY_PERMISSION_BACKING,
  parseLegacyProfileMap,
  type LegacyProfileMap,
} from "../../src/modules/legacy-import/legacy-permission-mapping.js";

const BACKING_LETTERS = [...new Set(Object.values(LEGACY_PERMISSION_BACKING).flatMap((groups) => groups?.flat() ?? []))];

export function syntheticLegacyProfileMap(entries: readonly {
  legacyProfileKey: string;
  userKind?: "company" | "authority";
  categories: string;
  capabilities?: readonly string[];
  undetermined?: readonly string[];
}[]): LegacyProfileMap {
  return parseLegacyProfileMap({
    version: "mapa-perfis-sintetico-v1",
    approvedByRole: "group_admin",
    entries: entries.map(({ legacyProfileKey, userKind = "company", categories, capabilities, undetermined = [] }) => ({
      legacyProfileKey,
      userKind,
      categories,
      capabilities: capabilities ?? BACKING_LETTERS.filter((letter) => !undetermined.includes(letter)),
      undetermined,
    })),
  });
}
