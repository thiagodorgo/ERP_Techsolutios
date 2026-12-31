import { readAllPages } from "../../../services/api/read-all-pages";
import { apiRequest } from "../../../services/api/client";
import { adaptFinancialInstitution, adaptFinancialInstitutionList } from "./financial-institutions.adapter";
import type { FinancialInstitutionApiContext, FinancialInstitutionItem, FinancialInstitutionPayload } from "./financial-institutions.types";

export async function listFinancialInstitutions(context: FinancialInstitutionApiContext): Promise<FinancialInstitutionItem[]> {
  const { items } = await readAllPages(async ({ limit, offset }) => {
    const response = await apiRequest<{ pagination?: { total?: number } }>(`/financial-institutions?limit=${limit}${offset ? `&offset=${offset}` : ""}`, context);
    const page = adaptFinancialInstitutionList(response);
    return { items: page, pagination: { total: response?.pagination?.total ?? page.length }, source: "api" };
  });
  return items;
}

export async function getFinancialInstitution(context: FinancialInstitutionApiContext, id: string, signal?: AbortSignal): Promise<FinancialInstitutionItem> {
  const response = await apiRequest<unknown>(`/financial-institutions/${encodeURIComponent(id)}`, { ...context, signal });
  const item = adaptFinancialInstitution((response as { data?: unknown }).data ?? response);
  if (!item) throw new Error("Não foi possível abrir a financeira.");
  return item;
}

export async function createFinancialInstitution(context: FinancialInstitutionApiContext, payload: FinancialInstitutionPayload): Promise<FinancialInstitutionItem> {
  const response = await apiRequest<unknown>("/financial-institutions", { ...context, method: "POST", body: payload });
  const item = adaptFinancialInstitution((response as { data?: unknown }).data ?? response);
  if (!item) throw new Error("O servidor não devolveu a financeira cadastrada.");
  return item;
}

export async function updateFinancialInstitution(context: FinancialInstitutionApiContext, id: string, payload: Partial<FinancialInstitutionPayload>): Promise<FinancialInstitutionItem> {
  const response = await apiRequest<unknown>(`/financial-institutions/${encodeURIComponent(id)}`, { ...context, method: "PATCH", body: payload });
  const item = adaptFinancialInstitution((response as { data?: unknown }).data ?? response);
  if (!item) throw new Error("O servidor não devolveu a financeira atualizada.");
  return item;
}
