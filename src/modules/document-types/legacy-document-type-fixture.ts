import type { LegacyDocumentTypeInput } from "./legacy-document-type-map.js";

// Fixture INVENTADA (os valores reais só entram na virada — D-MIG-BANCO-SO-NA-VIRADA). 14 entradas,
// na contagem do insumo (tipo_docto.dc_id = 14 linhas), com as MESMAS siglas medidas no DIC — a sigla
// é a chave do mapa aprovado, não é dado pessoal. As DESCRIÇÕES aqui são sintéticas (não são as
// dc_descricao reais do dump): 6 com correspondência confirmada (PX/CH + boleto + 3 cartões) e 8
// sem correspondência (área de espera).
const SEED: ReadonlyArray<readonly [string, string, number]> = [
  ["PX", "Pagamento instantâneo", 1],
  ["BL", "Boleto bancário", 2],
  ["BN", "Forma sem correspondência 8", 3],
  ["CC", "Cartão de crédito", 4],
  ["CD", "Cartão de débito", 5],
  ["CF", "Cartão da frota", 6],
  ["CH", "Cheque", 7],
  ["CN", "Forma sem correspondência 1", 8],
  ["DC", "Forma sem correspondência 2", 9],
  ["DN", "Forma sem correspondência 3", 10],
  ["DP", "Forma sem correspondência 4", 11],
  ["FT", "Forma sem correspondência 5", 12],
  ["PR", "Forma sem correspondência 6", 13],
  ["VA", "Forma sem correspondência 7", 14],
] as const;

export const LEGACY_DOCUMENT_TYPES: readonly LegacyDocumentTypeInput[] = SEED.map(
  ([shortName, description, code], index) => ({
    legacyId: index + 1,
    code,
    description,
    shortName,
    companyId: 1,
    deleted: false,
  }),
);
