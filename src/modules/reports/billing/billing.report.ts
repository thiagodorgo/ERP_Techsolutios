import { maskName } from "../../parties/party.dto.js";
import { buildXlsx } from "../report.export.js";
import { formatCents, parseCents, sumCanonicalMoney } from "./billing.money.js";
import type { BillingRow } from "./billing.types.js";
import type { BillingReportQuery, BillingVehiclesQuery } from "./billing.validators.js";

export const BILLING_HISTORY_NOTICE = "Há registros históricos a conferir. Seus valores ficam fora do total.";

type GroupBy = NonNullable<BillingVehiclesQuery["groupBy"]>;
type BillingItem = BillingRow & {
  groupKey?: string;
  processCount?: number;
  lines?: BillingRow[];
};

function publicBillingRow(row: BillingRow): BillingRow {
  const {
    processId, amount, currency, source, date, paymentDate, eventKind, enteredAt, exitedAt,
    plate, brand, model, vehicleTypeName, yardId, yardName, branchId, branchName, description,
    serviceCatalogId, chargeType, quantity, unitAmount, days, selected, adjusted, publicDfeReference,
  } = row;
  return Object.fromEntries(Object.entries({
    processId, amount, currency, source, date, paymentDate, eventKind, enteredAt, exitedAt,
    plate, brand, model, vehicleTypeName, yardId, yardName, branchId, branchName, description,
    serviceCatalogId, chargeType, quantity, unitAmount, days, selected, adjusted, publicDfeReference,
  }).filter(([, value]) => value !== undefined)) as unknown as BillingRow;
}

function groupKey(row: BillingRow, group: GroupBy): string {
  switch (group) {
    case "vehicle": return row.processId;
    case "item": return row.serviceCatalogId ?? JSON.stringify([row.chargeType ?? null, row.description ?? null]);
    case "yard": return row.yardId ?? "";
    case "branch": return row.branchId ?? "";
  }
}

function buildGroups(rows: readonly BillingRow[], group: GroupBy, printIdentity?: "full" | "masked"): BillingItem[] {
  const groups = new Map<string, BillingRow[]>();
  for (const row of rows) {
    const key = groupKey(row, group);
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }
  return [...groups].map(([key, lines]) => {
    const totals = sumCanonicalMoney(lines);
    const first = lines[0];
    const dimensions = group === "vehicle" ? {
      processId: first.processId, plate: first.plate, brand: first.brand, model: first.model,
      yardId: first.yardId, yardName: first.yardName, branchId: first.branchId, branchName: first.branchName,
      enteredAt: first.enteredAt, exitedAt: first.exitedAt, source: first.source,
      date: first.date, paymentDate: first.paymentDate,
      ...(printIdentity ? {
        removalDocumentNumber: first.removalDocumentNumber,
        ownerName: printIdentity === "full" ? first.ownerName : maskName(first.ownerName ?? undefined),
      } : {}),
      ...(first.vehicleTypeName === undefined ? {} : { vehicleTypeName: first.vehicleTypeName }),
    } : group === "item" ? { description: first.description, serviceCatalogId: first.serviceCatalogId }
      : group === "yard" ? { yardId: first.yardId, yardName: first.yardName, branchName: first.branchName }
      : { branchId: first.branchId, branchName: first.branchName };
    const publicDfeReference = [...new Set(lines.flatMap((row) => row.publicDfeReference ?? []))];
    const days = lines.some((row) => row.days !== undefined)
      ? lines.reduce((total, row) => total + (row.days ?? 0), 0)
      : undefined;
    return {
      ...dimensions,
      processId: group === "vehicle" ? first.processId : key,
      amount: totals.total, currency: totals.currency!,
      groupKey: key, processCount: totals.processCount, lines: lines.map(publicBillingRow),
      ...(publicDfeReference.length ? { publicDfeReference } : {}),
      ...(days !== undefined ? { days } : {}),
      adjusted: lines.some((row) => row.adjusted),
    };
  });
}

function sumServiceQuantity(rows: readonly BillingRow[]): string {
  const movements = new Set<string>();
  const charges = new Map<string, { quantity: string; netReceipts: number }>();
  for (const { eventKind, quantity, serviceQuantityFact } of rows) {
    if (!serviceQuantityFact || quantity === undefined || !eventKind) continue;
    const { chargeId, receiptId } = serviceQuantityFact;
    const movement = `${chargeId}:${receiptId}:${eventKind}`;
    if (movements.has(movement)) continue;
    movements.add(movement);
    const charge = charges.get(chargeId) ?? { quantity, netReceipts: 0 };
    charge.netReceipts += eventKind === "receipt" ? 1 : -1;
    charges.set(chargeId, charge);
  }
  let hundredths = 0n;
  for (const { quantity, netReceipts } of charges.values()) {
    // Há uma baixa vigente por encargo. Baixa e estorno do mesmo encargo se compensam na janela.
    const [whole, fraction = ""] = quantity.split(".");
    hundredths += BigInt(Math.sign(netReceipts)) * parseCents(`${whole}.${fraction.padEnd(2, "0")}`);
  }
  return formatCents(hundredths);
}

export function buildBillingReport(
  rows: readonly BillingRow[],
  pagination?: { limit: number; offset: number },
  options?: { view?: BillingReportQuery["view"]; groupBy?: GroupBy; pendingReviewCount?: number; printIdentity?: "full" | "masked" },
) {
  if (pagination && (!Number.isSafeInteger(pagination.limit) || pagination.limit < 1 || !Number.isSafeInteger(pagination.offset) || pagination.offset < 0)) throw new Error("INVALID_BILLING_QUERY");
  const totals = sumCanonicalMoney(rows);
  const publicRows = rows.map(publicBillingRow);
  const items: BillingItem[] = options?.groupBy ? buildGroups(rows, options.groupBy, options.printIdentity) : publicRows;
  const pendingReviewCount = options?.pendingReviewCount ?? 0;
  return {
    ...pagination,
    notice: pendingReviewCount ? BILLING_HISTORY_NOTICE : null,
    pendingReviewCount,
    currency: totals.currency,
    items: pagination ? items.slice(pagination.offset, pagination.offset + pagination.limit) : items,
    total: items.length,
    totals: {
      ...totals,
      ...(options?.view === "services" ? { quantity: sumServiceQuantity(rows) } : {}),
      days: publicRows.reduce((count, row) => count + (row.days ?? 0), 0),
      yardCount: new Set(publicRows.flatMap((row) => row.yardId ? [row.yardId] : [])).size,
      adjustedProcessCount: new Set(publicRows.filter((row) => row.adjusted).map((row) => row.processId)).size,
    },
  };
}

type BillingReport = ReturnType<typeof buildBillingReport>;
const columns = [
  "Processo", "Origem", "Data", "Placa", "Pátio", "Filial", "Item", "DF-e",
  "Diárias", "Movimentos", "Itens do legado", "Moeda", "Valor",
];

function exportColumns(report: BillingReport): string[] {
  return report.totals.quantity === undefined ? columns : [...columns, "Quantidade"];
}

function exportRows(report: BillingReport): string[][] {
  if (report.items.length !== report.total) throw new Error("INCOMPLETE_BILLING_EXPORT");
  const rows = report.items.map((item) => {
    const lines = item.lines ?? [item];
    const events = lines.flatMap((row) => {
      if (!row.eventKind) return [];
      const event = row.eventKind === "receipt" ? "Recebimento" : "Estorno";
      const negative = row.amount.startsWith("-");
      const credit = row.eventKind === "receipt" ? negative : !negative && row.amount !== "0.00";
      const description = credit && row.description ? ` ${row.description}` : "";
      return [`${row.date ?? ""} ${event}${description} ${row.amount}`];
    });
    const historical = lines.flatMap((row) => row.source === "historical"
      ? [`${row.description ?? ""}: ${row.selected ? "Selecionado" : "Não selecionado"}`]
      : []);
    return [
      item.processId, item.source === "historical" ? "Histórico" : (item.source === "erp" ? "ERP" : ""),
      item.date ?? "", item.plate ?? "", item.yardName ?? item.yardId ?? "", item.branchName ?? item.branchId ?? "",
      item.description ?? "", item.publicDfeReference?.join(", ") ?? "", item.days?.toString() ?? "",
      events.join("\n"), historical.join("\n"), item.currency, item.amount,
    ];
  });
  const summary = (label: string, currency = "", amount = "") => [label, ...Array<string>(10).fill(""), currency, amount];
  if (report.notice) rows.push(summary(`${report.notice} Registros: ${report.pendingReviewCount}`));
  rows.push(summary("Total", report.totals.currency ?? "", report.totals.total));
  const { quantity } = report.totals;
  if (quantity !== undefined) return rows.map((row, index) => [...row, index === rows.length - 1 ? quantity : ""]);
  return rows;
}

export function exportBillingCsv(report: BillingReport): string {
  const cell = (value: string) => `"${(/^[=+@\-\t\r]/.test(value) && !/^-\d+\.\d{2}$/.test(value) ? "'" + value : value).replace(/"/g, '""')}"`;
  return [exportColumns(report), ...exportRows(report)].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function exportBillingXlsx(report: BillingReport) {
  return { body: buildXlsx(exportColumns(report), exportRows(report)), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName: "faturamento.xlsx", rowCount: report.items.length };
}
