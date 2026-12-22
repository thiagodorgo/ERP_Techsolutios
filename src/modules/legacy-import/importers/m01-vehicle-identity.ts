// B-GRV-CARGA-EXCLUIDOS (F3) — identificação do veículo antigo: placa, chassi, RENAVAM e demais dados. Puro.
// O texto original de cada campo continua no arquivo; aqui só entra o que serve para achar o veículo.
import { normalizeChassisKey, normalizePlateKey, normalizeRenavamKey } from "../../portal-shared/portal-crypto.js";

export const M01_UNIDENTIFIED_REASON = "sem placa, chassi ou RENAVAM válidos no sistema antigo";

export type M01VehicleIdentity = {
  readonly plate: string | null;
  /** Placa gravada para a busca achar, mas que não tem forma de placa brasileira. */
  readonly plateOutOfFormat: boolean;
  readonly chassis: string | null;
  readonly renavam: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly year: number | null;
  readonly engineNumber: string | null;
  readonly sealNumber: string | null;
  readonly unidentifiedReason: string | null;
};

const VALID_PLATE = /^[A-Z]{3}\d[A-Z0-9]\d{2}$/;
const NO_PLATE_TEXT = /^(?:SEM|SPLACA|NAOTEM|NAOPOSSUI|NAOCONSTA|NAOINFORMAD|NAOIDENTIFICAD|IGNORAD|XXXX)/;
const MIN_PLATE_TEXT_LENGTH = 5;

const text = (value: unknown): string | null => {
  const trimmed = value === null || value === undefined ? "" : String(value).trim();
  return trimmed === "" ? null : trimmed;
};
const isSingleRepeatedCharacter = (key: string): boolean => new Set(key).size === 1;
const nonEmptyKey = (key: string): string | null => (key === "" || isSingleRepeatedCharacter(key) ? null : key);

/** `AAA0000`, `ZZZ9999`: três letras iguais com quatro números iguais. */
function isPlaceholderPlate(key: string): boolean {
  return /^([A-Z])\1\1(\d)\2\2\2$/.test(key);
}

function plateOf(raw: string): string | null {
  const key = normalizePlateKey(raw);
  if (isPlaceholderPlate(key)) return null;
  if (VALID_PLATE.test(key)) return key;
  if (key.length < MIN_PLATE_TEXT_LENGTH || isSingleRepeatedCharacter(key)) return null;
  const withoutAccents = normalizePlateKey(raw.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
  return NO_PLATE_TEXT.test(withoutAccents) ? null : key;
}

function yearOf(value: unknown): number | null {
  const match = /^(\d{4})/.exec(text(value) ?? "");
  const year = match ? Number(match[1]) : 0;
  return year >= 1900 && year <= 2100 ? year : null;
}

export function identifyM01Vehicle(record: Readonly<Record<string, unknown>>): M01VehicleIdentity {
  const plate = plateOf(text(record.ve_veic_placa) ?? "");
  const chassis = nonEmptyKey(normalizeChassisKey(text(record.ve_veic_chassi) ?? ""));
  const renavam = nonEmptyKey(normalizeRenavamKey(text(record.ve_veic_renavan) ?? ""));
  const identified = (plate !== null && VALID_PLATE.test(plate))
    || chassis?.length === 17
    || (renavam !== null && renavam.length >= 9 && renavam.length <= 11);
  return {
    plate,
    plateOutOfFormat: plate !== null && !VALID_PLATE.test(plate),
    chassis,
    renavam,
    brand: text(record.ve_veic_marca),
    model: text(record.ve_veic_modelo),
    color: text(record.ve_veic_cor),
    year: yearOf(record.ve_veic_ano),
    engineNumber: text(record.ve_veic_motor),
    sealNumber: text(record.ve_veic_lacre),
    unidentifiedReason: identified ? null : M01_UNIDENTIFIED_REASON,
  };
}
