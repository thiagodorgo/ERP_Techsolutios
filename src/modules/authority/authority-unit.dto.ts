import type { AuthorityUnit } from "./authority-unit.types.js";

// B-LEG-M09-02 — DTO do CONSOLE (superfície autenticada do ERP). O que NUNCA sai: `tenantId` (resolvido
// pelo ator/claim; nunca ecoado — §2 item 8) e qualquer segredo (unidade não tem credencial). O resto é
// cadastro puro: kind/name/pai/pátio padrão/ativo + auditoria de ids (createdBy/updatedBy são userIds do
// console, não PII externa).

export type AuthorityUnitDto = {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly parentUnitId: string | null;
  readonly defaultYardId: string | null;
  readonly isActive: boolean;
  readonly createdBy: string | null;
  readonly updatedBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export function toAuthorityUnitDto(unit: AuthorityUnit): AuthorityUnitDto {
  return {
    id: unit.id,
    kind: unit.kind,
    name: unit.name,
    parentUnitId: unit.parentUnitId,
    defaultYardId: unit.defaultYardId,
    isActive: unit.isActive,
    createdBy: unit.createdBy,
    updatedBy: unit.updatedBy,
    createdAt: unit.createdAt.toISOString(),
    updatedAt: unit.updatedAt.toISOString(),
  };
}

export function toAuthorityUnitListDto(units: readonly AuthorityUnit[]): {
  readonly data: readonly AuthorityUnitDto[];
} {
  return { data: units.map(toAuthorityUnitDto) };
}
