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
//     `payerName` no on-line): `maskRawPanInFreeText` substitui por `*` todos os dígitos de uma janela de
//     13–19 dígitos Luhn-válida, exceto os 4 últimos. NÃO recusa — um falso positivo apenas mascara parte da
//     observação; o pagamento é aceito. O PAN completo nunca é persistido, ecoado em resposta/log/auditoria,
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

// ── Camada B — máscara de PAN por FORMA em texto livre ────────────────────────────────────────────────────────

function luhnOk(digits: string): boolean {
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let value = digits.charCodeAt(i) - 48;
    if (value < 0 || value > 9) return false;
    if (alternate) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

function isLetter(ch: string): boolean {
  return /\p{L}/u.test(ch);
}

// Dentro de um grupo (dígitos + separadores não-letra), desliza uma janela de 13–19 dígitos (mais longa
// primeiro). A janela que passa Luhn tem seus dígitos trocados por `*`, exceto os 4 últimos; segue para depois
// da janela. Opera sobre as POSIÇÕES originais dos dígitos — os separadores ficam intactos.
function maskGroup(chars: string[], positions: number[]): void {
  const g = positions.map((p) => chars[p]!).join("");
  let start = 0;
  while (start <= g.length - 13) {
    let hit = false;
    for (let len = Math.min(19, g.length - start); len >= 13; len -= 1) { // M03-09 pan-window
      const digits = g.slice(start, start + len);
      if (luhnOk(digits)) { // M03-09 pan-form
        for (let k = start; k < start + len - 4; k += 1) {
          chars[positions[k]!] = "*";
        }
        start += len;
        hit = true;
        break;
      }
    }
    if (!hit) start += 1;
  }
}

// Mascara qualquer PAN (13–19 dígitos Luhn-válidos) escrito em texto livre, com os separadores comuns (espaço,
// ponto, hífen, barra, dois-pontos, quebra de linha, etc.). LETRA quebra o grupo — isola nome/placa/UUID. NÃO
// recusa: falso positivo só mascara parte da observação. `undefined`/vazio passam intactos.
export function maskRawPanInFreeText(input: string | undefined, commentIdentifiers?: readonly string[]): string | undefined {
  if (typeof input !== "string" || input.length === 0) return input;
  if (commentIdentifiers) {
    // Identificadores exatos são separados ANTES da varredura para que um número vizinho
    // não seja incorporado ao identificador ou faça uma janela atravessar a exceção.
    const protectedRanges: Array<{ from: number; to: number }> = [];
    for (const identifier of commentIdentifiers) {
      if (!/^[0-9]+(?:[ .-]+[0-9]+)*$/.test(identifier)) continue;
      const digits = identifier.replace(/[ .-]/g, "");
      if (digits.length < 13 || digits.length > 19 || !luhnOk(digits)) continue;
      let from = input.indexOf(identifier);
      while (from !== -1) {
        const to = from + identifier.length;
        if (!/[\p{L}\p{N}]/u.test(input[from - 1] ?? "") && !/[\p{L}\p{N}]/u.test(input[to] ?? "")) {
          protectedRanges.push({ from, to });
        }
        from = input.indexOf(identifier, from + 1);
      }
    }
    if (protectedRanges.length) {
      protectedRanges.sort((a, b) => a.from - b.from || b.to - a.to);
      let cursor = 0;
      let output = "";
      for (const range of protectedRanges) {
        if (range.from < cursor) continue;
        output += maskRawPanInFreeText(input.slice(cursor, range.from), []) ?? "";
        output += input.slice(range.from, range.to);
        cursor = range.to;
      }
      return output + (maskRawPanInFreeText(input.slice(cursor), []) ?? "");
    }
    // O comentário usa apenas sequências inteiras e os separadores explicitamente permitidos.
    // A exceção compara o texto literal ao identificador obtido do processo no servidor.
    return input.replace(/[0-9]+(?:[ .-]+[0-9]+)*/g, (sequence: string, offset: number) => {
      const positions = Array.from(sequence.matchAll(/[0-9]/g), (match) => match.index!);
      // Uma cadeia longa de dígitos sem separadores não é uma sequência de 13–19.
      if (positions.length > 19 && !/[ .-]/.test(sequence)) return sequence;
      let result = "";
      let cursor = 0;
      let start = 0;
      while (start < positions.length) {
        let found = false;
        const lengths = !/[ .-]/.test(sequence) ? [positions.length] : Array.from(
          { length: Math.max(0, Math.min(19, positions.length - start) - 12) }, (_, i) => Math.min(19, positions.length - start) - i,
        );
        for (const length of lengths) {
          if (length < 13 || start + length > positions.length) continue;
          const from = positions[start]!;
          const to = positions[start + length - 1]! + 1;
          const value = sequence.slice(from, to);
          const digits = value.replace(/[ .-]/g, "");
          if (!luhnOk(digits)) continue;
          const before = input[offset + from - 1] ?? "";
          const after = input[offset + to] ?? "";
          const exactIdentifier = commentIdentifiers.includes(value) && !/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after);
          result += sequence.slice(cursor, from) + (exactIdentifier ? value : `•••• ${digits.slice(-4)}`);
          cursor = to;
          start += length;
          found = true;
          break;
        }
        if (!found) start += 1;
      }
      return result + sequence.slice(cursor);
    });
  }
  const chars = [...input];
  let i = 0;
  while (i < chars.length) {
    if (isLetter(chars[i]!)) {
      i += 1;
      continue;
    }
    const groupStart = i;
    while (i < chars.length && !isLetter(chars[i]!)) i += 1;
    const positions: number[] = [];
    for (let j = groupStart; j < i; j += 1) {
      const ch = chars[j]!;
      if (ch >= "0" && ch <= "9") positions.push(j);
    }
    maskGroup(chars, positions);
  }
  return chars.join("");
}
