import type {
  FinancialInstitution,
  ListFinancialInstitutionsResult,
} from "./financial-institution.types.js";

export function toFinancialInstitutionDto(institution: FinancialInstitution) {
  return {
    id: institution.id,
    name: institution.name,
    isActive: institution.isActive,
    aliases: institution.aliases ?? [],
    createdBy: institution.createdBy ?? null,
    updatedBy: institution.updatedBy ?? null,
    createdAt: institution.createdAt.toISOString(),
    updatedAt: institution.updatedAt.toISOString(),
  };
}

export function toFinancialInstitutionListDto(result: ListFinancialInstitutionsResult) {
  return {
    items: result.items.map((institution) => ({
      id: institution.id,
      name: institution.name,
      isActive: institution.isActive,
      aliases: institution.aliases ?? [],
      createdAt: institution.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}
