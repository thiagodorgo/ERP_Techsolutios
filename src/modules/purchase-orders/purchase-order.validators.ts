import { Prisma } from "@prisma/client";
import { endOfBusinessDay, parseBusinessDate } from "../../config/business-time.js";
import { parsePurchaseReceiptMetadata } from "./purchase-receipt-metadata.js";
import { PurchaseOrderError, PURCHASE_ORDER_STATUSES, purchaseOrderReceiveDuplicateItem, type PurchaseOrderHiddenValueItemInput, type PurchaseOrderItemInput, type PurchaseOrderStatus, type ReceivePurchaseOrderItemInput } from "./purchase-order.types.js";

const MONEY_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;
const QUANTITY_PATTERN = /^\d{1,7}(\.\d{1,3})?$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type RawRecord = Record<string, unknown>;

const invalid = (reason: string, message: string, field?: string) => new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", reason, message, field);

export function parseMoney(value: unknown, field = "unit_value"): string {
  if (typeof value !== "string") throw new PurchaseOrderError(422, "PURCHASE_ORDER_INVALID", "money_must_be_string", "Valor deve ser texto decimal.", field);
  if (!MONEY_PATTERN.test(value)) throw new PurchaseOrderError(422, "PURCHASE_ORDER_INVALID", "money_invalid_format", "Valor inválido.", field);
  return new Prisma.Decimal(value).toFixed(2);
}
export function parseQuantity(value: unknown, field = "quantity"): string {
  if (typeof value !== "string" || !QUANTITY_PATTERN.test(value) || new Prisma.Decimal(value).lessThanOrEqualTo(0)) throw new PurchaseOrderError(422, "PURCHASE_ORDER_INVALID", "quantity_invalid", "Quantidade inválida.", field);
  return new Prisma.Decimal(value).toFixed(3);
}
export function parseRequiredUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value.trim())) throw invalid("invalid_uuid", `${field} inválido.`, field);
  return value.trim().toLowerCase();
}
export function parseOptionalUuid(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseRequiredUuid(value, field);
}
export function parseTitle(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw invalid("required_field", "Informe o título.", "title");
  if (value.trim().length > 200) throw invalid("title_too_long", "Título com no máximo 200 caracteres.", "title");
  return value.trim();
}
export function parseOptionalNotes(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid("invalid_notes", "Observação inválida.", "notes");
  return value.trim() || null;
}
export function parseItems(value: unknown): PurchaseOrderItemInput[] {
  return parseItemList(value, (item, field) => ({ unitValue: parseMoney(item.unit_value ?? item.unitValue, `${field}.unit_value`) }));
}

/** Itens de quem não vê o valor: `unit_value` pode faltar, e o `id` diz qual item gravado é. */
export function parseItemsWithHiddenValue(value: unknown): PurchaseOrderHiddenValueItemInput[] {
  return parseItemList(value, (item, field) => {
    const unitValue = item.unit_value ?? item.unitValue ?? null;
    return {
      id: parseOptionalUuid(item.id, `${field}.id`) ?? null,
      unitValue: unitValue === null ? null : parseMoney(unitValue, `${field}.unit_value`),
    };
  });
}

function parseItemList<V>(value: unknown, parseRest: (item: RawRecord, field: string) => V): Array<Omit<PurchaseOrderItemInput, "unitValue"> & V> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) throw invalid("items_required", "Informe de 1 a 50 itens.", "items");
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("invalid_item", "Item inválido.", `items[${index}]`);
    const item = raw as RawRecord;
    const description = typeof item.description === "string" ? item.description.trim() : "";
    if (!description || description.length > 300) throw invalid("required_field", "Descrição inválida.", `items[${index}].description`);
    return {
      inventoryItemId: parseOptionalUuid(item.inventory_item_id ?? item.inventoryItemId, `items[${index}].inventory_item_id`) ?? null,
      description,
      partNumber: typeof (item.part_number ?? item.partNumber) === "string" ? String(item.part_number ?? item.partNumber).trim().slice(0, 80) || null : null,
      quantity: parseQuantity(item.quantity, `items[${index}].quantity`),
      ...parseRest(item, `items[${index}]`),
    };
  });
}
export function parseOptionalStatus(value: unknown): PurchaseOrderStatus | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !(PURCHASE_ORDER_STATUSES as readonly string[]).includes(value)) throw invalid("invalid_status", "Estado inválido.", "status");
  return value as PurchaseOrderStatus;
}
export function parseLimit(value: unknown): number { const n = value == null || value === "" ? 20 : Number.parseInt(String(value), 10); if (!Number.isInteger(n) || n < 1 || n > 100) throw invalid("invalid_limit", "limit inválido."); return n; }
export function parseOffset(value: unknown): number { const n = value == null || value === "" ? 0 : Number.parseInt(String(value), 10); if (!Number.isInteger(n) || n < 0) throw invalid("invalid_offset", "offset inválido."); return n; }
export const readField = (body: RawRecord, snake: string, camel: string) => Object.prototype.hasOwnProperty.call(body, snake) ? body[snake] : body[camel];
export const hasField = (body: RawRecord, snake: string, camel: string) => Object.prototype.hasOwnProperty.call(body, snake) || Object.prototype.hasOwnProperty.call(body, camel);

export function parseReceiveItems(value: unknown): ReceivePurchaseOrderItemInput[] {
  if (!Array.isArray(value) || value.length === 0) throw invalid("items_required", "Informe os itens recebidos.", "items");
  const seen = new Set<string>();
  return value.map((raw, index) => {
    if (typeof raw !== "object" || raw === null) throw invalid("invalid_item", "Item recebido inválido.", `items[${index}]`);
    const item = raw as RawRecord;
    const orderItemId = parseRequiredUuid(item.order_item_id ?? item.orderItemId, `items[${index}].order_item_id`);
    if (seen.has(orderItemId)) throw purchaseOrderReceiveDuplicateItem();
    seen.add(orderItemId);
    return { orderItemId, quantity: parseQuantity(item.quantity, `items[${index}].quantity`) };
  });
}

export function parseReceivePurchaseOrderInput(body: RawRecord): {
  readonly clientActionId: string;
  readonly nfNumber: string;
  readonly nfSeries: string | null;
  readonly receivedAt: Date;
  readonly dueDate: Date;
  readonly items: ReceivePurchaseOrderItemInput[];
} {
  const clientActionId = parseRequiredUuid(body.client_action_id ?? body.clientActionId, "client_action_id");
  const metadata = parsePurchaseReceiptMetadata(body);
  const receivedAt = parseBusinessDate(metadata.received_at);
  const dueDate = endOfBusinessDay(parseBusinessDate(metadata.due_date));
  if (Number.isNaN(receivedAt.getTime())) throw invalid("invalid_date", "Data de recebimento inválida.", "received_at");
  if (Number.isNaN(dueDate.getTime())) throw invalid("invalid_date", "Data de vencimento inválida.", "due_date");
  return { clientActionId, nfNumber: metadata.nf_number, nfSeries: metadata.nf_series, receivedAt, dueDate, items: parseReceiveItems(body.items) };
}
