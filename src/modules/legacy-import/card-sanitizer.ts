/** Remove objetos de cartão antes de qualquer persistência. Núcleo inicial, ainda não integrado. */
const IDENTIFIERS = new Set([
  "conta_corrente.cc_idtransaction", "conta_corrente.cc_bloq_digitableline",
  "conta_corrente.cc_bloq_barcode", "conta_corrente.cc_bloq_codegateway",
  "contas.ct_idtransaction", "contas.ct_bloq_digitableline",
  "contas.ct_bloq_barcode", "contas.ct_bloq_codegateway",
]);

function isCardNumber(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !(/^(4|5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720)|3[47]|6(?:011|5))/.test(digits) || (digits.length === 14 && /^3[68]/.test(digits)))) return false;
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if ((digits.length - 1 - i) % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return sum % 10 === 0;
}

export function sanitizeLegacyCardRow(
  row: Readonly<Record<string, unknown>>,
  table = "",
  occurrences: Array<{ table: string; column: string }> = [],
): Record<string, unknown> {
  const visit = (value: unknown, key: string, depth = 0): unknown => {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (/(card|cartao|cvv|cvc|cccartnum|securitycode|codigoseguranca|verificationvalue)/.test(normalized)) return "[REDACTED]";
    if (typeof value === "string" && /"verification[_-]?value"\s*:/i.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (parsed && typeof parsed === "object") return JSON.stringify(visit(parsed, "", depth + 1));
      } catch { /* Treat malformed JSON as text. */ }
    }
    if (typeof value === "string" && /(?:card|cartao|cvv|cvc|security[\s_-]*code|verification[\s_-]*value["'\s]*:[\s"']*\d|c[oó]digo[\s_-]*seguran[cç]a)/i.test(value)) return "[REDACTED]";
    if (typeof value === "string" && !(depth === 1 && IDENTIFIERS.has(`${table}.${key}`))) {
      return value.replace(/\d(?:[ -]?\d){12,18}/g, (candidate) => {
        const digits = candidate.replace(/\D/g, "");
        if (!isCardNumber(digits)) return candidate;
        occurrences.push({ table, column: key });
        return `************${digits.slice(-4)}`;
      });
    }
    if (Array.isArray(value)) return value.map((entry) => visit(entry, "", depth + 1));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k, depth + 1)]));
    return value;
  };
  return visit(row, "") as Record<string, unknown>;
}

// O núcleo permanece isolado até que todos os portadores e formatos sejam cobertos.
