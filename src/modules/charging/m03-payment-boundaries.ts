// B-LEG-M03-09a — fronteira de pagamento do M03, detector PURO compartilhado pela quitação manual
// (`charge.validators.ts`) e pela cobrança on-line (`impound-payment.validators.ts`).
//
// EMENDA EM-PR893-J893CX01-R3 — duas camadas que se reforçam:
//   - Camada A — RECUSA por NOME/ESTRUTURA (varredura RECURSIVA única; objetos e arrays; teto de profundidade
//     6; sem ciclo), por PRESENÇA de chave, caixa-insensível e por segmento, ANTES de qualquer leitura de
//     valor ou escrita: dado bruto de cartão (`hosted_checkout_required`) e baixa agrupada multimeio histórica
//     (`grouped_multimeans_historical_only`). Cartão vence agrupado (§3.2). `methods` NÃO é agrupado (é a lista
//     de meios que o checkout hospedado pode oferecer): o casamento de agrupado é por NOME INTEIRO, e por isso
//     `methods` ≠ `paymentMethods`.
//   - Camada B — MÁSCARA por FORMA em TEXTO LIVRE (`note`/`settlement_note`/`settlementNote` no manual;
//     `payerName` no on-line): `maskRawPanInFreeText` (card-number-mask.ts) substitui por `*` os dígitos
//     do número de cartão, exceto os 4 últimos, e não toca em outro dado. NÃO recusa; o pagamento é aceito. O PAN completo nunca é persistido, ecoado em resposta/log/auditoria,
//     nem entra no fingerprint (o parser devolve o texto já mascarado).
//
// O detector NÃO copia, serializa, registra nem devolve o valor ou o nome do campo: só o motivo fechado; a
// máscara não registra nem devolve o PAN. Tudo roda ANTES da transação.

export type M03PaymentBoundaryViolation = "hosted_checkout_required" | "grouped_multimeans_historical_only";

// Cartão por NOME INTEIRO normalizado (minúsculas, sem não-alfanuméricos). Fecha card/cartao/pan/cvv/validade.
const CARD_FULL_NAMES = new Set([
  "cardnumber",
  "pan",
  "cvv",
  "cvc",
  "expiry",
  "expiration",
  "expirationmonth",
  "expirationyear",
  "expmonth",
  "expyear",
  "securitycode",
  "cardcvv",
  "card",
  "cards",
  "cartao",
  "cartoes",
  "creditcard",
  "debitcard",
]);

// Cartão por SEGMENTO (fronteira `_`, `-`, camelCase). `card` casa `cardNumber`/`creditCard`/`card_cvv`; nunca
// casa `number`/`methods`/`payment_method` sozinhos.
const CARD_SEGMENTS = new Set([
  "card",
  "cards",
  "cartao",
  "cartoes",
  "pan",
  "cvv",
  "cvc",
  "cvv2",
  "cvc2",
  "securitycode",
  "cardverification",
  "creditcard",
  "debitcard",
]);

// Baixa agrupada / parcelamento por NOME INTEIRO. `methods` fica FORA de propósito (oferta do checkout).
const GROUPED_FULL_NAMES = new Set([
  "payments",
  "parts",
  "paymentmethods",
  "allocations",
  "tenders",
  "split",
  "installments",
]);

type KeyKind = "card" | "grouped" | undefined;

// Quebra a chave em segmentos caixa-insensíveis e classifica por nome inteiro OU por segmento. A minúscula é o
// ÚNICO ponto de normalização de caixa (M-F1-33).
function classifyKey(key: string): KeyKind {
  const segments = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0)
    .map((s) => s.toLowerCase()); // M03-09 ci name
  const full = segments.join("");
  if (CARD_FULL_NAMES.has(full)) return "card";
  if (segments.some((segment) => CARD_SEGMENTS.has(segment))) return "card";
  if (GROUPED_FULL_NAMES.has(full)) return "grouped";
  return undefined;
}

const MAX_DEPTH = 6; // M03-09 recurse-depth

// Varredura recursiva única (objetos e arrays). Cartão vence agrupado: devolve "card" assim que qualquer chave
// de cartão aparece, em qualquer profundidade; "grouped" só quando há agrupado e nenhum cartão em lugar nenhum.
function scanNames(node: unknown, depth: number, seen: WeakSet<object>): KeyKind {
  if (depth > MAX_DEPTH) return undefined;
  if (node === null || typeof node !== "object") return undefined;
  if (seen.has(node)) return undefined;
  seen.add(node);
  let grouped = false;
  if (Array.isArray(node)) {
    for (const item of node) {
      const r = scanNames(item, depth + 1, seen); // M03-09 recurse
      if (r === "card") return "card";
      if (r === "grouped") grouped = true;
    }
    return grouped ? "grouped" : undefined;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const kind = classifyKey(key);
    if (kind === "card") return "card";
    if (kind === "grouped") grouped = true;
    const r = scanNames(value, depth + 1, seen);
    if (r === "card") return "card";
    if (r === "grouped") grouped = true;
  }
  return grouped ? "grouped" : undefined;
}

export function detectM03PaymentBoundaryViolation(body: Record<string, unknown>): M03PaymentBoundaryViolation | undefined {
  const found = scanNames(body, 0, new WeakSet()); // M03-09 raw-card precedence
  if (found === "card") return "hosted_checkout_required";
  if (found === "grouped") return "grouped_multimeans_historical_only";
  return undefined;
}

// ── Camada B — máscara de PAN por FORMA em texto livre: a única do sistema vive em card-number-mask.ts ─────────
export { maskRawPanInFreeText } from "./card-number-mask.js";
