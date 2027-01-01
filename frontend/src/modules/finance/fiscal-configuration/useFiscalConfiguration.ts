import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { ApiError } from "../../../services/api/client";
import { readAllPages } from "../../../services/api/read-all-pages";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { listBranchesFromApi } from "../../registry/branches/branches.service";
import { listCitiesFromApi } from "../../registry/cities/cities.service";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { FiscalConfigurationForbiddenError } from "./fiscal-configuration.adapter";
import type { CityNames } from "./fiscal-configuration.labels";
import { getFiscalConfiguration, getYardChargeLinks } from "./fiscal-configuration.service";
import type { FiscalConfiguration, FiscalOption, YardChargeLinks } from "./fiscal-configuration.types";

export type LoadFailure = "forbidden" | "error";
type Slot<T> = { readonly owner: string; readonly data: T | null; readonly failure: LoadFailure | null; readonly at: string | null };

const failureOf = (error: unknown): LoadFailure =>
  error instanceof FiscalConfigurationForbiddenError || (error instanceof ApiError && (error.status === 401 || error.status === 403)) ? "forbidden" : "error";

/**
 * Leitura que pertence a UM dono (organização, ou organização + pátio): trocou o dono, o que está na tela some na mesma
 * hora, e a resposta atrasada do anterior é descartada. Falha depois de uma leitura boa mantém o dado e marca desatualizado.
 */
function useOwnedRead<T>(owner: string, enabled: boolean, read: () => Promise<T>) {
  const [slot, setSlot] = useState<Slot<T>>({ owner, data: null, failure: null, at: null });
  const [gate] = useState(createLatestRequestGate);
  const readRef = useRef(read);
  readRef.current = read;

  const refresh = useCallback(async () => {
    const ticket = gate.begin();
    if (!enabled) return;
    try {
      const data = await readRef.current();
      if (gate.isLatest(ticket)) setSlot({ owner, data, failure: null, at: new Date().toISOString() });
    } catch (error) {
      if (!gate.isLatest(ticket)) return;
      const failure = failureOf(error);
      setSlot((current) => (current.owner === owner && failure === "error" ? { ...current, failure } : { owner, data: null, failure, at: null }));
    }
  }, [enabled, gate, owner]);

  useEffect(() => {
    void refresh();
    return () => gate.invalidate();
  }, [gate, refresh]);

  const mine = slot.owner === owner;
  return { data: mine ? slot.data : null, failure: mine ? slot.failure : null, lastUpdatedAt: mine ? slot.at : null, refresh };
}

const NO_NAMES: { readonly branches: readonly FiscalOption[]; readonly cities: CityNames } = { branches: [], cities: new Map() };

export function readFiscalReferenceLists(context: Parameters<typeof listBranchesFromApi>[0]) {
  return Promise.all([
    readAllPages((page) => listBranchesFromApi(context, page)),
    readAllPages((page) => listYardsFromApi(context, page)),
  ]);
}

export function useFiscalConfiguration() {
  const { context, ready } = useFinanceApiContext();
  const organization = context.tenantId ?? "";
  const configuration = useOwnedRead<FiscalConfiguration>(organization, ready, () => getFiscalConfiguration(context));
  const [names, setNames] = useState({ owner: organization, read: false, ...NO_NAMES });

  // Nomes de filial e de município são apoio: sem eles a tela continua, e o município aparece pelo código, dito com clareza.
  useEffect(() => {
    if (!ready) return undefined;
    let alive = true;
    void readFiscalReferenceLists(context).then(([branches, yards]) => {
      if (!alive) return;
      const cities = new Map<string, string>();
      for (const yard of yards.items) {
        if (yard.cityIbgeCode && yard.addressCity) cities.set(yard.cityIbgeCode, yard.addressState ? `${yard.addressCity}/${yard.addressState}` : yard.addressCity);
      }
      setNames({ owner: organization, read: true, branches: branches.items.map(({ id, name }) => ({ id, name })), cities });
    });
    return () => {
      alive = false;
    };
  }, [context, organization, ready]);

  const own = names.owner === organization ? names : NO_NAMES;
  const catalog = useCatalogCityNames(context, organization, names.owner === organization && names.read, configuration.data, own.cities);
  const cities = useMemo<CityNames>(() => new Map([...catalog, ...own.cities]), [catalog, own.cities]);
  return useMemo(() => ({ context, organization, configuration, branches: own.branches, cities }), [cities, configuration, context, organization, own.branches]);
}

/** Município que nenhum pátio nomeia (cidade em branco no cadastro do pátio): o nome vem do catálogo de cidades. */
function useCatalogCityNames(context: ReturnType<typeof useFinanceApiContext>["context"], organization: string, yardsRead: boolean, data: FiscalConfiguration | null, known: CityNames): CityNames {
  const [found, setFound] = useState<{ readonly owner: string; readonly cities: CityNames }>({ owner: organization, cities: NO_NAMES.cities });
  const missing = !yardsRead || !data ? "" : [...new Set([...data.yards.map((yard) => yard.cityIbgeCode), ...data.classifications.map((item) => item.serviceMunicipalityCode)])]
    .filter((code): code is string => Boolean(code) && !known.has(code!)).sort().join(",");

  useEffect(() => {
    if (!missing) return undefined;
    let alive = true;
    void Promise.all(missing.split(",").map(async (code) => {
      const { items } = await listCitiesFromApi(context, { search: code, kind: "MUNICIPIO", wholeCatalog: true });
      return items.find((city) => city.code === code);
    })).then((rows) => {
      if (!alive) return;
      setFound({ owner: organization, cities: new Map(rows.flatMap((city) => (city ? [[city.code, city.uf ? `${city.name}/${city.uf}` : city.name] as const] : []))) });
    });
    return () => {
      alive = false;
    };
  }, [context, missing, organization]);

  return found.owner === organization ? found.cities : NO_NAMES.cities;
}

export function useYardChargeLinks(yardId: string | null) {
  const { context, ready } = useFinanceApiContext();
  return useOwnedRead<YardChargeLinks>(`${context.tenantId ?? ""}|${yardId ?? ""}`, ready && yardId !== null, () => getYardChargeLinks(context, yardId!));
}
