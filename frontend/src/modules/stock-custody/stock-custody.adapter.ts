import type { StockAgingBin, StockAgingTotal, StockItem, StockOption, StockReport } from "./stock-custody.types";

type Raw = Record<string, unknown>;

/** Envelope fora do contrato é erro (a tela não mostra número que não entendeu); linha fora do contrato não entra. */
export function adaptStockReport(input: unknown): StockReport {
  const envelope = record(input);
  const raw = record(envelope?.data) ?? envelope;
  if (!raw || !Array.isArray(raw.items) || !Array.isArray(raw.aging)) throw new Error("Resposta do estoque em custódia fora do contrato.");
  return {
    items: raw.items.flatMap((item) => adaptItem(item) ?? []),
    total: count(raw.total),
    totalIntegral: money(raw.totalIntegral),
    totalCapped: money(raw.totalCapped),
    limit: count(raw.limit),
    offset: count(raw.offset),
    currency: text(raw.currency) ?? "BRL",
    capDays: count(raw.capDays),
    aging: raw.aging.map(adaptBin),
    over30: adaptTotal(raw.over30),
    over90: adaptTotal(raw.over90),
  };
}

/** Pátios que a pessoa pode filtrar: a lista já vem do servidor recortada pelo acesso dela, com o nome em `label`. */
export function adaptYardOptions(input: unknown): readonly StockOption[] {
  const envelope = record(input);
  const raw = record(envelope?.data) ?? envelope;
  if (!raw || !Array.isArray(raw.yards)) return [];
  return raw.yards.flatMap((item) => {
    const yard = record(item);
    const id = text(yard?.id);
    const name = text(yard?.label);
    return id && name ? [{ id, name }] : [];
  });
}

function adaptItem(input: unknown): StockItem | null {
  const raw = record(input);
  const processId = text(raw?.processId);
  if (!raw || !processId || typeof raw.days !== "number" || !Number.isFinite(raw.days)) return null;
  return {
    processId,
    plate: text(raw.plate),
    brand: text(raw.brand),
    model: text(raw.model),
    vehicleTypeName: text(raw.vehicleTypeName),
    yardName: text(raw.yardName),
    branchName: text(raw.branchName),
    enteredAt: text(raw.enteredAt),
    days: raw.days,
    integralDue: typeof raw.integralDue === "string" ? raw.integralDue : undefined,
    cappedDue: typeof raw.cappedDue === "string" ? raw.cappedDue : undefined,
  };
}

function adaptBin(input: unknown): StockAgingBin {
  const raw = record(input);
  const key = text(raw?.key);
  if (!raw || !key) throw new Error("Faixa de permanência fora do contrato.");
  return { key, minDays: count(raw.minDays), maxDays: raw.maxDays === null ? null : count(raw.maxDays), ...adaptTotal(raw) };
}

function adaptTotal(input: unknown): StockAgingTotal {
  const raw = record(input);
  return { count: count(raw?.count), integralDue: money(raw?.integralDue) };
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error("Número do estoque em custódia fora do contrato.");
  return value;
}
function money(value: unknown): string | undefined { return typeof value === "string" && value.trim() !== "" ? value : undefined; }
function text(value: unknown): string | null { return typeof value === "string" && value.trim() !== "" ? value : null; }
function record(value: unknown): Raw | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null; }
