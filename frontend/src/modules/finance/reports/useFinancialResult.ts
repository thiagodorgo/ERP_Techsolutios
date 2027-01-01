import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { useServerRead } from "../useServerRead";
import { getFinancialResult, getFinancialResultScopes } from "./financial-result.service";
import type { FinancialResultFilters } from "./financial-result.types";

export function useFinancialResult(filters: FinancialResultFilters) {
  const { context } = useFinanceApiContext();
  return useServerRead(JSON.stringify([context.tenantId, filters]), () => getFinancialResult(context, filters));
}

export function useFinancialResultScopes() {
  const { context } = useFinanceApiContext();
  return useServerRead(JSON.stringify([context.tenantId, "result-scopes"]), () => getFinancialResultScopes(context));
}
