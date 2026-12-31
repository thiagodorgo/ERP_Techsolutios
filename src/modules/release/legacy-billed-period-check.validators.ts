import { computeDuePeriods, buildAccrualParams, localWallClock } from "../charging/charge.accrual.js";
import type { AccrualContext } from "../charging/charge.types.js";
import { maskRawPanInFreeText } from "../charging/m03-payment-boundaries.js";
import { ReleaseError } from "./release.types.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F2) — o que a pessoa informa ao conferir o que o sistema antigo já cobrou. Aqui ficam o
// formato do corpo (antes de qualquer transação) e o limite do último dia (sob a trava, porque a entrada pode mudar).

export type LegacyTypedChargeItem = {
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly description: string;
  readonly amount: string; // "0.00"
  readonly distinctFromCatalog?: boolean;
  readonly confirmedCatalogServices?: readonly { id: string; name: string }[];
};

export type LegacyCatalogChargeItem = {
  readonly serviceCatalogId: string;
  readonly quantity: string;
  readonly seenUnitPriceCents: number;
};
export type LegacyOtherChargeItem = LegacyTypedChargeItem | LegacyCatalogChargeItem;

export type LegacyOtherChargesAnswer = {
  readonly answer: "none" | "posted";
  readonly newItems: readonly LegacyOtherChargeItem[];
  readonly existingChargeIds: readonly string[];
};

export type LegacyCheckBody = {
  readonly status: "confirmed" | "divergent";
  readonly legacyBilledThrough: string | null; // "AAAA-MM-DD", inclusive; null = nada cobrado, ou divergente
  readonly prepaid: boolean;
  readonly otherCharges: LegacyOtherChargesAnswer | null; // null só em "divergente"
  readonly note: string | null;
  readonly expectedCheckId: string | null;
  readonly evidenceHash?: string;
};

// B-LEG-M03-CONFERENCIA-PERIODO (F4) — corpo do lote. Até 100 itens, um hash por item, e a quantidade confirmada
// precisa ser igual ao número de itens (o botão da tela diz a quantidade).
export const LEGACY_BATCH_MAX_ITEMS = 100;

export type LegacyBatchBody = {
  readonly items: readonly { readonly processId: string; readonly evidenceHash: string }[];
  readonly acknowledgedCount: number;
};

const BATCH_BODY_KEYS = new Set(["items", "acknowledged_count"]);
const BATCH_ITEM_KEYS = new Set(["process_id", "evidence_hash"]);
const HASH = /^[a-f0-9]{64}$/;

export function parseLegacyBatchBody(raw: unknown): LegacyBatchBody {
  const body = record(raw, "corpo");
  onlyKeys(body, BATCH_BODY_KEYS);
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > LEGACY_BATCH_MAX_ITEMS) {
    throw invalid("invalid_items", `Informe de 1 a ${LEGACY_BATCH_MAX_ITEMS} itens.`);
  }
  const seen = new Set<string>();
  const items = body.items.map((value, index) => {
    const item = record(value, `items[${index}]`);
    onlyKeys(item, BATCH_ITEM_KEYS);
    const processId = uuid(item.process_id).toLowerCase();
    if (seen.has(processId)) throw invalid("duplicate_process", "O mesmo processo aparece mais de uma vez no lote.");
    seen.add(processId);
    if (typeof item.evidence_hash !== "string" || !HASH.test(item.evidence_hash)) throw invalid("invalid_evidence_hash", "Hash de evidência inválido.");
    return { processId, evidenceHash: item.evidence_hash };
  });
  const acknowledgedCount = body.acknowledged_count;
  if (!Number.isInteger(acknowledgedCount) || acknowledgedCount !== items.length) {
    throw invalid("invalid_acknowledged_count", "A quantidade confirmada precisa ser igual ao número de itens enviados.");
  }
  return { items, acknowledgedCount };
}

const BODY_KEYS = new Set(["status", "legacy_billed_through", "nothing_billed", "prepaid", "other_charges", "note", "expected_check_id", "evidence_hash"]);
const OTHER_KEYS = new Set(["answer", "new_items", "existing_charge_ids"]);
const ITEM_KEYS = new Set(["kind", "description", "amount", "distinct_from_catalog", "confirmed_catalog_services"]);
const CATALOG_ITEM_KEYS = new Set(["service_catalog_id", "quantity", "seen_unit_price_cents"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;
const MAX_NOTE = 500;
const MAX_ITEMS = 20;
const DAY_MS = 86_400_000;
// Nenhum dia coberto, mas com a etiqueta de quem tem dia coberto (o motor pula os dias grátis).
const BEFORE_ANY_ENTRY = "0001-01-01";

export function parseLegacyCheckBody(raw: unknown): LegacyCheckBody {
  const body = record(raw, "corpo");
  onlyKeys(body, BODY_KEYS);
  const status = body.status;
  if (status !== "confirmed" && status !== "divergent") throw invalid("invalid_status", "Informe a situação: conferido ou divergente.");
  // Sem o identificador lido, a segunda pessoa gravaria por cima da primeira sem saber.
  if (body.expected_check_id === undefined) throw invalid("expected_check_required", "Informe o registro que você leu, ou nulo se não havia nenhum.");
  const expectedCheckId = body.expected_check_id === null ? null : uuid(body.expected_check_id);
  const evidenceHash = body.evidence_hash;
  if (evidenceHash !== undefined && (typeof evidenceHash !== "string" || !/^[a-f0-9]{64}$/.test(evidenceHash))) throw invalid("invalid_evidence_hash", "Hash de evidência inválido.");
  const note = parseNote(body.note);
  const nothingBilled = bool(body.nothing_billed, "nothing_billed");
  const prepaid = bool(body.prepaid, "prepaid");
  const through = body.legacy_billed_through === undefined || body.legacy_billed_through === null
    ? null
    : parseDay(body.legacy_billed_through);
  const otherCharges = body.other_charges === undefined || body.other_charges === null ? undefined : parseOtherCharges(body.other_charges);

  if (status === "confirmed" && (through !== null) === nothingBilled) {
    throw invalid("billed_through_or_nothing", "Informe o último dia cobrado e recebido, ou marque que o sistema antigo não cobrou nada.");
  }
  if (status === "confirmed" && otherCharges === undefined) throw otherChargesRequiredError(); // LEGACY_CHECK_OTHER
  if (status === "divergent") {
    if (through !== null || nothingBilled || prepaid || otherCharges !== undefined) {
      throw invalid("divergent_only_note", "Em divergente, informe só o motivo.");
    }
    if (note === null) throw noteRequiredError();
  }
  return { status, legacyBilledThrough: through, prepaid, otherCharges: otherCharges ?? null, note, expectedCheckId, evidenceHash };
}

export type LegacyCheckDays = {
  readonly entryDay: string; // dia da entrada no pátio
  readonly today: string; // hoje no pátio
  readonly lastCapDay: string; // último dia do teto de diárias
};

/** Os três dias que limitam a resposta, no fuso do pátio e pelo motor de diárias. */
export function legacyCheckDays(ctx: AccrualContext & { readonly enteredAt: Date }, now: Date): LegacyCheckDays {
  const entryDay = localDay(ctx.enteredAt, ctx.timezone);
  return { entryDay, today: localDay(now, ctx.timezone), lastCapDay: legacyHorizon(ctx, BEFORE_ANY_ENTRY, now).at(-1) ?? entryDay };
}

/** Todas as diárias que o ERP cobraria até o teto, vencidas ou não, para a resposta informada. */
export function legacyHorizon(ctx: AccrualContext & { readonly enteredAt: Date }, through: string | null, now: Date): readonly string[] {
  // Muito além de qualquer teto (180), franquia e suspensão conhecidas.
  const suspendedMs = ctx.suspensions.reduce((sum, item) => sum + Math.max(0, (item.to ?? now).getTime() - item.from.getTime()), 0);
  const farAhead = new Date(Math.max(now.getTime(), ctx.enteredAt.getTime()) + suspendedMs + (400 + Math.ceil(ctx.dailyFreeAllowance ?? 0)) * DAY_MS);
  return computeDuePeriods(buildAccrualParams({ ...ctx, enteredAt: ctx.enteredAt, legacyBilledThrough: through, legacyPaidStopAt: undefined }, farAhead)) // LEGACY_HORIZON_IGNORES_SAVED_STOP
    .map((period) => period.refDate);
}

export function assertLegacyThroughDay(
  body: { readonly prepaid?: boolean },
  through: string,
  note: string | null,
  days: LegacyCheckDays,
): void {
  const { today } = days;
  if (through < days.entryDay) throw invalid("billed_through_before_entry", "O último dia cobrado não pode ser antes da entrada do veículo.");
  if (through > today && !(body.prepaid === true && note !== null)) throw futureDayError(); // LEGACY_CHECK_PREPAID
  if (through > today && through > days.lastCapDay) {
    throw invalid("billed_through_after_cap", `O teto de diárias deste veículo termina em ${brDay(days.lastCapDay)}. Informe um dia até essa data.`);
  }
}

export function parseDay(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  const time = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00.000Z`) : Number.NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text) throw invalid("invalid_date", "Informe uma data válida, no formato AAAA-MM-DD.");
  return text;
}

/** `other_charges` da revisão: a resposta que a pessoa está avaliando. Ausente = ainda não respondeu. */
export function parseReviewOtherCharges(value: unknown): "none" | "posted" | null {
  if (value === undefined) return null;
  if (value !== "none" && value !== "posted") {
    throw new ReleaseError(400, "RELEASE_LEGACY_CHECK_INVALID", "invalid_other_charges", "Informe se ficou alguma cobrança em aberto no sistema antigo: none ou posted.");
  }
  return value;
}

export function brDay(day: string): string {
  return day.split("-").reverse().join("/");
}

export function normalizeChargeDescription(text: string | undefined): string {
  return (text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function noteRequiredError(): ReleaseError {
  return invalid("note_required", "Informe o motivo.");
}

export function invalid(reason: string, message: string): ReleaseError {
  return new ReleaseError(422, "RELEASE_LEGACY_CHECK_INVALID", reason, message);
}

function futureDayError(): ReleaseError {
  return invalid("billed_through_in_future", "O último dia cobrado está no futuro. Só vale para pagamento adiantado: marque essa opção e informe o motivo.");
}

function otherChargesRequiredError(): ReleaseError {
  return invalid("other_charges_required", "Responda se ficou alguma cobrança do sistema antigo sem receber, como reboque ou taxa.");
}

export function parseOtherCharges(raw: unknown): LegacyOtherChargesAnswer {
  const value = record(raw, "other_charges");
  onlyKeys(value, OTHER_KEYS);
  const newItems = list(value.new_items, "new_items").map(parseItem);
  const existingChargeIds = [...new Set(list(value.existing_charge_ids, "existing_charge_ids").map((id) => uuid(id).toLowerCase()))];
  if (value.answer === "none") {
    if (newItems.length + existingChargeIds.length > 0) throw invalid("other_charges_conflict", "Nenhuma em aberto não aceita cobranças na lista.");
    return { answer: "none", newItems, existingChargeIds };
  }
  if (value.answer !== "posted") throw otherChargesRequiredError();
  if (newItems.length + existingChargeIds.length === 0) throw invalid("other_charges_empty", "Lance ou marque ao menos uma cobrança em aberto.");
  const catalogIds = newItems.flatMap((item) => "serviceCatalogId" in item ? [item.serviceCatalogId] : []);
  if (new Set(catalogIds).size !== catalogIds.length) {
    throw new ReleaseError(409, "RELEASE_LEGACY_CHECK_CONFLICT", "legacy_catalog_charge_repeated", "O mesmo serviço não pode ser lançado duas vezes. Corrija a quantidade do item.");
  }
  const typedItems = newItems.filter((item): item is LegacyTypedChargeItem => !("serviceCatalogId" in item));
  if (typedItems.filter((item) => item.kind === "REMOVAL").length > 1) throw invalid("removal_repeated", "Só cabe um reboque por veículo.");
  // Linha repetida no mesmo envio é a mesma cobrança digitada duas vezes: quem tem duas iguais descreve cada uma.
  if (new Set(typedItems.map((item) => normalizeChargeDescription(item.description))).size !== typedItems.length) {
    throw invalid("other_charges_repeated", "Há cobranças com a mesma descrição. Descreva cada uma de forma diferente.");
  }
  return { answer: "posted", newItems, existingChargeIds };
}

function parseItem(raw: unknown): LegacyOtherChargeItem {
  const item = record(raw, "new_items");
  if ("service_catalog_id" in item) {
    onlyKeys(item, CATALOG_ITEM_KEYS);
    const serviceCatalogId = uuid(item.service_catalog_id).toLowerCase();
    const quantity = typeof item.quantity === "string" ? item.quantity.trim() : typeof item.quantity === "number" ? String(item.quantity) : "";
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(quantity) || !/[1-9]/.test(quantity)) {
      throw invalid("invalid_quantity", "Informe quantidade positiva com até duas casas e no máximo 9999999999.99.");
    }
    if (typeof item.seen_unit_price_cents !== "number" || !Number.isSafeInteger(item.seen_unit_price_cents) || item.seen_unit_price_cents < 0) {
      throw invalid("invalid_seen_price", "Informe o preço visto em centavos inteiros.");
    }
    return { serviceCatalogId, quantity, seenUnitPriceCents: item.seen_unit_price_cents };
  }
  onlyKeys(item, ITEM_KEYS);
  if (item.kind !== "REMOVAL" && item.kind !== "ADDITIONAL") throw invalid("invalid_kind", "A cobrança tem de ser reboque ou adicional.");
  const description = typeof item.description === "string" ? maskRawPanInFreeText(item.description.trim()) ?? "" : "";
  if (!description || description.length > 200) throw invalid("invalid_description", "Descreva a cobrança em até 200 caracteres.");
  const amount = typeof item.amount === "number" ? String(item.amount) : typeof item.amount === "string" ? item.amount.trim() : "";
  if (!AMOUNT.test(amount) || !/[1-9]/.test(amount)) throw invalid("invalid_amount", "Informe o valor da cobrança, maior que zero, com até 2 casas.");
  const [whole, cents = ""] = amount.split(".");
  const distinctFromCatalog = item.distinct_from_catalog;
  if (distinctFromCatalog !== undefined && typeof distinctFromCatalog !== "boolean") {
    throw invalid("invalid_flag", "distinct_from_catalog tem de ser verdadeiro ou falso.");
  }
  const confirmedCatalogServices = item.confirmed_catalog_services === undefined ? undefined : list(item.confirmed_catalog_services, "confirmed_catalog_services").map((entry) => {
    const service = record(entry, "confirmed_catalog_services");
    onlyKeys(service, new Set(["id", "name"]));
    if (typeof service.name !== "string" || !service.name || service.name.length > 200) throw invalid("invalid_catalog_name", "Nome de serviço inválido.");
    return { id: uuid(service.id).toLowerCase(), name: service.name };
  });
  return {
    ...(confirmedCatalogServices !== undefined ? { confirmedCatalogServices } : {}),
    kind: item.kind, description, amount: `${BigInt(whole!)}.${cents.padEnd(2, "0")}`,
    ...(distinctFromCatalog !== undefined ? { distinctFromCatalog } : {}),
  };
}

function parseNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid("invalid_note", "O motivo tem de ser texto.");
  const text = value.trim();
  if (text.length > MAX_NOTE) throw invalid("note_too_long", `O motivo tem no máximo ${MAX_NOTE} caracteres.`);
  return text ? maskRawPanInFreeText(text) ?? null : null;
}

function localDay(instant: Date, timezone: string): string {
  const wall = localWallClock(instant, timezone);
  return `${String(wall.year).padStart(4, "0")}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid("invalid_body", `Formato inválido em ${field}.`);
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const extra = Object.keys(value).find((key) => !allowed.has(key));
  if (extra) throw invalid("unexpected_field", `O campo ${extra} não é aceito.`);
}

function list(value: unknown, field: string): readonly unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) throw invalid("invalid_list", `${field} tem de ser uma lista de até ${MAX_ITEMS} itens.`);
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") throw invalid("invalid_flag", `${field} tem de ser verdadeiro ou falso.`);
  return value;
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value.trim())) throw invalid("invalid_uuid", "Identificador inválido.");
  return value.trim();
}
