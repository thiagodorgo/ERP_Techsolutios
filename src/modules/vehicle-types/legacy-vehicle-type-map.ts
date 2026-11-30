import { isVehicleCategory, type VehicleCategory } from "./vehicle-types.types.js";

// B-LEG-M12-06 — carregador do mapa dos tipos legados (tipo_veiculo do sistema velho) para a categoria
// FIXA do ERP. Os VALORES reais dos 88 tipos só são lidos na virada (D-MIG-BANCO-SO-NA-VIRADA): este
// carregador é exercitado com dados INVENTADOS (legacy-vehicle-type-fixture.ts) e será invocado pelo
// importador do M14 quando os valores reais chegarem.

export type LegacyVehicleTypeInput = {
  // tv_id do sistema velho (1..88). NÃO é o id do ERP — vira LegacyRecordMap.legacy_code no M14.
  readonly legacyId: number;
  // tv_descricao (varchar(70)) — nome do tipo como aparece nas telas e na planilha de preços.
  readonly description: string;
  // tv_empresa — organização dona no velho. Preservada aqui SÓ para o carregador; o tenant real vem
  // dos claims do ator autenticado na carga (nunca de *_empresa — regra 5 do método).
  readonly companyId?: number;
  // tv_apagado ('S' = excluído lógico). Tipo apagado vira histórico (não aparece em lançamento novo).
  readonly deleted?: boolean;
};

export type LegacyVehicleTypeMappingStatus = "matched" | "unmatched" | "deleted";

export type LegacyVehicleTypeMapping = {
  readonly input: LegacyVehicleTypeInput;
  readonly category: VehicleCategory | null;
  readonly status: LegacyVehicleTypeMappingStatus;
};

// Palavras-chave por categoria, em PT-BR, sem acento. A ordem importa: as mais específicas primeiro.
const MOTORCYCLE_KEYWORDS = ["motocicleta", "motoneta", "ciclomotor", "scooter", "triciclo", "moto"];
const CAR_KEYWORDS = ["automovel", "carro", "passeio", "sedan", "hatch", "caminhonete", "utilitario", "pickup", "pick-up"];
const TRUCK_KEYWORDS = ["caminhao", "carreta", "semirreboque", "reboque", "onibus", "van", "furgao", "pesado", "trator", "maquina", "truck"];

// Normaliza para busca: minúsculas, sem acentos, espaços colapsados.
export function normalizeLegacyDescription(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Palavra INTEIRA: a palavra-chave só casa como token inteiro da descrição normalizada, nunca por
// substring. "motorhome"/"automotor" não casam "moto"; "carroceria" não casa "carro"; "vanguarda"/
// "caravana" não casam "van". Nome sem correspondência -> null (área de espera), nunca chuta categoria.
// As palavras-chave são [a-z0-9-]+ (hífen é literal em regex), por isso o escape é desnecessário aqui.
function matchesWholeWord(text: string, keyword: string): boolean {
  return new RegExp("(?:^|[^a-z0-9])" + keyword + "(?:$|[^a-z0-9])").test(text);
}

export function mapLegacyVehicleTypeDescription(description: string): VehicleCategory | null {
  const normalized = normalizeLegacyDescription(description);
  if (!normalized) return null;

  if (MOTORCYCLE_KEYWORDS.some((keyword) => matchesWholeWord(normalized, keyword))) return "MOTORCYCLE";
  if (TRUCK_KEYWORDS.some((keyword) => matchesWholeWord(normalized, keyword))) return "TRUCK";
  if (CAR_KEYWORDS.some((keyword) => matchesWholeWord(normalized, keyword))) return "CAR";
  return null;
}

export function mapLegacyVehicleType(input: LegacyVehicleTypeInput): LegacyVehicleTypeMapping {
  const category = mapLegacyVehicleTypeDescription(input.description);
  if (category === null) {
    // Sem categoria derivada (palavra inteira) -> área de espera, nunca chuta categoria (nem apagado).
    return { input, category: null, status: "unmatched" };
  }
  return input.deleted === true
    ? { input, category, status: "deleted" }
    : { input, category, status: "matched" };
}

export function mapLegacyVehicleTypes(inputs: readonly LegacyVehicleTypeInput[]): readonly LegacyVehicleTypeMapping[] {
  return inputs.map(mapLegacyVehicleType);
}

// O M14 consome as linhas "matched": cria um VehicleType ativo (name=description, category=category)
// e grava a correspondência no LegacyRecordMap. "unmatched" vai para a área de espera da migração;
// "deleted" vai para o histórico (is_active=false, nunca em lançamento novo) e CARREGA a categoria
// derivada da descrição — vehicle_types.category é NOT NULL, e categoria não é chutada: apagado sem
// descrição reconhecível cai em "unmatched" (área de espera).
export function partitionLegacyVehicleTypes(mappings: readonly LegacyVehicleTypeMapping[]): {
  readonly matched: readonly LegacyVehicleTypeMapping[];
  readonly unmatched: readonly LegacyVehicleTypeMapping[];
  readonly deleted: readonly LegacyVehicleTypeMapping[];
} {
  return {
    matched: mappings.filter((mapping) => mapping.status === "matched"),
    unmatched: mappings.filter((mapping) => mapping.status === "unmatched"),
    deleted: mappings.filter((mapping) => mapping.status === "deleted"),
  };
}

// Guard de sanidade do carregador: toda categoria derivada é uma categoria FIXA do ERP (nunca um
// app-code livre). É exercitado no teste do mapa com a fixture inventada.
export function assertMappedCategoriesValid(mappings: readonly LegacyVehicleTypeMapping[]): void {
  for (const mapping of mappings) {
    if (mapping.category !== null && !isVehicleCategory(mapping.category)) {
      throw new Error(`Legacy vehicle type mapped to invalid category: ${mapping.category}`);
    }
  }
}