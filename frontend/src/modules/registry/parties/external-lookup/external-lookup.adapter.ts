import type {
  ExternalLookupLimitItem,
  ExternalLookupLimitPage,
  ExternalLookupLimitUpdate,
} from "./external-lookup.types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUSINESS_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT_PAGE_KEYS = ["businessDate", "resetsAt", "items", "nextCursor"] as const;
const LIMIT_ITEM_KEYS = ["userId", "name", "dailyLimit", "usedToday", "unsettledToday", "remainingToday", "updatedAt"] as const;

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} inválido.`);
  return value as Record<string, unknown>;
}

export function assertExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const actual = Object.keys(value).sort();
  const expected = [...allowed].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} contém campos inesperados.`);
  }
}

function unwrapData(value: unknown, label: string): unknown {
  const envelope = requireRecord(value, label);
  assertExactKeys(envelope, ["data"], `${label} envelope`);
  return envelope.data;
}

function requireInteger(value: unknown, label: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} inválido.`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} inválido.`);
  return value;
}

export function requireIsoDate(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text) || Number.isNaN(Date.parse(text))) throw new Error(`${label} inválido.`);
  return text;
}

function adaptItem(value: unknown): ExternalLookupLimitItem {
  const raw = requireRecord(value, "external lookup limit item");
  assertExactKeys(raw, LIMIT_ITEM_KEYS, "external lookup limit item");
  const userId = requireString(raw.userId, "userId");
  if (!UUID.test(userId)) throw new Error("userId inválido.");
  return {
    userId,
    name: requireString(raw.name, "name"),
    dailyLimit: requireInteger(raw.dailyLimit, "dailyLimit", 1, 10000),
    usedToday: requireInteger(raw.usedToday, "usedToday"),
    unsettledToday: requireInteger(raw.unsettledToday, "unsettledToday"),
    remainingToday: requireInteger(raw.remainingToday, "remainingToday"),
    updatedAt: requireIsoDate(raw.updatedAt, "updatedAt"),
  };
}

export function adaptExternalLookupLimitPage(value: unknown): ExternalLookupLimitPage {
  const raw = requireRecord(unwrapData(value, "external lookup limits"), "external lookup limits");
  assertExactKeys(raw, LIMIT_PAGE_KEYS, "external lookup limits");
  if (typeof raw.businessDate !== "string" || !BUSINESS_DATE.test(raw.businessDate)) {
    throw new Error("businessDate inválido.");
  }
  if (!Array.isArray(raw.items)) throw new Error("items inválido.");
  if (raw.nextCursor !== null && (typeof raw.nextCursor !== "string" || !raw.nextCursor)) {
    throw new Error("nextCursor inválido.");
  }
  return {
    businessDate: raw.businessDate,
    resetsAt: requireIsoDate(raw.resetsAt, "resetsAt"),
    items: raw.items.map(adaptItem),
    nextCursor: raw.nextCursor,
  };
}

export function adaptExternalLookupLimitUpdate(value: unknown): ExternalLookupLimitUpdate {
  const raw = requireRecord(unwrapData(value, "external lookup limit update"), "external lookup limit update");
  assertExactKeys(raw, ["userId", "dailyLimit"], "external lookup limit update");
  const userId = requireString(raw.userId, "userId");
  if (!UUID.test(userId)) throw new Error("userId inválido.");
  return {
    userId,
    dailyLimit: raw.dailyLimit === null ? null : requireInteger(raw.dailyLimit, "dailyLimit", 1, 10000),
  };
}
