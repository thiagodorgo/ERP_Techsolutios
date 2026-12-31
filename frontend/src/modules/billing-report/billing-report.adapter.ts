import type { BillingItem, BillingLine, BillingMonth, BillingOption, BillingReport, BillingScopes } from "./billing-report.types";

type Raw = Record<string, unknown>;

/** Resposta fora do contrato é erro, inclusive uma linha só: a tela nunca mostra lista que não fecha com o total. */
export function adaptBillingReport(input: unknown): BillingReport {
  const raw = record(record(input)?.data);
  const totals = record(raw?.totals);
  if (!raw || !totals || !Array.isArray(raw.items) || !Array.isArray(raw.series12Months)) throw outOfContract();
  return {
    items: raw.items.map(adaptItem),
    total: count(raw.total),
    limit: count(raw.limit),
    offset: count(raw.offset),
    currency: text(raw.currency),
    totals: {
      total: money(totals.total),
      average: money(totals.average),
      processCount: count(totals.processCount),
      adjustedProcessCount: count(totals.adjustedProcessCount),
      yardCount: count(totals.yardCount),
      ...(totals.days === undefined ? {} : { days: count(totals.days) }),
    },
    pendingReviewCount: count(raw.pendingReviewCount),
    notice: text(raw.notice),
    months: raw.series12Months.map(adaptMonth),
  };
}

/** Pátios e filiais que a pessoa pode filtrar: a lista já vem do servidor recortada pelo acesso dela. */
export function adaptBillingScopes(input: unknown): BillingScopes {
  const raw = record(record(input)?.data);
  return { yards: options(raw?.yards), branches: options(raw?.branches) };
}

function options(input: unknown): readonly BillingOption[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((item) => {
    const id = text(record(item)?.id);
    const name = text(record(item)?.label);
    return id && name ? [{ id, name }] : [];
  });
}

function adaptItem(input: unknown): BillingItem {
  const raw = record(input);
  if (!raw || !Array.isArray(raw.lines) || typeof raw.groupKey !== "string") throw outOfContract();
  return {
    key: raw.groupKey,
    processId: typeof raw.processId === "string" ? raw.processId : "",
    plate: text(raw.plate),
    brand: text(raw.brand),
    model: text(raw.model),
    vehicleTypeName: text(raw.vehicleTypeName),
    yardId: text(raw.yardId),
    yardName: text(raw.yardName),
    branchId: text(raw.branchId),
    branchName: text(raw.branchName),
    description: text(raw.description),
    serviceCatalogId: text(raw.serviceCatalogId),
    enteredAt: text(raw.enteredAt),
    exitedAt: text(raw.exitedAt),
    removalDocumentNumber: text(raw.removalDocumentNumber),
    ownerName: text(raw.ownerName),
    historical: raw.source === "historical",
    adjusted: raw.adjusted === true,
    fiscalNumbers: Array.isArray(raw.publicDfeReference) ? raw.publicDfeReference.flatMap((value) => text(value) ?? []) : [],
    processCount: count(raw.processCount),
    ...(raw.days === undefined ? {} : { days: count(raw.days) }),
    amount: money(raw.amount),
    lines: raw.lines.map(adaptLine),
  };
}

function adaptLine(input: unknown): BillingLine {
  const raw = record(input);
  if (!raw) throw outOfContract();
  return {
    plate: text(raw.plate),
    description: text(raw.description),
    date: text(raw.date),
    eventKind: raw.eventKind === "receipt" || raw.eventKind === "reversal" ? raw.eventKind : null,
    historical: raw.source === "historical",
    selected: typeof raw.selected === "boolean" ? raw.selected : null,
    quantity: text(raw.quantity),
    unitAmount: text(raw.unitAmount),
    ...(raw.days === undefined ? {} : { days: count(raw.days) }),
    amount: money(raw.amount),
  };
}

function adaptMonth(input: unknown): BillingMonth {
  const raw = record(input);
  const competence = text(raw?.competence);
  if (!competence || !/^\d{4}-\d{2}$/.test(competence)) throw outOfContract();
  return { competence, total: money(raw?.total), currency: text(raw?.currency) };
}

function outOfContract(): Error { return new Error("Resposta do faturamento fora do contrato."); }
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw outOfContract();
  return value;
}
function money(value: unknown): string {
  if (typeof value !== "string" || !/^-?\d+\.\d{2}$/.test(value)) throw outOfContract();
  return value;
}
function text(value: unknown): string | null { return typeof value === "string" && value.trim() !== "" ? value : null; }
function record(value: unknown): Raw | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null; }
