import { PurchaseOrderError } from "./purchase-order.types.js";

export interface PurchaseReceiptMetadata {
  nf_number: string;
  nf_series: string | null;
  received_at: string;
  due_date: string;
}

export function parsePurchaseReceiptMetadata(input: Readonly<Record<string, unknown>>): PurchaseReceiptMetadata {
  const { nf_number, nf_series, received_at, due_date } = input;
  if (typeof nf_number !== "string" || !nf_number.trim()) {
    throw new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "required_field", "Informe nf_number.", "nf_number");
  }
  if (nf_series != null && typeof nf_series !== "string") {
    throw new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "invalid_field", "Informe nf_series como texto.", "nf_series");
  }

  return {
    nf_number: nf_number.trim(),
    nf_series: nf_series?.trim() || null,
    received_at: parseCalendarDate(received_at, "received_at"),
    due_date: parseCalendarDate(due_date, "due_date"),
  };
}

function parseCalendarDate(value: unknown, field: "received_at" | "due_date"): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith("0000-")) {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) {
      return value;
    }
  }
  throw new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "invalid_date", `${field} exige uma data válida no formato AAAA-MM-DD.`, field);
}
