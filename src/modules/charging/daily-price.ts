import { endOfLocalDay } from "./charge.accrual.js";
import { resolveDailyTariff, type ResolveTariffInput, type TariffResolver } from "../tariffs/tariff-resolution.js";
import type { Tariff } from "../tariffs/tariff.types.js";

type DailyPriceContext = Omit<ResolveTariffInput, "date" | "serviceCatalogId" | "customerId" | "billingMode"> & {
  readonly dailyServiceCatalogId: string;
  readonly timezone: string;
};

export function createDailyPricer(resolve: TariffResolver, context: DailyPriceContext): (refDate: string) => Promise<Tariff | undefined> {
  const { timezone, dailyServiceCatalogId, ...query } = context;
  const prices = new Map<string, Promise<Tariff | undefined>>();
  // Lazily load once, on first use; merely wiring a composition cannot change current charging.
  let book: ReturnType<NonNullable<TariffResolver["dailyBook"]>> | undefined;
  async function price(refDate: string): Promise<Tariff | undefined> {
    const date = endOfLocalDay(refDate, timezone) // LEIDIA:fim-do-dia
    if (!resolve.dailyBook) return resolveDailyTariff(resolve, { ...query, dailyServiceCatalogId, date });
    const loaded = await (book ??= resolve.dailyBook(query.tenantId, [dailyServiceCatalogId], timezone));
    for (const instant of [date, ...loaded.lastEndsWithin(refDate)]) { // LEIDIA:recuo
      const tariff = await loaded.resolve({ ...query, serviceCatalogId: dailyServiceCatalogId, date: instant });
      if (tariff) return tariff;
    }
    return undefined;
  }
  return (refDate) => {
    const memo = prices.get(refDate) // LEIDIA:memo
    if (memo) return memo;
    const pending = price(refDate);
    prices.set(refDate, pending);
    return pending;
  };
}
