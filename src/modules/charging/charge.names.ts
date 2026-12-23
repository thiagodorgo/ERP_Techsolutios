import type { ServiceCatalogRepository } from "../service-catalog/service-catalog.repository.js";
import type { ProcessCharge } from "./charge.types.js";

// The label is current catalog data. Historical description and monetary values remain untouched.
export async function withChargeCatalogNames(
  tenantId: string,
  charges: readonly ProcessCharge[],
  catalog: Pick<ServiceCatalogRepository, "findById">,
): Promise<ProcessCharge[]> {
  const names = new Map<string, string | null>();
  for (const charge of charges) {
    if (!charge.serviceCatalogId || names.has(charge.serviceCatalogId)) continue;
    const item = await catalog.findById(tenantId, charge.serviceCatalogId);
    names.set(charge.serviceCatalogId, item?.name ?? null);
  }
  return charges.map((charge) => ({
    ...charge,
    serviceCatalogName: charge.serviceCatalogId ? names.get(charge.serviceCatalogId) ?? null : null,
  }));
}
