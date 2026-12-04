import type { FinancialInstitutionItem } from "./financial-institutions.types";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function adaptFinancialInstitution(value: unknown): FinancialInstitutionItem | null {
  const item = record(value);
  if (!item || !text(item.id) || !text(item.name)) return null;
  return {
    id: text(item.id),
    name: text(item.name),
    isActive: item.isActive === true,
    aliases: Array.isArray(item.aliases) ? item.aliases.filter((alias): alias is string => typeof alias === "string") : [],
    isGlobal: item.isGlobal === true,
    processCount: typeof item.processCount === "number" && Number.isFinite(item.processCount) ? item.processCount : 0,
    createdByName: typeof item.createdByName === "string" ? item.createdByName : null,
    createdAt: text(item.createdAt),
    updatedAt: text(item.updatedAt) || undefined,
  };
}

export function adaptFinancialInstitutionList(response: unknown): FinancialInstitutionItem[] {
  const envelope = record(response);
  const data = record(envelope?.data);
  const source = Array.isArray(envelope?.items) ? envelope.items : Array.isArray(data?.items) ? data.items : [];
  return source.map(adaptFinancialInstitution).filter((item): item is FinancialInstitutionItem => item !== null);
}

/** Comparação de nomes sem acento, caixa nem espaço repetido (o servidor recusa repetição sem diferenciar maiúsculas). */
export function normalizeFinancialInstitutionName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function namesOf(item: FinancialInstitutionItem): string[] {
  return [item.name, ...item.aliases].map(normalizeFinancialInstitutionName);
}

/** B-LEG-M12-07b, t1-07 — já cadastradas (pelo nome ou por outro nome) parecidas com o que se digita. */
export function findSimilarFinancialInstitutions(
  items: readonly FinancialInstitutionItem[],
  typed: string,
  ignoreId?: string,
): FinancialInstitutionItem[] {
  const query = normalizeFinancialInstitutionName(typed);
  if (query.length < 3) return [];
  return items
    .filter((item) => item.id !== ignoreId)
    .filter((item) => namesOf(item).some((candidate) => candidate.includes(query) || query.includes(candidate)))
    .slice(0, 3);
}

/**
 * B-LEG-M12-07b, t1-08/t1-09 — escolha da financeira no dossiê: só as ativas (mais a já escolhida), filtradas pela
 * busca; `canInclude` diz se a opção "Incluir financeira «nome digitado»" cabe (há texto e nenhum nome igual).
 */
export function searchFinancialInstitutionsForProcess(
  items: readonly FinancialInstitutionItem[],
  typed: string,
  currentId: string | null,
): { readonly matches: FinancialInstitutionItem[]; readonly canInclude: boolean } {
  const query = normalizeFinancialInstitutionName(typed);
  const selectable = items.filter((item) => item.isActive || item.id === currentId);
  const matches = query ? selectable.filter((item) => namesOf(item).some((candidate) => candidate.includes(query))) : selectable;
  const exact = items.some((item) => namesOf(item).includes(query));
  return { matches, canInclude: query.length > 0 && !exact };
}
