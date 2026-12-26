/** Porta neutra para o dublê em memória. A Frota instala o leitor do seu próprio repositório. */
type FuelOwnerReader = (tenantId: string, sourceId: string) => Promise<boolean>;
let fuelOwnerReader: FuelOwnerReader | undefined;

export function registerMemoryFuelOwnerReader(reader: FuelOwnerReader): void {
  fuelOwnerReader = reader;
}

export async function readMemoryFuelOwner(tenantId: string, sourceId: string): Promise<boolean> {
  return fuelOwnerReader ? fuelOwnerReader(tenantId, sourceId) : false;
}
