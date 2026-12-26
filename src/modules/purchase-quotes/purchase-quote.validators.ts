import { Prisma } from "@prisma/client";

import {
  PURCHASE_QUOTE_STATUSES,
  PurchaseQuoteError,
  type PurchaseQuoteHiddenValueItemInput,
  type PurchaseQuoteItemInput,
  type PurchaseQuoteStatus,
} from "./purchase-quote.types.js";

// B-FROTA-COMPRAS (b)/(c), EM-4 CA-03 — dinheiro só como string decimal: até 10 dígitos inteiros e 2 casas
// (Decimal(12,2)). `number` é recusado na borda (422 money_must_be_string): o JSON number já chega arredondado pelo
// IEEE-754 e nunca pode ser congelado como valor de cotação.
const MONEY_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;
// Quantidade Decimal(10,3), maior que zero, também em string.
const QUANTITY_PATTERN = /^\d{1,7}(\.\d{1,3})?$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ITEMS = 50;

type RawRecord = Record<string, unknown>;

export function moneyFormatError(): PurchaseQuoteError {
  return new PurchaseQuoteError(422, "PURCHASE_QUOTE_INVALID", "money_must_be_string", "Valor em dinheiro deve ser enviado como texto decimal (ex.: \"10.50\").");
}

function moneyInvalidError(field: string): PurchaseQuoteError {
  return new PurchaseQuoteError(422, "PURCHASE_QUOTE_INVALID", "money_invalid_format", "Valor em dinheiro inválido: use até 10 dígitos e 2 casas decimais.", field);
}

function invalid(reason: string, message: string, field?: string): PurchaseQuoteError {
  return new PurchaseQuoteError(400, "PURCHASE_QUOTE_INVALID", reason, message, field);
}

/** Dinheiro canônico com 2 casas ("10.1" → "10.10"). */
export function parseMoney(value: unknown, field = "unit_value"): string {
  if (typeof value !== "string") throw moneyFormatError();
  if (!MONEY_PATTERN.test(value)) throw moneyInvalidError(field);
  return new Prisma.Decimal(value).toFixed(2);
}

/** Quantidade canônica com 3 casas, maior que zero ("3" → "3.000"). */
export function parseQuantity(value: unknown, field = "quantity"): string {
  if (typeof value !== "string" || !QUANTITY_PATTERN.test(value)) {
    throw new PurchaseQuoteError(422, "PURCHASE_QUOTE_INVALID", "quantity_invalid", "Quantidade inválida: envie texto decimal maior que zero, com até 3 casas.", field);
  }
  const quantity = new Prisma.Decimal(value);
  if (quantity.lessThanOrEqualTo(0)) {
    throw new PurchaseQuoteError(422, "PURCHASE_QUOTE_INVALID", "quantity_invalid", "Quantidade deve ser maior que zero.", field);
  }
  return quantity.toFixed(3);
}

/** Total da cotação: Σ quantidade × valor unitário, arredondado meio-para-cima no centavo. */
export function computeQuoteTotal(items: readonly { readonly quantity: string; readonly unit_value: string }[]): string {
  return items
    .reduce((sum, item) => sum.plus(new Prisma.Decimal(item.quantity).times(item.unit_value)), new Prisma.Decimal(0))
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(2);
}

export function parseRequiredUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value.trim())) {
    throw invalid("invalid_uuid", `${field} deve ser um identificador válido.`, field);
  }
  return value.trim().toLowerCase();
}

export function parseOptionalUuid(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseRequiredUuid(value, field);
}

export function parseTitle(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw invalid("required_field", "Informe o título da cotação.", "title");
  const title = value.trim();
  if (title.length > 200) throw invalid("title_too_long", "Título com no máximo 200 caracteres.", "title");
  return title;
}

export function parseOptionalNotes(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid("invalid_notes", "Observação inválida.", "notes");
  const notes = value.trim();
  if (notes.length > 2000) throw invalid("notes_too_long", "Observação com no máximo 2000 caracteres.", "notes");
  return notes || null;
}

function optionalShortText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid("invalid_text", `${field} inválido.`, field);
  const text = value.trim();
  if (text.length > max) throw invalid("text_too_long", `${field} com no máximo ${max} caracteres.`, field);
  return text || null;
}

export function parseItems(value: unknown): PurchaseQuoteItemInput[] {
  return parseItemList(value, (item, field) => ({ unitValue: parseMoney(item.unit_value ?? item.unitValue, `${field}.unit_value`) }));
}

/** Itens de quem não vê o valor: `unit_value` pode faltar, e o `id` diz qual item gravado é. */
export function parseItemsWithHiddenValue(value: unknown): PurchaseQuoteHiddenValueItemInput[] {
  return parseItemList(value, (item, field) => {
    const unitValue = item.unit_value ?? item.unitValue ?? null;
    return {
      id: parseOptionalUuid(item.id, `${field}.id`) ?? null,
      unitValue: unitValue === null ? null : parseMoney(unitValue, `${field}.unit_value`),
    };
  });
}

function parseItemList<V>(value: unknown, parseRest: (item: RawRecord, field: string) => V): Array<Omit<PurchaseQuoteItemInput, "unitValue"> & V> {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid("items_required", "Informe ao menos um item na cotação.", "items");
  }
  if (value.length > MAX_ITEMS) throw invalid("too_many_items", `No máximo ${MAX_ITEMS} itens por cotação.`, "items");
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("invalid_item", "Item inválido.", `items[${index}]`);
    const item = raw as RawRecord;
    const description = optionalShortText(item.description, `items[${index}].description`, 300);
    if (!description) throw invalid("required_field", "Informe a descrição do item.", `items[${index}].description`);
    return {
      inventoryItemId: parseOptionalUuid(item.inventory_item_id ?? item.inventoryItemId, `items[${index}].inventory_item_id`) ?? null,
      description,
      partNumber: optionalShortText(item.part_number ?? item.partNumber, `items[${index}].part_number`, 80),
      quantity: parseQuantity(item.quantity, `items[${index}].quantity`),
      ...parseRest(item, `items[${index}]`),
    };
  });
}

export function parseOptionalStatusFilter(value: unknown): PurchaseQuoteStatus | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !(PURCHASE_QUOTE_STATUSES as readonly string[]).includes(value)) {
    throw invalid("invalid_status", "Estado da cotação inválido.", "status");
  }
  return value as PurchaseQuoteStatus;
}

export function parseOptionalPartNumber(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw invalid("invalid_text", "Número da peça inválido.", "part_number");
  return value.trim().slice(0, 80) || undefined;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw invalid("invalid_limit", "limit deve estar entre 1 e 100.", "limit");
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) throw invalid("invalid_offset", "offset deve ser maior ou igual a zero.", "offset");
  return parsed;
}

export function readField(body: RawRecord, snake: string, camel: string): unknown {
  return Object.prototype.hasOwnProperty.call(body, snake) ? body[snake] : body[camel];
}

export function hasField(body: RawRecord, snake: string, camel: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, snake) || Object.prototype.hasOwnProperty.call(body, camel);
}
