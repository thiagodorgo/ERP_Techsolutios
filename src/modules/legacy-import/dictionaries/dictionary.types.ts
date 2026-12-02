export const LEGACY_DICTIONARY_NAMES = [
  "status_veiculos",
  "situacoes",
  "bloqueios",
  "status_notificacao",
  "tipo_veiculo_empresa",
  "tipo_veiculo_fipe",
  "origem_veiculos_uf",
] as const;
export type LegacyDictionaryName = (typeof LEGACY_DICTIONARY_NAMES)[number];

export const LEGACY_DICTIONARY_EXPECTED_COUNTS = Object.freeze({
  status_veiculos: 23,
  situacoes: 7,
  bloqueios: 14,
  status_notificacao: 1,
  tipo_veiculo_empresa: 60,
  tipo_veiculo_fipe: 4,
  origem_veiculos_uf: 19,
} as const satisfies Readonly<Record<LegacyDictionaryName, number>>);

export const LEGACY_DICTIONARY_EXPECTED_TOTAL = 128;

export type LegacyDictionaryRow = {
  readonly sourceCode: string;
  readonly label: string;
  readonly targetId: string;
  readonly inactive?: boolean;
};

export type LegacyDictionaryVersion = {
  readonly name: LegacyDictionaryName;
  readonly version: string;
  readonly rows: readonly LegacyDictionaryRow[];
};

export type PersistLegacyDictionaryEntry = {
  readonly dictionary: LegacyDictionaryName;
  readonly dictionaryVersion: string;
  readonly sourceCode: string;
  readonly sourceKeyNormalized: string;
  readonly label: string;
  readonly targetId: string;
  readonly inactive: boolean;
};

export interface LegacyDictionaryEntryWriter {
  persistDictionaryEntry(entry: PersistLegacyDictionaryEntry): Promise<void>;
}

export type LegacyDictionaryResolution =
  | {
      readonly kind: "MAPPED";
      readonly dictionary: LegacyDictionaryName;
      readonly version: string;
      readonly sourceCode: string;
      readonly label: string;
      readonly targetId: string;
      readonly inactive: boolean;
    }
  | {
      readonly kind: "UNKNOWN_CODE";
      readonly dictionary: LegacyDictionaryName;
      readonly version: string;
      readonly sourceCode: string;
    };

export class LegacyDictionaryError extends Error {
  readonly code = "invalid_legacy_dictionary";

  constructor(readonly reason: string) {
    super(`invalid_legacy_dictionary: ${reason}`);
    this.name = "LegacyDictionaryError";
  }
}
