import type {
  ClassificationItem,
  ClassificationList,
  ClassificationType,
  ClassificationUsage,
  UsageReport,
} from "./financial-classifications.types";

type RecordLike = Record<string, unknown>;

export function adaptClassificationList(payload: unknown, type: ClassificationType): ClassificationList {
  const root = record(payload);
  const data = record(root?.data);
  const raw = array(root?.items) ?? array(data?.items) ?? [];
  const items = raw.map((item) => adaptClassification(item, type)).filter((item): item is ClassificationItem => item !== null);
  const pagination = record(root?.pagination) ?? record(data?.pagination);
  return {
    items,
    pagination: {
      limit: finiteNumber(pagination?.limit) ?? 20,
      offset: finiteNumber(pagination?.offset) ?? 0,
      total: finiteNumber(pagination?.total) ?? items.length,
    },
  };
}

export function adaptClassificationItem(payload: unknown, type: ClassificationType): ClassificationItem | null {
  const root = record(payload);
  return adaptClassification(record(root?.data) ?? root, type);
}

export function adaptUsageReport(payload: unknown): UsageReport {
  const root = record(payload);
  const data = record(root?.data) ?? root;
  const months = array(data?.months)?.filter((month): month is string => typeof month === "string") ?? [];
  const items = (array(data?.items) ?? []).map(adaptUsage).filter((item): item is ClassificationUsage => item !== null);
  return { months, items };
}

export function formatCents(value: string): string {
  if (!/^-?\d+$/.test(value)) return "—";
  const cents = BigInt(value);
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = absolute / 100n;
  const fraction = String(absolute % 100n).padStart(2, "0");
  return `${negative ? "-" : ""}R$ ${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(whole)},${fraction}`;
}

export function findSimilarNames(input: string, items: readonly ClassificationItem[]): string[] {
  const candidate = normalizeName(input);
  if (candidate.length < 3) return [];
  return items
    .filter((item) => {
      const current = normalizeName(item.name);
      return current.includes(candidate) || candidate.includes(current);
    })
    .slice(0, 3)
    .map((item) => item.name);
}

export function labelForType(type: ClassificationType) {
  if (type === "costCenter") return { singular: "centro de custo", plural: "Centros de custo", create: "Novo centro de custo" };
  if (type === "origin") return { singular: "origem", plural: "Origens das contas", create: "Nova origem" };
  return { singular: "histórico", plural: "Históricos bancários", create: "Novo histórico" };
}

function adaptClassification(input: unknown, type: ClassificationType): ClassificationItem | null {
  const item = record(input);
  const id = text(item?.id);
  const name = text(item?.name);
  const isActive = boolean(item?.isActive) ?? boolean(item?.is_active);
  if (!id || !name || isActive === undefined) return null;
  return {
    id,
    type,
    name,
    description: text(item?.description) ?? null,
    isActive,
    isGlobal: type === "costCenter" ? false : (boolean(item?.isGlobal) ?? boolean(item?.is_global) ?? false),
    createdAt: text(item?.createdAt) ?? text(item?.created_at) ?? "",
  };
}

function adaptUsage(input: unknown): ClassificationUsage | null {
  const item = record(input);
  const id = text(item?.id);
  const name = text(item?.name);
  const amount = integerString(item?.openAmountCents);
  const average = integerString(item?.averageOpenAmountCents);
  const count = finiteNumber(item?.openTitleCount);
  if (!id || !name || amount === undefined || average === undefined || count === undefined) return null;
  const monthlySeries = (array(item?.monthlySeries) ?? []).flatMap((point) => {
    const value = record(point);
    const month = text(value?.month);
    const openAmountCents = integerString(value?.openAmountCents);
    return month && openAmountCents !== undefined ? [{ month, openAmountCents }] : [];
  });
  return {
    id,
    name,
    isActive: boolean(item?.isActive) ?? false,
    isGlobal: boolean(item?.isGlobal) ?? false,
    openTitleCount: count,
    openAmountCents: amount,
    lastUsedAt: text(item?.lastUsedAt) ?? null,
    usedLast90Days: boolean(item?.usedLast90Days) ?? false,
    monthlySeries,
    averageOpenAmountCents: average,
  };
}

function normalizeName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
}
function record(value: unknown): RecordLike | undefined { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordLike : undefined; }
function array(value: unknown): unknown[] | undefined { return Array.isArray(value) ? value : undefined; }
function text(value: unknown): string | undefined { return typeof value === "string" && value.trim() ? value.trim() : undefined; }
function boolean(value: unknown): boolean | undefined { return typeof value === "boolean" ? value : undefined; }
function finiteNumber(value: unknown): number | undefined { return typeof value === "number" && Number.isFinite(value) ? value : undefined; }
function integerString(value: unknown): string | undefined { return typeof value === "string" && /^-?\d+$/.test(value) ? value : undefined; }
