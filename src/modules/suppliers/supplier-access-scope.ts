import type { Prisma } from "@prisma/client";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { SupplierError } from "./supplier.types.js";

// B-LEG-M09-03a-v — vínculo cadastral explícito do prestador (D-DONO-0512-Q-M09-03-VINCULO-B) e a
// regra ÚNICA de visibilidade do cadastro (Emenda 03a-v-VOLTA-R, R1). Toda porta que lê ou escreve
// um Supplier por ator (GET lista/total/detalhe, PATCH com e sem accessScopes, filhos e consumidores)
// usa buildSupplierVisibilityWhere; no Postgres o filtro é executado pelo banco e, em memória, pelo
// intérprete matchesSupplierWhere sobre o MESMO objeto — não há segunda implementação da regra.

export const SUPPLIER_ACCESS_SCOPE_TYPES = ["BRANCH", "YARD", "AUTHORITY"] as const;
export type SupplierAccessScopeType = (typeof SUPPLIER_ACCESS_SCOPE_TYPES)[number];

export type SupplierAccessScopeItem = {
  readonly type: SupplierAccessScopeType;
  readonly resourceId: string;
};

export type SupplierAccessScopeRecord = SupplierAccessScopeItem & {
  readonly id: string;
  readonly isActive: boolean;
};

// Acesso de LEITURA do ator, resolvido no servidor (nunca do corpo/query):
// - isLinkedDriver: existe TowDriver ATIVO do ator no tenant (Q-VOLTA-03 = A: mesmo com supplier_id nulo);
// - ownSupplierId: prestador do vínculo de motorista (null = motorista sem prestador, não vê nada);
// - visibilityScope: concessões pelo leitor CANÔNICO (Q-VOLTA-01 = A: filial legada + pátios derivados).
export type SupplierActorAccess = {
  readonly isLinkedDriver: boolean;
  readonly ownSupplierId: string | null;
  readonly visibilityScope: EffectiveUserAccessScope;
};

export type SupplierVisibilityActor = {
  readonly tenantId: string;
};

export function buildSupplierVisibilityWhere(
  actor: SupplierVisibilityActor,
  access: SupplierActorAccess,
): Prisma.SupplierWhereInput {
  const tenant = { tenant_id: actor.tenantId };
  // Motorista vinculado tem precedência sobre qualquer concessão (inclusive ORGANIZATION).
  if (access.isLinkedDriver && access.ownSupplierId === null) return { ...tenant, id: { in: [] } };
  if (access.isLinkedDriver && access.ownSupplierId !== null) return { ...tenant, id: access.ownSupplierId };
  if (access.visibilityScope.organizationWide) return { ...tenant };
  const branchIds = [...access.visibilityScope.branchIds];
  const yardIds = [...access.visibilityScope.yardIds];
  const authorityIds = [...access.visibilityScope.authorityIds];
  if (branchIds.length === 0 && yardIds.length === 0 && authorityIds.length === 0) {
    // Escopo vazio (sem concessão, sem filial legada, sem derivado; ou só TEAM): nada é visível.
    return { ...tenant, id: { in: [] } };
  }
  return {
    ...tenant,
    access_scopes: {
      some: {
        tenant_id: actor.tenantId,
        is_active: true,
        OR: [
          { scope_type: "BRANCH", branch_id: { in: branchIds } },
          { scope_type: "YARD", yard_id: { in: yardIds } },
          { scope_type: "AUTHORITY", jurisdiction_profile_id: { in: authorityIds } },
        ],
      },
    },
  };
}

// Visibilidade do PAI exigida dos filhos ProviderVehicle/TowDriver (462 §3): o MESMO construtor, pela
// relação supplier. `null` = sem conjunção de pai, só para ORGANIZATION explícita de não motorista (o
// alcance organizacional aos registros históricos com supplier_id nulo permanece, R1-Q03). Restrito e
// motorista recebem o construtor; supplier_id nulo não satisfaz relação nenhuma.
export function buildSupplierChildParentWhere(
  actor: SupplierVisibilityActor,
  access: SupplierActorAccess,
): Prisma.SupplierWhereInput | null {
  if (!access.isLinkedDriver && access.visibilityScope.organizationWide) return null;
  return buildSupplierVisibilityWhere(actor, access);
}

// Alçada de ESCRITA do array (VINCULO-ESCRITA-B): só concessões EXPLÍCITAS persistidas, sem herança.
export function isManageableSupplierScope(
  scope: EffectiveUserAccessScope,
  item: SupplierAccessScopeItem,
): boolean {
  if (scope.organizationWide) return true;
  if (item.type === "BRANCH") return scope.branchIds.has(item.resourceId);
  if (item.type === "YARD") return scope.yardIds.has(item.resourceId);
  if (item.type === "AUTHORITY") return scope.authorityIds.has(item.resourceId);
  return false;
}

export function scopeKey(item: SupplierAccessScopeItem): string {
  return `${item.type}:${item.resourceId.toLowerCase()}`;
}

export function supplierNotFoundError(): SupplierError {
  return new SupplierError(404, "SUPPLIER_NOT_FOUND", "not_found", "Supplier was not found.");
}

export function supplierForbiddenError(): SupplierError {
  return new SupplierError(403, "SUPPLIER_FORBIDDEN", "access_scope_forbidden", "Access scope change is not allowed.");
}

export function accessScopeRequiredError(): SupplierError {
  return new SupplierError(422, "SUPPLIER_INVALID", "access_scope_required", "At least one access scope is required.");
}

export function accessScopeTargetNotFoundError(): SupplierError {
  return new SupplierError(404, "SUPPLIER_NOT_FOUND", "access_scope_target_not_found", "Supplier was not found.");
}

export const EMPTY_EFFECTIVE_SCOPE: EffectiveUserAccessScope = Object.freeze({
  organizationWide: false,
  branchIds: new Set<string>(),
  yardIds: new Set<string>(),
  teamIds: new Set<string>(),
  authorityIds: new Set<string>(),
});

export const EMPTY_SUPPLIER_ACCESS: SupplierActorAccess = Object.freeze({
  isLinkedDriver: false,
  ownSupplierId: null,
  visibilityScope: EMPTY_EFFECTIVE_SCOPE,
});

// Intérprete do subconjunto de Prisma.SupplierWhereInput produzido por buildSupplierVisibilityWhere
// (e por AND com filtros de lista). Usado SOMENTE pelo repositório em memória, para que a regra viva
// num lugar só: o objeto do construtor. Forma desconhecida → erro (fail-closed), nunca "casa".
export type SupplierRowForWhere = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly document?: string;
  readonly category?: string;
  readonly isActive: boolean;
};

export type SupplierLinkRowForWhere = {
  readonly tenantId: string;
  readonly supplierId: string;
  readonly type: SupplierAccessScopeType;
  readonly resourceId: string;
  readonly isActive: boolean;
};

export function matchesSupplierWhere(
  row: SupplierRowForWhere,
  links: readonly SupplierLinkRowForWhere[],
  where: Prisma.SupplierWhereInput,
): boolean {
  for (const [key, value] of Object.entries(where)) {
    if (value === undefined) continue;
    if (key === "AND") {
      const parts = Array.isArray(value) ? value : [value];
      if (!parts.every((part) => matchesSupplierWhere(row, links, part as Prisma.SupplierWhereInput))) return false;
      continue;
    }
    if (key === "tenant_id") {
      if (!matchesScalar(row.tenantId, value)) return false;
      continue;
    }
    if (key === "id") {
      if (!matchesScalar(row.id, value)) return false;
      continue;
    }
    if (key === "OR") {
      const parts = value as readonly Prisma.SupplierWhereInput[];
      if (!parts.some((part) => matchesSupplierWhere(row, links, part))) return false;
      continue;
    }
    if (key === "is_active") {
      if (row.isActive !== value) return false;
      continue;
    }
    if (key === "name" || key === "document" || key === "category") {
      const actual = key === "name" ? row.name : key === "document" ? row.document : row.category;
      if (!matchesText(actual, value)) return false;
      continue;
    }
    if (key === "access_scopes") {
      const relation = value as { readonly some?: Record<string, unknown> };
      if (!relation.some || Object.keys(relation).length !== 1) throw new Error("unsupported_supplier_where_relation");
      const own = links.filter((link) => link.supplierId === row.id && link.tenantId === row.tenantId);
      if (!own.some((link) => matchesLinkWhere(link, relation.some!))) return false;
      continue;
    }
    throw new Error(`unsupported_supplier_where_key:${key}`);
  }
  return true;
}

function matchesLinkWhere(link: SupplierLinkRowForWhere, where: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(where)) {
    if (value === undefined) continue;
    if (key === "OR") {
      const parts = value as readonly Record<string, unknown>[];
      if (!parts.some((part) => matchesLinkWhere(link, part))) return false;
      continue;
    }
    if (key === "AND") {
      const parts = (Array.isArray(value) ? value : [value]) as readonly Record<string, unknown>[];
      if (!parts.every((part) => matchesLinkWhere(link, part))) return false;
      continue;
    }
    if (key === "tenant_id") {
      if (!matchesScalar(link.tenantId, value)) return false;
      continue;
    }
    if (key === "is_active") {
      if (link.isActive !== value) return false;
      continue;
    }
    if (key === "scope_type") {
      if (!matchesScalar(link.type, value)) return false;
      continue;
    }
    if (key === "branch_id" || key === "yard_id" || key === "jurisdiction_profile_id") {
      const expectedType = key === "branch_id" ? "BRANCH" : key === "yard_id" ? "YARD" : "AUTHORITY";
      const column = link.type === expectedType ? link.resourceId : null;
      if (column === null || !matchesScalar(column, value)) return false;
      continue;
    }
    throw new Error(`unsupported_supplier_link_where_key:${key}`);
  }
  return true;
}

function matchesScalar(actual: string, expected: unknown): boolean {
  if (typeof expected === "string") return actual === expected;
  if (expected && typeof expected === "object") {
    const keys = Object.keys(expected);
    if (keys.length === 1 && keys[0] === "in") {
      return ((expected as { readonly in: readonly string[] }).in).includes(actual);
    }
    if (keys.length === 1 && keys[0] === "equals") return actual === (expected as { readonly equals: string }).equals;
  }
  throw new Error("unsupported_supplier_where_scalar");
}

function matchesText(actual: string | undefined, expected: unknown): boolean {
  if (typeof expected === "string") return actual === expected;
  if (expected && typeof expected === "object" && "contains" in expected) {
    const needle = String((expected as { readonly contains: unknown }).contains).toLowerCase();
    return actual !== undefined && actual.toLowerCase().includes(needle);
  }
  throw new Error("unsupported_supplier_where_text");
}
