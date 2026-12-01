import type { GeographicCode, ListGeographicCodeResult } from "./geographic-code.types.js";

export function toGeographicCodeDto(code: GeographicCode) {
  return {
    id: code.id,
    tenantId: code.tenantId,
    kind: code.kind,
    code: code.code,
    name: code.name,
    uf: code.uf ?? null,
    version: code.version,
    isAttended: code.isAttended,
    createdAt: code.createdAt.toISOString(),
    updatedAt: code.updatedAt.toISOString(),
  };
}

export function toGeographicCodeListDto(result: ListGeographicCodeResult) {
  return {
    items: result.items.map((code) => ({
      id: code.id,
      tenantId: code.tenantId,
      kind: code.kind,
      code: code.code,
      name: code.name,
      uf: code.uf ?? null,
      version: code.version,
      isAttended: code.isAttended,
      createdAt: code.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}