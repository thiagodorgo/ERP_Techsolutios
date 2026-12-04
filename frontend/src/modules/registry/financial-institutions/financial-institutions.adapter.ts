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
