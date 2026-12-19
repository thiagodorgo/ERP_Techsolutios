import type { CostCenterItem, CostCentersData } from "./cost-centers.types";

type RecordLike = Record<string, unknown>;

function record(value: unknown): RecordLike | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordLike : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function adaptCostCenter(value: unknown): CostCenterItem | null {
  const item = record(value);
  const id = text(item?.id);
  const name = text(item?.name);
  const createdAt = text(item?.createdAt);
  if (!id || !name || !createdAt || typeof item?.isActive !== "boolean") return null;
  return {
    id,
    name,
    description: typeof item.description === "string" ? item.description : null,
    isActive: item.isActive,
    createdAt,
    updatedAt: text(item.updatedAt),
  };
}

export function adaptCostCentersResponse(payload: unknown, source: CostCentersData["source"]): CostCentersData {
  const root = record(payload);
  const data = record(root?.data);
  const rawItems = Array.isArray(root?.items) ? root.items : Array.isArray(data?.items) ? data.items : [];
  const items = rawItems.map(adaptCostCenter).filter((item): item is CostCenterItem => item !== null);
  const rawPagination = record(root?.pagination) ?? record(data?.pagination);
  return {
    items,
    pagination: {
      limit: number(rawPagination?.limit) ?? items.length,
      offset: number(rawPagination?.offset) ?? 0,
      total: number(rawPagination?.total) ?? items.length,
    },
    source,
  };
}
