import { PROFILE_SCOPES } from "../jurisdiction/jurisdiction.types.js";
import type { FiscalLinkYard, TariffContext } from "./fiscal-charge-link.js";

// A abertura do processo admite os perfis ativos da organização no pátio pessoal.
// A categoria vem do cadastro ativo de tipos, e a filial vem sempre do pátio.
export function fiscalTariffContexts(
  yard: FiscalLinkYard, profiles: readonly { scope: string; dailyServiceCatalogId?: string }[],
  categories: readonly string[],
): TariffContext[] {
  const contexts = new Map<string, TariffContext>();
  for (const profile of profiles) {
    const scope = PROFILE_SCOPES.find((value) => value === profile.scope);
    if (!scope) continue;
    for (const vehicleCategory of new Set([undefined, ...categories])) {
      const context = { scope, vehicleCategory, branchId: yard.branchId ?? undefined, dailyServiceCatalogId: profile.dailyServiceCatalogId };
      contexts.set(JSON.stringify(context), context);
    }
  }
  return [...contexts.values()];
}
