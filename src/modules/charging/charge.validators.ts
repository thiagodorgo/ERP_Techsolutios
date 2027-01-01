import { createHash } from "node:crypto";

import { deriveBusinessDate, endOfBusinessDay, parseBusinessDate } from "../../config/business-time.js";
import { canonicalJson } from "../impound/impound.hashchain.js";
import { CHARGE_KINDS, ChargeError, type ChargeKind } from "./charge.types.js";
import { canonicalEntryRequestHash } from "./charge.entry.js";
import { formatHundredths, multiplyQuantityMoney, toHundredths } from "./charge.item-terms.js";
import { detectM03PaymentBoundaryViolation, maskRawPanInFreeText } from "./m03-payment-boundaries.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Dinheiro com sinal (o ADJUSTMENT carrega delta negativo). Até 10 inteiros + 2 decimais (Decimal(12,2)).
const moneyPattern = /^-?\d{1,10}(\.\d{1,2})?$/;
const dateOnlyPattern = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_12_2_MAX_HUNDREDTHS = 999_999_999_999n;

function exactNonNegativeHundredths(value: unknown): bigint | undefined {
  const raw = typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : typeof value === "string"
      ? value.trim()
      : "";
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return undefined;
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
}

// B-J5-ITENS-ENTRADA F1 — guarda aditiva e específica da composição de entrada. Não muda os parsers
// compartilhados (que preservam o contrato 400 para formato inválido); composição e abertura convertem
// estouro estrutural de Decimal(12,2) em 422 com o campo, antes de qualquer escrita. O produto é calculado e
// arredondado em inteiros (meio centavo para cima), sem Number/float.
export function assertEntryChargeDecimal12_2(quantity: unknown, unitAmount: unknown, quantityField = "informedQuantity"): void {
  const quantityHundredths = exactNonNegativeHundredths(quantity);
  const unitCents = exactNonNegativeHundredths(unitAmount);
  if (quantityHundredths !== undefined && quantityHundredths > DECIMAL_12_2_MAX_HUNDREDTHS) {
    throw new ChargeError(422, "CHARGE_INVALID", "informed_quantity_out_of_range", "A quantidade excede o limite permitido.", quantityField);
  }
  if (unitCents !== undefined && unitCents > DECIMAL_12_2_MAX_HUNDREDTHS) {
    throw new ChargeError(422, "CHARGE_INVALID", "unit_amount_out_of_range", "O valor unitário excede o limite permitido.", "unitAmount");
  }
  if (quantityHundredths === undefined || unitCents === undefined) return;
  const totalCents = (quantityHundredths * unitCents + 50n) / 100n;
  if (totalCents > DECIMAL_12_2_MAX_HUNDREDTHS) {
    throw new ChargeError(422, "CHARGE_INVALID", "total_amount_out_of_range", "O valor total excede o limite permitido.", "totalAmount");
  }
}

export function parseChargeKind(value: unknown): ChargeKind {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(CHARGE_KINDS as readonly string[]).includes(normalized)) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_kind", `kind must be one of: ${CHARGE_KINDS.join(", ")}.`);
  }
  return normalized as ChargeKind;
}

// kind manual: REMOVAL|ADDITIONAL|ADJUSTMENT — DAILY é PRIVATIVA do motor (nunca criada por HTTP).
export function parseManualChargeKind(value: unknown): Exclude<ChargeKind, "DAILY"> {
  const kind = parseChargeKind(value);
  if (kind === "DAILY") {
    throw new ChargeError(
      422,
      "CHARGE_INVALID",
      "daily_is_engine_only",
      "DAILY charges are produced by the accrual engine only; register REMOVAL/ADDITIONAL/ADJUSTMENT.",
    );
  }
  return kind;
}

// B-LEG-M09-03b — a via manual sem item não aceita REMOVAL: o preço da remoção vem exclusivamente
// da tarifa resolvida pelo servidor na rota dedicada. A via createWithItem continua no parser amplo.
export function parseManualValueChargeKind(value: unknown): Exclude<ChargeKind, "DAILY"> {
  const kind = parseManualChargeKind(value);
  if (kind === "REMOVAL") {
    throw new ChargeError(
      422,
      "CHARGE_INVALID",
      "removal_manual_closed",
      "O acionamento de remoção usa a rota dedicada /charges/removal e o preço vigente da tabela.",
    );
  }
  return kind;
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new ChargeError(400, "CHARGE_INVALID", "required_field", `${field} is required.`);
  }
  if (!uuidPattern.test(normalized)) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseRequiredUuid(value, field);
}

// Normaliza dinheiro para a string canônica "0.00" (2 casas). allowNegative só p/ o delta do ADJUSTMENT.
export function parseMoney(value: unknown, field: string, allowNegative = false): string {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!raw || !moneyPattern.test(raw)) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_amount", `${field} must be a decimal with up to 2 places.`);
  }
  const negativeSign = raw.startsWith("-");
  const [whole, fraction = ""] = (negativeSign ? raw.slice(1) : raw).split(".");
  const amount = `${whole.replace(/^0+(?=[0-9])/, "")}.${fraction.padEnd(2, "0")}`;
  const negative = negativeSign && amount !== "0.00";
  if (!allowNegative && negative) {
    throw new ChargeError(400, "CHARGE_INVALID", "negative_amount", `${field} must not be negative.`);
  }
  return negative ? `-${amount}` : amount;
}

// Number → "0.00" canônico (2 casas, Decimal(12,2)). Usado p/ tarifa resolvida (number) e para o payload da cadeia.
export function toMoneyString(value: number): string {
  // toFixed(2) evita 0.1+0.2 e normaliza sinal de -0.
  const fixed = (Object.is(value, -0) ? 0 : value).toFixed(2);
  return fixed === "-0.00" ? "0.00" : fixed;
}

// "0.00" (COM SINAL) → centavos INTEIROS assinados (aritmética Decimal-exata da casa; o float é só intermediário e
// imediatamente arredondado ao inteiro de centavos — mesmo padrão de sumMoney/multiplyMoney). Fecha M1: a
// reconciliação compara LÍQUIDO=0 por centavo exato, nunca por existência nem por float acumulado.
export function moneyToCents(value: string): number {
  return Math.round(Number(value) * 100);
}

// Valor monetário de até duas casas, sem conversão pelo tipo Number.
export function moneyToExactCents(value: string): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(2, "0"));
}

// centavos INTEIROS assinados → "0.00" canônico.
export function centsToMoney(cents: number): string {
  return toMoneyString(cents / 100);
}

// quantity × unitAmount em aritmética de centavos (evita float). Ambos canônicos "0.00".
// R-3 (B-LEG-M03-03b): a implementação ÚNICA é multiplyQuantityMoney (charge.item-terms.ts) — meio centavo para cima,
// em aritmética inteira; aqui só se convertem as strings canônicas para centésimos/centavos.
export function multiplyMoney(quantity: string, unitAmount: string): string {
  return multiplyQuantityMoney(toHundredths(quantity), toHundredths(unitAmount));
}

export function parseOptionalDateOnly(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = typeof value === "string" ? value.trim() : "";
  if (!dateOnlyPattern.test(raw)) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_date", `${field} must be an ISO date (YYYY-MM-DD).`);
  }
  const ms = Date.parse(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(ms)) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_date", `${field} must be a valid calendar date.`);
  }
  return raw;
}

export function optionalString(value: unknown, maxLength = 500): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return undefined;
  if (normalized.length > maxLength) {
    throw new ChargeError(400, "CHARGE_INVALID", "field_too_long", `field must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function parseCurrency(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!normalized) return "BRL";
  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_currency", "currency must be a 3-letter ISO code.");
  }
  return normalized;
}

// ── B-LEG-M03-03b — lançamento com item do catálogo ───────────────────────────────────────────────────

// Quantidade informada pelo operador: decimal não negativo com até 2 casas e até 10 inteiros (DECIMAL(12,2)).
const informedQuantityPattern = /^\d{1,10}(\.\d{1,2})?$/;

export function parseInformedQuantity(value: unknown, field: string): string {
  const raw = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!raw || !informedQuantityPattern.test(raw)) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_quantity", `${field} must be a non-negative decimal with up to 2 places.`);
  }
  return formatHundredths(toHundredths(raw));
}

// ── B-GRV-COBRANCA-MANUAL-REENVIO — impressão digital do PEDIDO de lançamento à mão ─────────────────────────────
// Do pedido, nunca do resultado: o reenvio de um item segue igual mesmo com a tarifa trocada. Os valores passam pelos
// mesmos validadores do lançamento ("1" e "1.00" são iguais); corpo inválido recusa aqui, antes de tudo. O autor é
// comparado à parte.
export function manualRequestHash(processId: string, body: Record<string, unknown>, hasItem: boolean): string {
  const common = {
    processId: processId.toLowerCase(),
    description: optionalString(body.description) ?? null,
    refDate: parseOptionalDateOnly(body.ref_date ?? body.refDate, "refDate") ?? null,
  };
  if (hasItem) {
    const rawInformed = body.informedQuantity ?? body.informed_quantity;
    const rawUnitAmount = body.unitAmount ?? body.unit_amount;
    return canonicalEntryRequestHash({
      ...common,
      kind: parseManualChargeKind(body.kind),
      serviceCatalogId: parseRequiredUuid(body.serviceCatalogId ?? body.service_catalog_id, "serviceCatalogId").toLowerCase(),
      informedQuantity: isBlank(rawInformed) ? "1.00" : parseInformedQuantity(rawInformed, "informedQuantity"),
      unitAmount: isBlank(rawUnitAmount) ? null : parseMoney(rawUnitAmount, "unitAmount"),
    });
  }
  const kind = parseManualValueChargeKind(body.kind);
  const quantity = parseMoney(body.quantity ?? "1", "quantity");
  const unitAmount = parseMoney(body.unit_amount ?? body.unitAmount, "unitAmount");
  const rawTotal = body.total_amount ?? body.totalAmount;
  return canonicalEntryRequestHash({
    ...common,
    kind,
    quantity,
    unitAmount,
    totalAmount: isBlank(rawTotal) ? multiplyMoney(quantity, unitAmount) : parseMoney(rawTotal, "totalAmount", kind === "ADJUSTMENT"),
    currency: parseCurrency(body.currency),
    adjustmentOfChargeId: parseOptionalUuid(body.adjustment_of_charge_id ?? body.adjustmentOfChargeId, "adjustmentOfChargeId")?.toLowerCase() ?? null,
  });
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

// ── B-LEG-M03-04a — corpo do ATO de quitação manual no balcão (dinheiro) ─────────────────────────────────
// account_id/payment_method/amount/client_action_id são OBRIGATÓRIOS (o ato registra meio, conta, valor e
// autor — paridade 015). `amount` é CONFIRMAÇÃO: a autoridade do valor é o servidor (divergência → 409, sem
// escrita). `charge_ids` é a alocação parcial EXPLÍCITA (ausente = quitação total). `check` nunca: o cheque
// tem fluxo próprio (422 cheque_required, mesma razão do financeiro).

// Allowlist do ato = FINANCIAL_ENTRY_PAYMENT_METHODS menos "check" (espelhado no CHECK da migration).
export const SETTLEMENT_PAYMENT_METHODS = ["cash", "pix", "boleto", "card", "transfer", "counter_received"] as const;
export type SettlementPaymentMethod = (typeof SETTLEMENT_PAYMENT_METHODS)[number];

type SettlementBodyCommon = {
  readonly amount: string; // canônico "0.00" (confirmação do cliente)
  readonly amountCents: number;
  readonly clientActionId: string;
  readonly occurredAt: Date;
  readonly occurredAtRaw?: string; // como veio no corpo (entra no fingerprint)
  readonly note?: string;
};

/** ATO DE QUITAÇÃO (`amount` > 0): move dinheiro — conta e meio obrigatórios; alocação parcial é explícita. */
export type SettlementMoneyBody = SettlementBodyCommon & {
  readonly kind: "settlement";
  readonly accountId: string;
  readonly paymentMethod: SettlementPaymentMethod;
  readonly chargeIds?: readonly string[]; // alocação parcial explícita (uuids válidos, sem duplicata)
};

/**
 * ATO DE RECONCILIAÇÃO (`amount` "0.00"): nenhum dinheiro muda de mão — sem conta, sem meio, sem seleção de
 * linhas e sem título/recebimento/recibo. O ato faz só o que o legado fazia (estorno residual das DAILYs
 * sobre-acumuladas + carimbo `settled_*` + 1 evento SETTLEMENT); ver `ManualSettlementReconciliationResult`.
 */
export type SettlementReconciliationBody = SettlementBodyCommon & {
  readonly kind: "reconciliation";
};

export type SettlementBody = SettlementMoneyBody | SettlementReconciliationBody;

export function parseClientActionId(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    throw new ChargeError(400, "CHARGE_INVALID", "required_field", "client_action_id is required.");
  }
  if (raw.length > 120) {
    throw new ChargeError(400, "CHARGE_INVALID", "field_too_long", "client_action_id must be at most 120 characters.");
  }
  return raw;
}

function parseOptionalChargeIds(value: unknown): readonly string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_charge_ids", "charge_ids must be a non-empty array of charge UUIDs.");
  }
  const ids = value.map((item, index) => parseRequiredUuid(item, `charge_ids[${index}]`));
  if (new Set(ids).size !== ids.length) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_charge_ids", "charge_ids must not contain duplicates.");
  }
  return ids;
}

// EM-R3 Camada A — allowlist de chave de topo do ato de quitação manual (paridade com a allowlist estrita do
// on-line). Chave de topo fora desta lista → 400 `unknown_field`, ANTES de qualquer escrita. Aceita as duas
// grafias (snake e camel) de cada chave legítima e o ato de reconciliação (`amount:"0.00"`, sem conta/meio).
const SETTLEMENT_BODY_FIELDS = new Set([
  "client_action_id",
  "clientActionId",
  "amount",
  "account_id",
  "accountId",
  "payment_method",
  "paymentMethod",
  "occurred_at",
  "occurredAt",
  "note",
  "settlement_note",
  "settlementNote",
  "charge_ids",
  "chargeIds",
]);

function assertKnownSettlementKeys(body: Record<string, unknown>): void {
  for (const key of Object.keys(body)) {
    if (!SETTLEMENT_BODY_FIELDS.has(key)) {
      throw new ChargeError(400, "CHARGE_INVALID", "unknown_field", "The request body has a field that is not accepted.");
    }
  }
}

// B-FECHA-BALCAO-QUITACAO-TELA — a data do pagamento também é o instante da conta das diárias. Só data (AAAA-MM-DD), no dia
// do Financeiro (São Paulo, o mesmo que decide o mês do lançamento): hoje vale AGORA, dia passado vale o FIM daquele dia,
// dia futuro é recusado. Lida como 00:00, ela tirava do devido as diárias do próprio dia. Ausente vale agora; instante
// completo, de chamada direta, segue como veio. Data inexistente devolve Invalid Date e quem chama responde 400.
export function resolveSettlementInstant(value: unknown, now: Date): Date {
  if (value === undefined || value === null || value === "") return now;
  const raw = typeof value === "string" ? value.trim() : "";
  if (!dateOnlyPattern.test(raw)) return parseBusinessDate(value);
  const today = deriveBusinessDate(now);
  if (raw === today) return now; // SETTLE_TODAY_IS_NOW
  const start = parseBusinessDate(raw);
  if (Number.isNaN(start.getTime())) return start;
  if (raw > today) {
    throw new ChargeError(422, "CHARGE_INVALID", "settlement_date_in_future", "The payment date cannot be in the future.");
  }
  return endOfBusinessDay(start); // SETTLE_PAST_IS_DAY_END
}

export function parseSettlementBody(body: Record<string, unknown>, now: Date = new Date()): SettlementBody {
  // B-LEG-M03-09a — a fronteira de pagamento barra ANTES de qualquer normalização, leitura de valor/conta/meio ou
  // escrita: dado bruto de cartão e baixa agrupada multimeio nunca entram no ato singular. Cartão vence agrupado.
  const violation = detectM03PaymentBoundaryViolation(body); // M03-09 manual boundary
  if (violation === "hosted_checkout_required") {
    throw new ChargeError(
      422,
      "CHARGE_INVALID",
      "hosted_checkout_required",
      "Use o checkout hospedado; dados de cartão não são aceitos.", // M03-09 neutral manual
    );
  }
  if (violation === "grouped_multimeans_historical_only") {
    throw new ChargeError(
      422,
      "CHARGE_INVALID",
      "grouped_multimeans_historical_only",
      "Baixa agrupada multimeio é histórica; registre um ato de pagamento por vez.",
    );
  }
  assertKnownSettlementKeys(body); // M03-09 manual allowlist
  // Ordem de precedência dos 400 de corpo (mantida a do ato de dinheiro): a chave de ação vem primeiro, para
  // o corpo vazio/antigo responder `required_field` — não o código do campo monetário.
  const clientActionId = parseClientActionId(body.client_action_id ?? body.clientActionId);
  const amount = parseMoney(body.amount, "amount");
  const amountCents = moneyToCents(amount);
  const rawOccurredAt = body.occurred_at ?? body.occurredAt;
  const occurredAt = resolveSettlementInstant(rawOccurredAt, now);
  if (Number.isNaN(occurredAt.getTime())) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_date", "occurred_at must be a valid date.");
  }
  const occurredAtRaw =
    typeof rawOccurredAt === "string" && rawOccurredAt.trim() !== "" ? rawOccurredAt.trim() : undefined;
  const note = maskRawPanInFreeText(optionalString(body.note ?? body.settlement_note ?? body.settlementNote)); // M03-09 mask note
  // B-LEG-M03-04a — RECONCILIAÇÃO de devido zero: `amount: "0.00"` não move dinheiro (nenhum título,
  // recebimento, conta ou recibo), então conta/meio ficam dispensados e o corpo não seleciona linhas. O
  // servidor segue autoridade: havendo valor pagável, "0.00" diverge do devido → 409 amount_mismatch.
  if (amountCents === 0) {
    const rawChargeIds = body.charge_ids ?? body.chargeIds;
    if (rawChargeIds !== undefined && rawChargeIds !== null) {
      throw new ChargeError(
        400,
        "CHARGE_INVALID",
        "invalid_charge_ids",
        "A zero-amount reconciliation does not accept charge_ids.",
      );
    }
    return { kind: "reconciliation", amount, amountCents, clientActionId, occurredAt, occurredAtRaw, note };
  }
  const accountId = parseRequiredUuid(body.account_id ?? body.accountId, "account_id");
  const rawMethodValue = body.payment_method ?? body.paymentMethod;
  const rawMethod = typeof rawMethodValue === "string" ? rawMethodValue.trim().toLowerCase() : "";
  if (rawMethod === "check") {
    throw new ChargeError(
      422,
      "CHARGE_INVALID",
      "cheque_required",
      "Register the cheque linked to the financial title and clear it through the cheque flow.",
    );
  }
  if (!(SETTLEMENT_PAYMENT_METHODS as readonly string[]).includes(rawMethod)) {
    throw new ChargeError(
      400,
      "CHARGE_INVALID",
      "invalid_payment_method",
      `payment_method must be one of: ${SETTLEMENT_PAYMENT_METHODS.join(", ")}.`,
    );
  }
  const chargeIds = parseOptionalChargeIds(body.charge_ids ?? body.chargeIds);
  return {
    kind: "settlement",
    accountId,
    paymentMethod: rawMethod as SettlementPaymentMethod,
    amount,
    amountCents,
    clientActionId,
    chargeIds,
    occurredAt,
    occurredAtRaw,
    note,
  };
}

export type SettlementFingerprintInput = {
  readonly processId: string;
  // Ausentes no ato de RECONCILIAÇÃO (não há conta nem meio) — entram como `null` no JSON canônico.
  readonly accountId?: string;
  readonly paymentMethod?: string;
  readonly amountCents: number;
  readonly chargeIds?: readonly string[];
  readonly occurredAtRaw?: string;
  readonly note?: string;
};

// Fingerprint sha-256 do pedido CANÔNICO (canonicalJson da cadeia de custódia — determinístico por construção).
// Mesma chave de ação + mesmo fingerprint ⇒ replay do recibo original; chave igual com corpo diverso ⇒ 409.
export function buildSettlementFingerprint(input: SettlementFingerprintInput): string {
  const canonical = canonicalJson({
    v: 1,
    processId: input.processId,
    accountId: input.accountId ?? null,
    paymentMethod: input.paymentMethod ?? null,
    amountCents: input.amountCents,
    chargeIds: input.chargeIds === undefined ? null : [...input.chargeIds].sort(),
    occurredAt: input.occurredAtRaw ?? null,
    note: input.note ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// B-LEG-M03-08a — corpo do estorno da quitação: SÓ a chave de ação e o motivo. Nenhum campo de valor existe (o estorno
// é sempre do ato inteiro). Tamanho em caracteres (code points), como o CHECK do banco conta.
const SETTLEMENT_REVERSAL_BODY_FIELDS = new Set(["client_action_id", "reason", "vehicle_location", "spot_id"]);

export type SettlementReversalBody = {
  readonly clientActionId: string;
  readonly reason: string;
  readonly vehicleLocation?: "OUTSIDE" | "IN_YARD";
  readonly spotId?: string;
};

export function parseSettlementReversalBody(body: unknown): SettlementReversalBody {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ChargeError(400, "CHARGE_INVALID", "required_field", "The request body is required.");
  }
  const fields = body as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !SETTLEMENT_REVERSAL_BODY_FIELDS.has(key))) {
    throw new ChargeError(400, "CHARGE_INVALID", "unknown_field", "The request body has a field that is not accepted.");
  }
  const clientActionId = parseClientActionId(fields.client_action_id);
  const reason = typeof fields.reason === "string" ? (maskRawPanInFreeText(fields.reason.trim()) ?? "") : "";
  if (!reason) {
    throw new ChargeError(400, "CHARGE_INVALID", "required_field", "reason is required.");
  }
  if ([clientActionId, reason].some((value) => value.includes("\u0000"))) {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_field", "The request body has an invalid character.");
  }
  const length = [...reason].length;
  if (length < 3) {
    throw new ChargeError(400, "CHARGE_INVALID", "field_too_short", "reason must be at least 3 characters.");
  }
  if (length > 500) {
    throw new ChargeError(400, "CHARGE_INVALID", "field_too_long", "reason must be at most 500 characters.");
  }
  if (fields.vehicle_location !== undefined && fields.vehicle_location !== "OUTSIDE" && fields.vehicle_location !== "IN_YARD") {
    throw new ChargeError(400, "CHARGE_INVALID", "invalid_field", "vehicle_location is invalid.");
  }
  if (fields.vehicle_location !== "IN_YARD" && fields.spot_id !== undefined) throw new ChargeError(400, "CHARGE_INVALID", "invalid_field", "spot_id requires vehicle_location IN_YARD.");
  const spotId = fields.vehicle_location === "IN_YARD" ? parseRequiredUuid(fields.spot_id, "spot_id").toLowerCase() : undefined;
  return { clientActionId, reason, ...(fields.vehicle_location ? { vehicleLocation: fields.vehicle_location as "OUTSIDE" | "IN_YARD" } : {}), ...(spotId ? { spotId } : {}) };
}

/** Fingerprint do pedido de estorno: mesma chave + mesmo recibo + mesmo motivo ⇒ repetição; senão 409. */
export function buildSettlementReversalFingerprint(input: {
  readonly processId: string;
  readonly settlementId: string;
  readonly reason: string;
  readonly vehicleLocation?: "OUTSIDE" | "IN_YARD";
  readonly spotId?: string;
}): string {
  const canonical = canonicalJson({ v: 1, processId: input.processId, settlementId: input.settlementId, reason: input.reason, ...(input.vehicleLocation ? { vehicleLocation: input.vehicleLocation } : {}), ...(input.spotId ? { spotId: input.spotId } : {}) });
  return createHash("sha256").update(canonical).digest("hex");
}
