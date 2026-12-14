// B-LEG-M03-09a — fronteira de pagamento do M03, detector PURO compartilhado pela quitação manual
// (`charge.validators.ts`) e pela cobrança on-line (`impound-payment.validators.ts`). Duas violações, por
// PRESENÇA de propriedade própria no corpo, ANTES de qualquer normalização, leitura de valor ou escrita:
//
//   - baixa agrupada multimeio (`financeiro-031`, Q11=B): histórica, nunca operação nova → `grouped_multimeans_historical_only`;
//   - dado bruto de cartão: o ERP nunca recebe PAN/CVV/validade; o checkout é hospedado → `hosted_checkout_required`.
//
// O detector NÃO copia, serializa, registra nem devolve o valor ou o nome do campo: só o motivo fechado. Cartão
// bruto tem precedência sobre agrupado quando ambos aparecem (§3.2). `methods` NÃO é agrupado: continua sendo a
// lista de meios que o checkout hospedado pode oferecer.

export type M03PaymentBoundaryViolation = "hosted_checkout_required" | "grouped_multimeans_historical_only";

// Formas de baixa agrupada / parcelamento proibidas. `payment_methods`/`paymentMethods` são os formatos antigos;
// `methods` (meios do checkout) está FORA desta lista de propósito.
const GROUPED_MULTIMEANS_FIELDS = [
  "payments",
  "parts",
  "payment_methods",
  "paymentMethods",
  "allocations",
  "tenders", // M03-09 grouped sentinel
  "split",
  "installments",
] as const;

// Dado bruto de cartão em snake_case e camelCase. O contêiner de primeiro nível `card` é tratado à parte
// (qualquer valor presente já basta; o conteúdo aninhado nunca é percorrido).
const RAW_CARD_FIELDS = [
  "card_number",
  "cardNumber",
  "pan",
  "cvv",
  "cvc",
  "expiry",
  "expiration",
  "expiration_month",
  "expirationMonth",
  "expiration_year",
  "expirationYear",
  "exp_month",
  "expMonth",
  "exp_year",
  "expYear",
  "security_code",
  "securityCode",
  "card_cvv",
  "cardCvv",
] as const;

function hasOwn(body: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, field); // M03-09 own presence
}

function hasRawCardField(body: Record<string, unknown>): boolean {
  return RAW_CARD_FIELDS.some((field) => hasOwn(body, field)) || hasOwn(body, "card"); // M03-09 raw presence
}

function hasGroupedMultimeansField(body: Record<string, unknown>): boolean {
  return GROUPED_MULTIMEANS_FIELDS.some((field) => hasOwn(body, field)); // M03-09 grouped presence
}

export function detectM03PaymentBoundaryViolation(body: Record<string, unknown>): M03PaymentBoundaryViolation | undefined {
  if (hasRawCardField(body)) return "hosted_checkout_required"; // M03-09 raw-card precedence
  if (hasGroupedMultimeansField(body)) return "grouped_multimeans_historical_only";
  return undefined;
}
