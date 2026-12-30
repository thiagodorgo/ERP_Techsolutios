export type CollectionInstruments = {
  readonly odometerKm: number | null;
  readonly fuelLevel: string | null;
};

const LEVELS = new Map([
  ["empty", "Vazio"],
  ["quarter", "1/4"],
  ["half", "1/2"],
  ["three_quarters", "3/4"],
  ["full", "Cheio"],
]);

const kmFormat = new Intl.NumberFormat("pt-BR");

export function formatCollectionOdometer(km: number | null): string {
  return km === null ? "Não informado" : `${kmFormat.format(km)} km`;
}

export function formatCollectionFuel(level: string | null): string {
  return level === null ? "Não informado" : LEVELS.get(level) ?? "Não informado";
}
