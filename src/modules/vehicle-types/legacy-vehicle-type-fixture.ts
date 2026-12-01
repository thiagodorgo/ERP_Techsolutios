import type { LegacyVehicleTypeInput } from "./legacy-vehicle-type-map.js";

// Fixture INVENTADA (os valores reais só entram na virada — D-MIG-BANCO-SO-NA-VIRADA). 88 entradas,
// na contagem do insumo (tipo_veiculo.tv_id = 88 linhas, 41 descrições distintas, 23 empresas). A
// distribuição aqui é sintética: 30 moto, 30 carro, 24 pesado e 4 sem correspondência (área de espera).
const SEED: ReadonlyArray<readonly [string, number, number]> = [
  ["Motocicleta", 5, 1],
  ["Motoneta", 5, 2],
  ["Ciclomotor", 5, 3],
  ["Scooter", 5, 4],
  ["Motocicleta Elétrica", 5, 5],
  ["Triciclo Motorizado", 5, 6],
  ["Automóvel", 5, 7],
  ["Carro de Passeio", 5, 8],
  ["Sedan", 5, 9],
  ["Hatch", 5, 10],
  ["Caminhonete", 5, 11],
  ["Utilitário", 5, 12],
  ["Caminhão", 4, 13],
  ["Caminhão Baú", 4, 14],
  ["Carreta", 4, 15],
  ["Semirreboque", 4, 16],
  ["Reboque", 4, 17],
  ["Ônibus", 4, 18],
  ["Veículo Especial", 1, 19],
  ["Equipamento Agrícola", 1, 20],
  ["Embarcação", 1, 21],
  ["Aeronave", 1, 22],
] as const;

export const LEGACY_VEHICLE_TYPES: readonly LegacyVehicleTypeInput[] = (() => {
  const result: LegacyVehicleTypeInput[] = [];
  let legacyId = 1;
  for (const [description, count, companyId] of SEED) {
    for (let i = 0; i < count; i += 1) {
      result.push({ legacyId: legacyId, description, companyId, deleted: false });
      legacyId += 1;
    }
  }
  return result;
})();